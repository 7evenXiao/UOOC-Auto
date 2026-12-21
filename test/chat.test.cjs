const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const script = fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8');

test('截图回归：说明里的未转义公式不影响合法答案，上传图片只请求一次', async (t) => {
  const f = setup(t, '<div class="queContainer"><div class="ti-q-c">输出功率</div><label>第1空</label><textarea></textarea></div>');
  await f.upload(['circuit.png']);
  const { task } = await f.send('', null);
  const content = '{"reply":"计算 \\(U=5\\text{V}\\)，\\frac{25}{16}","results":[{"id":1,"answers":["1.5625"],"uncertain":false}]}';
  f.requests[0].onload({status:200, responseText:JSON.stringify({choices:[{finish_reason:'stop',message:{content}}]})});
  await task;
  await new Promise(setImmediate);
  assert.equal(f.requests.length, 1);
  assert.equal(f.doc.querySelector('textarea').value, '1.5625', f.get('status').textContent);
  assert.match(f.get('messages').textContent, /\\frac/);
});

test('纯选择题对话启用思考，空输出保留原图重试一次，成功后才回填', async (t) => {
  const f = setup(t, fixturePaper.slice(fixturePaper.indexOf('</textarea></div>') + '</textarea></div>'.length));
  await f.upload(['circuit.png']);
  const { task } = await f.send('', null);
  const first = JSON.parse(f.requests[0].data);
  assert.equal(first.thinking.type, 'enabled');
  f.requests[0].onload({status:200, responseText:JSON.stringify({choices:[{finish_reason:'stop',message:{content:'  ',reasoning_content:'不得填入'}}]})});
  await new Promise(setImmediate);
  assert.equal(f.requests.length, 2);
  const second = JSON.parse(f.requests[1].data);
  assert.deepEqual(second.messages.at(-1), first.messages.at(-1));
  assert.equal(f.doc.querySelector('input:checked'), null);
  f.resolve(f.requests[1], {results:[{id:1,answers:[2],uncertain:false}]});
  await task;
  await new Promise(setImmediate);
  assert.equal(f.doc.querySelectorAll('input')[1].checked, true);
});

const fixturePaper = `<div class="queContainer"><div class="ti-q-c">增益为多少？</div><label>第1空</label><textarea></textarea></div>
  <div class="queContainer"><div class="ti-q-c">哪个更大？</div>
  <label class="ti-a"><input name="q2" type="radio">甲</label>
  <label class="ti-a"><input name="q2" type="radio">乙</label></div>`;
const reply = { reply: '根据电路计算', results: [
  { id: 2, answers: [2], uncertain: false, imageIds: [1] }, { id: 1, answers: ['10'], uncertain: false, imageIds: [2] }
] };
function setup(t, html = fixturePaper, options = {}) {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active" id="task"><i class="icon-dingdanguanli"></i>
    <span class="tag-source-name">章节练习</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">练习</div>${html}<button id="submit">提交试卷</button></div>`,
    { runScripts: 'outside-only', url: 'https://www.uooc.net.cn/home/learn/index#/course/task' });
  const { window } = dom;
  const doc = window.document;
  t.after(() => window.close());
  let tick;
  window.setInterval = (fn) => { tick = fn; return 1; };
  const timer = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms) => timer(fn, ms === 300 || ms === 400 ? 1 : ms);
  const config = { enabled: true, autoSubmit: false, ...options };
  window.GM_getValue = (key) => key.endsWith('-key') ? 'mock' : config;
  window.GM_setValue = (key, value) => Object.assign(config, value);
  const requests = [];
  window.GM_xmlhttpRequest = (request) => {
    requests.push(request);
    return { abort() { request.cancelled = true; } };
  };
  window.FileReader = class {
    readAsDataURL(file) { this.result = 'data:image/png;base64,' + window.btoa(file.name); this.onload(); }
  };
  window.eval(script);
  const panel = doc.getElementById('uooc-local-helper').shadowRoot;
  const get = (id) => panel.getElementById(id);
  return {
    window, doc, get, requests, tick: () => tick(),
    async upload(names) {
      const mode = get('input-mode');
      if (mode.value !== 'image') { mode.value = 'image'; mode.onchange(); }
      const input = get('image-file');
      Object.defineProperty(input, 'files', { configurable: true, value: names.map(name => new window.File(['img'], name, {type:'image/png'})) });
      await input.onchange();
    },
    async send(prompt, response = reply) {
      get('chat-input').value = prompt;
      const task = get('chat-send').onclick();
      await new Promise(setImmediate);
      assert.ok(requests.length, get('status').textContent);
      if (response) {
        this.resolve(requests.at(-1), response);
        await task;
        await new Promise(setImmediate);
      }
      return { task };
    },
    resolve(request, response) {
      request.onload({ status: 200, responseText: JSON.stringify({choices:[{finish_reason:'stop', message:{content:JSON.stringify(response)}}]}) });
    }
  };
}

test('提交多图与补充文字，按返回 id 回填，追问只回复且保留当前测验上下文', async (t) => {
  const f = setup(t);
  await f.upload(['a.png','b.png']);
  await f.upload(['c.png']);
  assert.equal(f.get('thumbs').children.length, 3);
  f.get('thumbs').children[1].querySelector('button').click();
  assert.equal(f.get('thumbs').children.length, 2);
  await f.send('根据两张图重新计算');
  const body = JSON.parse(f.requests[0].data);
  const content = body.messages.at(-1).content;
  assert.deepEqual(content.slice(1).map((item) => item.image_url.url.split(',')[1]), ['a.png','c.png'].map((name) => f.window.btoa(name)));
  const payload = JSON.parse(content[0].text);
  assert.deepEqual(payload.imageBindings, [{ imageId: 1, questionIds: null }, { imageId: 2, questionIds: null }]);
  assert.match(f.get('messages').textContent, /第 1 题 · 图 2/);
  assert.match(f.get('messages').textContent, /第 2 题 · 图 1/);
  assert.equal(payload.questions.length, 2);
  assert.equal(payload.instruction, '根据两张图重新计算');
  assert.equal(f.requests.length, 1);
  assert.equal(f.doc.querySelector('textarea').value, '10', f.get('status').textContent);
  assert.ok(f.doc.querySelectorAll('input')[1].checked);
  assert.match(f.get('messages').textContent, /B\. 乙/);
  await f.send('为什么是10？', { reply:'这是电阻比的结果', results:[] });
  assert.match(JSON.parse(f.requests[1].data).messages[1].content, /两张图/);
  assert.match(f.get('messages').textContent, /电阻比/);
  assert.equal(f.requests.length, 2);
});

test('未知题型保留题干和补图入口，展示回答供手填', async (t) => {
  const f = setup(t, '<div class="queContainer"><div class="ti-q-c">写出放大器公式</div><div contenteditable="true"></div></div>');
  await f.upload(['formula.png']);
  await f.send('求解', { reply:'示例结果', results:[] });
  assert.match(f.requests[0].data, /写出放大器公式/);
  assert.match(f.requests[0].data, /image_url/);
  assert.match(f.get('messages').textContent, /示例结果/);
  assert.equal(f.doc.querySelector('[contenteditable]').textContent, '');
});

test('多问共用图和独立公式图乱序上传，回答按钮只请求一次，自动匹配后交卷', async (t) => {
  const html = `<div class="queContainer">
    <div class="ti-q-c">分析下列电路<img src="https://figures.example.net/circuit.png"></div>
    <div class="smallTest-view"><div class="ti-q-c">增益为多少？</div><label>第1空</label><textarea></textarea></div>
    <div class="smallTest-view"><div class="ti-q-c">与公式相符的是<img src="https://figures.example.net/formula.png"></div>
    <div class="ti-alist"><label class="ti-a"><input name="q2" type="radio">甲</label>
    <label class="ti-a"><input name="q2" type="radio">乙</label></div></div></div>`;
  const f = setup(t, html, { autoSubmitImage: true });
  let fetches = 0, submissions = 0;
  const pngBytes = new f.window.Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  f.window.fetch = async () => { fetches++; return { ok: true, status: 200, arrayBuffer: async () => pngBytes.buffer }; };
  f.doc.getElementById('submit').onclick = () => {
    submissions++;
    f.doc.querySelector('.testPaper-Top').textContent = '得分：100';
  };
  await f.upload(['formula.png', 'circuit.png']);
  assert.equal(f.get('image-question').value, 'auto');
  assert.equal(f.requests.length, 0);
  const task = f.get('answer-paper').onclick();
  await new Promise(setImmediate);
  assert.equal(f.requests.length, 1, f.get('status').textContent);
  const body = JSON.parse(f.requests[0].data);
  const content = body.messages.at(-1).content;
  const payload = JSON.parse(content[0].text);
  assert.deepEqual(payload.questions.map((q) => [q.needsSharedImage, q.needsLocalImage]), [[true,false],[true,true]]);
  assert.equal(content.length, 5, '两张上传图 + 两张网页提取图 + 文本');
  assert.equal(payload.images.length, 4);
  assert.equal(payload.imageBindings.length, 4);
  assert.match(body.messages[0].content, /imageIds/);
  // 上传图 1、2 与网页原图 3（共用电路）、4（局部公式）一起发送，模型返回对应 imageIds。
  f.resolve(f.requests[0], { results: [
    { id: 2, answers: [2], imageIds: [2, 1, 4], uncertain: false },
    { id: 1, answers: ['10'], imageIds: [2, 3], uncertain: false }
  ] });
  await task;
  for (let i = 0; i < 50 && !submissions; i++) await new Promise((done) => setTimeout(done, 10));
  assert.equal(fetches, 2, '网页共用图和局部公式图都会尝试读取');
  assert.equal(f.requests.length, 1);
  assert.equal(submissions, 1, f.get('status').textContent);
  assert.equal(f.doc.querySelector('textarea').value, '10');
  assert.ok(f.doc.querySelectorAll('input')[1].checked);
  assert.match(f.get('messages').textContent, /小问 2 · 图 2、1、4/);
});

for (const [reason, ids] of [['遗漏图片', [1]], ['编号越界', [1,3]], ['重复编号', [2,2]], ['未返回编号', undefined]]) {
  test('自动匹配遇到' + reason + '时保留答复，避免回填和提交', async (t) => {
    const f = setup(t, fixturePaper, {autoSubmitImage:true});
    await f.upload(['one.png','two.png']);
    await f.send('', { results: [reply.results[0], { ...reply.results[1], imageIds: ids }] });
    assert.match(f.get('messages').textContent, /第1空  10/);
    assert.match(f.get('status').textContent, /答案已保留/);
    assert.equal(f.doc.querySelector('textarea').value, '');
    assert.equal(f.doc.querySelector('input:checked'), null);
  });
}

test('模型对手动指定的图片范围有冲突时暂停回填', async (t) => {
  const f = setup(t);
  await f.upload(['automatic.png']);
  const target = f.get('image-question');
  target.value = '2'; target.oninput();
  await f.upload(['fixed.png']);
  await f.send('');
  assert.match(f.get('status').textContent, /与手动指定范围不符/);
  assert.equal(f.doc.querySelector('input:checked'), null);
});

test('切换模型后使用所选模型，图片模式检查图文支持', async (t) => {
  const f = setup(t, fixturePaper, { autoFill: false });
  const picker = f.get('model-picker');
  picker.value = 'deepseek-v4-pro';
  picker.onchange();
  await f.send('计算增益');
  assert.equal(JSON.parse(f.requests[0].data).model, 'deepseek-v4-pro');
  await f.upload(['gain.png']);
  await f.get('chat-send').onclick();
  assert.equal(f.requests.length, 1);
  assert.match(f.get('status').textContent, /deepseek-flash/);
  picker.value = 'deepseek-flash';
  picker.onchange();
  await f.send('结合图片解释', { reply: '结合图片的解析', results: [] });
  assert.equal(JSON.parse(f.requests[1].data).model, 'deepseek-flash');
});

test('切换小问后再补第一题图片，整卷对话仍按上传顺序送图', async (t) => {
  const f = setup(t, fixturePaper, { autoFill:false });
  await f.upload(['one.png']);
  const target = f.get('image-question');
  target.value = '2'; target.oninput();
  await f.upload(['two.png']);
  target.value = '1'; target.oninput();
  await f.upload(['three.png']);
  await f.send('按顺序看图');
  const content = JSON.parse(f.requests[0].data).messages.at(-1).content;
  assert.deepEqual(content.slice(1).map((item) => f.window.atob(item.image_url.url.split(',')[1])),
    ['one.png', 'two.png', 'three.png']);
  assert.match(JSON.parse(content[0].text).images[1], /第 2 题/);
});

test('关闭回填时只显示答案，切换测验取消追问并清理所有旧内容', async (t) => {
  const f = setup(t, fixturePaper, { autoFill:false, autoSubmit:true });
  await f.upload(['test.png']);
  await f.send('帮我检查答案');
  assert.equal(f.doc.querySelector('textarea').value, '');
  assert.match(f.get('messages').textContent, /根据电路计算/);
  const {task} = await f.send('再检查', null);
  f.doc.querySelector('.ti-q-c').textContent = '新的题目';
  f.tick();
  assert.equal(f.requests[1].cancelled, true);
  f.resolve(f.requests[1], reply);
  await task;
  assert.equal(f.get('messages').textContent, '');
  assert.equal(f.get('thumbs').children.length, 0);
  assert.match(f.get('extracted-text').value, /新的题目/);
  assert.equal(f.get('chat-input').value, '');
});

test('五空电路图截断后保留原图，完整返回后才填写五空', async (t) => {
  const fields = Array.from({length:5}, (_, i) => '<label>第' + (i+1) + '空</label><textarea></textarea>').join('');
  const f = setup(t, '<div class="queContainer"><div class="ti-q-c">差分电路五空计算</div>' + fields + '</div>');
  await f.upload(['circuit.png']);
  const { task } = await f.send('', null);
  const values = ['1','2','3','4','5'];
  const result = {results:[{id:1, answers:values, uncertain:false}]};
  f.requests[0].onload({status:200,responseText:JSON.stringify({choices:[{finish_reason:'length',message:{content:JSON.stringify(result)}}]})});
  await new Promise(setImmediate);
  const fieldsNow = () => [...f.doc.querySelectorAll('textarea')].map(el => el.value);
  assert.deepEqual(fieldsNow(), values.map(() => ''));
  assert.equal(f.requests.length, 2);
  const [first, second] = f.requests.map(req => JSON.parse(req.data));
  assert.deepEqual(first.messages.at(-1), second.messages.at(-1));
  assert.equal(second.reasoning_effort, 'low');
  assert.equal(f.requests[1].timeout, 180000);
  f.resolve(f.requests[1], result);
  await task;
  await new Promise(setImmediate);
  assert.deepEqual(fieldsNow(), values, f.get('status').textContent);
});

test('漏题后重试仍出现重复 id 时显示已有答复，禁止错填和交卷', async (t) => {
  const f = setup(t, fixturePaper, { autoSubmit:true });
  const {task} = await f.send('检查', null);
  f.resolve(f.requests[0], {results:[reply.results[0]]});
  await new Promise(setImmediate);
  f.resolve(f.requests[1], { reply:'需补充', results:[reply.results[0],reply.results[0]] });
  await task;
  assert.equal(f.doc.querySelector('input:checked'), null);
  assert.equal(f.doc.querySelector('textarea').value, '');
  assert.match(f.get('messages').textContent, /需补充/);
  assert.equal(f.requests.length, 2);
});

test('对话返回完整结果时使用原交卷流程，不重复调用模型', async (t) => {
  const f = setup(t, fixturePaper, { autoSubmit:true });
  let submissions = 0;
  f.doc.getElementById('submit').onclick = () => {
    submissions++;
    f.doc.querySelector('.testPaper-Top').textContent = '得分：100';
  };
  await f.send('请解答整份试卷');
  for (let i = 0; i < 50 && !submissions; i++) await new Promise((done) => setTimeout(done, 10));
  assert.equal(submissions, 1, f.get('status').textContent);
  assert.equal(f.requests.length, 1);
  assert.match(f.get('messages').textContent, /已填写/);
  f.tick();
  assert.match(f.get('messages').textContent, /根据电路计算/);
  f.window.location.hash = '#/course/next';
  f.tick();
  assert.equal(f.get('messages').textContent, '');
});
