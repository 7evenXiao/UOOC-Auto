const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { createDOMAdapter, askDeepSeek, prepareVisualQuestion, createPaperSolver } = require('../uooc-helper.user.js');
const png = 'data:image/png;base64,iVBORw0KGgo=';
const config = { enabled: true, autoSubmit: false, model: 'deepseek-flash', key: 'mock', reasoning: true };
const response = () => ({ choices: [{ finish_reason: 'stop', message: { content: '{"answers":["-5","8"],"uncertain":false}' } }] });
function fixture() {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div><div class="testPaperShow"><div class="queContainer"><div class="queItems-type">填空题</div><div class="ti-q-c">运放增益<img src="https://www.uooc.net.cn/formula.png">，填写输出。</div><label>第1空</label><textarea></textarea><label>第2空</label><textarea></textarea></div></div>`, { url: 'https://www.uooc.net.cn/home/learn/index', runScripts: 'outside-only' });
  const adapter = createDOMAdapter(dom.window, { imageMode: () => true });
  return { dom, adapter, q: adapter.paper().questions[0] };
}
test('文字模式仍阻止漏图题，图片模式识别空数且保留图片需求', () => {
  const f = fixture();
  assert.match(createDOMAdapter(f.dom.window).paper().error, /图片识别/);
  assert.equal(f.q.blankCount, 2); assert.equal(f.q.needsImage, true); assert.equal(f.adapter.imageNodes(f.q).length, 1);
  f.dom.window.close();
});
test('图片模式读取题干图片，API真正发送image_url块及原始图片数据', async () => {
  const f = fixture(); let request;
  const prepared = await prepareVisualQuestion(f.q, { mode: 'image', imageNodes: f.adapter.imageNodes, readImage: async () => png });
  const answers = await askDeepSeek(prepared, config, async (value) => { request = value; return response(); });
  const blocks = request.body.messages[1].content;
  assert.equal(blocks[0].type, 'text'); assert.equal(blocks[1].type, 'image_url');
  assert.equal(blocks[1].image_url.url, png); assert.equal(blocks[1].image_url.detail, 'original');
  assert.deepEqual(answers, ['-5', '8']); f.dom.window.close();
});
test('手动截图优先使用，并绑定题干及输入框所在根节点', async () => {
  const f = fixture(); const manual = { root: f.q.root, fingerprint: f.q.fingerprint, dataUrl: png };
  const prepared = await prepareVisualQuestion(f.q, { mode: 'image', manualImage: manual, readImage() { throw new Error('不应下载'); } });
  assert.deepEqual(prepared.imageInputs, [png]);
  await assert.rejects(prepareVisualQuestion(f.q, { mode: 'image', manualImage: { ...manual, fingerprint: 'old' } }), /已变化/);
  f.dom.window.close();
});
test('缺图、无效格式、视觉不支持的模型都不会发请求', async () => {
  const f = fixture(); let calls = 0; const transport = async () => { calls++; return response(); };
  await assert.rejects(askDeepSeek(f.q, config, transport), /未读取的图片/);
  await assert.rejects(askDeepSeek({ ...f.q, imageInputs: ['https://example.com/private'] }, config, transport), /格式/);
  await assert.rejects(askDeepSeek({ ...f.q, imageInputs: [png] }, { ...config, model: 'deepseek-v4-pro' }, transport), /deepseek-flash/);
  assert.equal(calls, 0); f.dom.window.close();
});
test('图片准备取消或无法读取canvas等时提示上传，不能无图猜答案', async () => {
  const f = fixture(); const abort = new AbortController(); abort.abort();
  await assert.rejects(prepareVisualQuestion(f.q, { mode: 'image' }, abort.signal), /取消/);
  await assert.rejects(prepareVisualQuestion(f.q, { mode: 'image', imageNodes: () => [] }), /截图/);
  f.dom.window.close();
});
test('视觉答案沿用逐空填写校验；关闭自动提交时保留答案供检查', async () => {
  const f = fixture(); let now = 0;
  const solver = createPaperSolver({ ...f.adapter, config: () => config, now: () => now, report() {}, wait: async (ms) => { now += ms; },
    prepareQuestion: (q, signal) => prepareVisualQuestion(q, { mode: 'image', imageNodes: f.adapter.imageNodes, readImage: async () => png }, signal),
    transport: async (request) => { assert.equal(Array.isArray(request.body.messages[1].content), true); return response(); }
  });
  assert.deepEqual(await solver.solve(f.adapter.paper(), f.adapter.rows()[0].key), { submitted: false });
  assert.deepEqual(Array.from(f.dom.window.document.querySelectorAll('textarea'), (el) => el.value), ['-5', '8']);
  f.dom.window.close();
});
test('图片模式支持上传与粘贴，并可分别保存两种模式的自动提交设置', (t) => {
  const f = fixture();
  t.after(() => f.dom.window.close());
  const storage = new Map([['uooc-local-deepseek-v1', { autoSubmit: true, imageAutoSubmit: false }]]);
  f.dom.window.GM_getValue = (key, fallback) => storage.get(key) ?? fallback;
  f.dom.window.GM_setValue = (key, value) => storage.set(key, value);
  f.dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const shadow = f.dom.window.document.getElementById('uooc-local-helper').shadowRoot;
  assert.equal(shadow.getElementById('input-mode').value, 'text');
  shadow.getElementById('input-mode').value = 'image'; shadow.getElementById('input-mode').dispatchEvent(new f.dom.window.Event('change'));
  assert.equal(shadow.getElementById('image-panel').hidden, false);
  assert.equal(shadow.getElementById('image-file').accept.includes('image/png'), true);
  assert.equal(typeof shadow.getElementById('image-paste').onpaste, 'function');
  const autoSubmit = shadow.getElementById('ai-submit');
  const mode = shadow.getElementById('input-mode');
  assert.equal(autoSubmit.checked, false);
  autoSubmit.click();
  mode.value = 'text'; mode.dispatchEvent(new f.dom.window.Event('change'));
  assert.equal(autoSubmit.checked, true);
  autoSubmit.click();
  mode.value = 'image'; mode.dispatchEvent(new f.dom.window.Event('change'));
  assert.equal(autoSubmit.checked, true);
  assert.equal(storage.get('uooc-local-deepseek-v1').autoSubmitImage, true);
  assert.equal(storage.get('uooc-local-deepseek-v1').autoSubmitText, false);
  const autoVerify = shadow.getElementById('ai-auto-verify');
  assert.equal(autoVerify.checked, true);
  autoVerify.click();
  assert.equal(storage.get('uooc-local-deepseek-v1').autoVerify, false);
  const autoCapture = shadow.getElementById('ai-auto-capture');
  assert.equal(autoCapture.checked, true);
  autoCapture.click();
  assert.equal(storage.get('uooc-local-deepseek-v1').autoCapture, false);
  const autoRetry = shadow.getElementById('ai-auto-retry');
  assert.equal(autoRetry.checked, true);
  autoRetry.click();
  assert.equal(storage.get('uooc-local-deepseek-v1').autoRetry, false);
  assert.equal(JSON.stringify(f.adapter.diagnostics()).includes(png), false);
});

test('用户上传截图先预览，不调用API；答题后自动逐空填入且默认不提交', async (t) => {
  const f = fixture(); t.after(() => f.dom.window.close()); let requests = 0;
  f.dom.window.localStorage.setItem('uooc-local-playback-v1', JSON.stringify({ inputMode: 'image' }));
  f.dom.window.GM_getValue = (key, fallback) => key === 'uooc-local-deepseek-key' ? 'mock-key' : key === 'uooc-local-deepseek-v1' ? { enabled: true, autoSubmit: true, model: 'deepseek-flash' } : fallback;
  f.dom.window.GM_xmlhttpRequest = (options) => {
    requests++;
    const body = JSON.parse(options.data); assert.equal(body.messages[1].content[1].type, 'image_url');
    options.onload({ status: 200, responseText: JSON.stringify(response()) }); return { abort() {} };
  };
  f.dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const shadow = f.dom.window.document.getElementById('uooc-local-helper').shadowRoot;
  const file = new f.dom.window.File([new Uint8Array([137,80,78,71,13,10,26,10])], 'question.png', { type: 'image/png' });
  Object.defineProperty(shadow.getElementById('image-file'), 'files', { value: [file] });
  shadow.getElementById('image-file').dispatchEvent(new f.dom.window.Event('change'));
  await new Promise((done) => setTimeout(done, 40));
  assert.equal(requests, 0); assert.equal(shadow.getElementById('image-preview').hidden, false);
  shadow.getElementById('answer-paper').click();
  for (let i = 0; i < 100 && !/手动提交/.test(shadow.getElementById('status').textContent); i++) {
    await new Promise((done) => setTimeout(done, 25));
  }
  assert.equal(requests, 1);
  assert.deepEqual(Array.from(f.dom.window.document.querySelectorAll('textarea'), (el) => el.value), ['-5','8']);
  assert.match(shadow.getElementById('status').textContent, /手动提交/);
});

function uploadFixture(t, { api = false, threeQuestions = false } = {}) {
  const f = fixture(); t.after(() => f.dom.window.close());
  if (threeQuestions) {
    const first = f.q.root;
    const middle = first.cloneNode(true);
    middle.querySelector('img').remove();
    first.after(middle, first.cloneNode(true));
  }
  const readers = [], requests = []; let aborted = 0;
  f.dom.window.localStorage.setItem('uooc-local-playback-v1', JSON.stringify({ inputMode: 'image' }));
  f.dom.window.setInterval = () => 0;
  f.dom.window.FileReader = class {
    readAsDataURL(file) { this.file = file; readers.push(this); }
    finish(data = png) { this.result = data; this.onload(); }
    fail() { this.onerror(); }
  };
  if (api) {
    f.dom.window.GM_getValue = (key, fallback) => key === 'uooc-local-deepseek-key' ? 'mock-key' : key === 'uooc-local-deepseek-v1' ? { enabled: true, autoSubmit: false, model: 'deepseek-flash' } : fallback;
    f.dom.window.GM_xmlhttpRequest = (options) => { requests.push(options); return { abort() { aborted++; } }; };
  }
  f.dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const shadow = f.dom.window.document.getElementById('uooc-local-helper').shadowRoot;
  const fileInput = shadow.getElementById('image-file');
  const file = new f.dom.window.File(['image'], 'question.png', { type: 'image/png' });
  Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
  return { ...f, readers, requests, shadow, fileInput, aborted: () => aborted };
}

test('刷新后恢复图片模式会展开上传区，重复选择同一截图可再次读取', async (t) => {
  const f = uploadFixture(t);
  assert.equal(f.shadow.getElementById('image-panel').hidden, false);
  assert.equal(f.shadow.getElementById('image-panel').open, true);
  let selected = 'question.png';
  Object.defineProperty(f.fileInput, 'value', { get: () => selected, set: (value) => { selected = value; } });
  const first = f.fileInput.onchange();
  assert.equal(selected, '');
  f.readers[0].finish(); await first;
  selected = 'question.png';
  const second = f.fileInput.onchange();
  assert.equal(selected, ''); assert.equal(f.readers.length, 2);
  f.readers[1].finish(); await second;
  assert.equal(f.shadow.getElementById('image-preview').hidden, false);
});

test('运行中上传会先取消旧答题，成功预览且不会继续请求或填入旧响应', async (t) => {
  const f = uploadFixture(t, { api: true });
  const initial = f.fileInput.onchange(); f.readers[0].finish(); await initial;
  f.shadow.getElementById('answer-paper').click();
  await new Promise(setImmediate);
  assert.equal(f.requests.length, 1);
  const upload = f.fileInput.onchange();
  assert.equal(f.aborted(), 1);
  f.readers[1].finish(); await upload;
  f.requests[0].onload({ status: 200, responseText: JSON.stringify(response()) });
  await new Promise(setImmediate);
  assert.equal(f.shadow.getElementById('image-preview').hidden, false);
  assert.match(f.shadow.getElementById('image-status').textContent, /截图已绑定/);
  assert.equal(f.requests.length, 1);
  assert.ok(Array.from(f.dom.window.document.querySelectorAll('textarea')).every((el) => el.value === ''));
});

test('连续选图即使第一张最后才读完，也只保留第二张预览', async (t) => {
  const f = uploadFixture(t);
  const first = f.fileInput.onchange(), second = f.fileInput.onchange();
  const secondImage = 'data:image/png;base64,c2Vjb25k';
  f.readers[1].finish(secondImage); await second;
  f.readers[0].finish(); await first;
  assert.equal(f.shadow.getElementById('image-preview').getAttribute('src'), secondImage);
});

test('试卷未分组时，可明确将已上传图片用于本试卷', async (t) => {
  const f = uploadFixture(t, { api: true, threeQuestions: true });
  const select = f.shadow.getElementById('image-question');
  const local = 'data:image/png;base64,bG9jYWw=';
  select.value = 'paper'; select.oninput();
  const upload = f.fileInput.onchange(); f.readers[0].finish(); await upload;
  assert.match(f.shadow.getElementById('image-status').textContent, /整份试卷共用题图/);
  select.value = '1'; select.oninput();
  const localUpload = f.fileInput.onchange(); f.readers[1].finish(local); await localUpload;
  select.value = '2'; select.oninput();
  assert.equal(f.shadow.getElementById('image-preview').getAttribute('src'), png);
  f.shadow.getElementById('answer-paper').click();
  for (let i = 0; i < 2; i++) {
    await new Promise(setImmediate);
    const content = JSON.parse(f.requests[i].data).messages[1].content;
    assert.equal(content[1].image_url.url, png);
    if (i === 0) {
      assert.equal(content[2].image_url.url, local);
      f.requests[i].onload({ status: 200, responseText: JSON.stringify(response()) });
    }
  }
  f.shadow.getElementById('stop').click();
  f.dom.window.location.hash = '#/another-paper';
  select.oninput();
  assert.equal(f.shadow.getElementById('image-preview').hidden, true);
  assert.doesNotMatch(f.shadow.getElementById('image-bindings').textContent, /共用题图/);
});

test('文件对话框打开后题目改变，即使手动重新解析也不会把旧图绑定给新题', async (t) => {
  const f = uploadFixture(t);
  const doc = f.dom.window.document;
  const picker = f.shadow.getElementById('image-question');
  assert.match(picker.selectedOptions[0].textContent, /运放增益/);
  f.fileInput.onclick();
  doc.querySelector('.ti-q-c').firstChild.textContent = '已更换试卷题目';
  f.shadow.getElementById('parse-structure').click();
  assert.match(picker.selectedOptions[0].textContent, /已更换试卷题目/);
  await f.fileInput.onchange();
  assert.equal(f.readers.length, 0);
  assert.match(f.shadow.getElementById('status').textContent, /结构已变化/);
  assert.equal(f.shadow.getElementById('image-preview').hidden, true);
});

for (const overlapping of [false, true]) {
  test(`第1题和第3题${overlapping ? '同时读取' : '依次上传'}后，各自预览并发送对应图片，第2题只发文字`, async (t) => {
    const f = uploadFixture(t, { api: true, threeQuestions: true });
    const selector = f.shadow.getElementById('image-question');
    const preview = f.shadow.getElementById('image-preview');
    const firstImage = 'data:image/png;base64,Zmlyc3Q=';
    const thirdImage = 'data:image/png;base64,dGhpcmQ=';
    const select = (index) => {
      selector.value = String(index);
      selector.dispatchEvent(new f.dom.window.Event('input'));
    };
    select(1);
    const first = f.fileInput.onchange();
    if (!overlapping) { f.readers[0].finish(firstImage); await first; }
    select(3);
    assert.equal(preview.hidden, true);
    const third = f.fileInput.onchange();
    f.readers[1].finish(thirdImage); await third;
    if (overlapping) {
      f.shadow.getElementById('answer-paper').click();
      assert.equal(f.requests.length, 0);
      assert.match(f.shadow.getElementById('status').textContent, /仍在读取/);
      f.readers[0].finish(firstImage); await first;
    }
    assert.match(f.shadow.getElementById('image-bindings').textContent, /1、3/);
    assert.equal(preview.getAttribute('src'), thirdImage);
    select(1); assert.equal(preview.getAttribute('src'), firstImage);
    select(2); assert.equal(preview.hidden, true);

    f.shadow.getElementById('answer-paper').click();
    for (const [i, image] of [firstImage, null, thirdImage].entries()) {
      await new Promise(setImmediate);
      const request = f.requests[i];
      assert.ok(request, `第${i + 1}题应发送请求`);
      const content = JSON.parse(request.data).messages[1].content;
      if (image) assert.equal(content[1].image_url.url, image);
      else assert.equal(typeof content, 'string');
      request.onload({ status: 200, responseText: JSON.stringify(response()) });
    }
    await new Promise(setImmediate);
    assert.equal(f.requests.length, 3);
    assert.deepEqual(Array.from(f.dom.window.document.querySelectorAll('textarea'), (field) => field.value), ['-5', '8', '-5', '8', '-5', '8']);
    f.shadow.getElementById('stop').click();
  });
}

for (const action of ['clear', 'mode']) {
  test(`读取截图期间${action}会取消绑定，迟到结果不能恢复预览`, async (t) => {
    const f = uploadFixture(t); const pending = f.fileInput.onchange();
    if (action === 'clear') f.shadow.getElementById('image-clear').click();
    else { const select = f.shadow.getElementById('input-mode'); select.value = 'text'; select.onchange(); }
    f.readers[0].finish(); await pending;
    assert.equal(f.shadow.getElementById('image-preview').hidden, true);
  });
}

for (const change of ['route', 'field']) {
  test(`读图时${change}变化则拒绝旧截图，并把原因显示到主状态栏`, async (t) => {
    const f = uploadFixture(t); const pending = f.fileInput.onchange();
    if (change === 'route') f.dom.window.location.hash = '#/next';
    else f.dom.window.document.querySelector('textarea').replaceWith(f.dom.window.document.createElement('textarea'));
    f.readers[0].finish(); await pending;
    assert.equal(f.shadow.getElementById('image-preview').hidden, true);
    assert.match(f.shadow.getElementById('status').textContent, /截图上传失败.*题目或输入框已切换/);
  });
}

test('文件读取失败不会静默忽略，主状态栏和截图区域都显示原因', async (t) => {
  const f = uploadFixture(t); const pending = f.fileInput.onchange();
  f.readers[0].fail(); await pending;
  assert.match(f.shadow.getElementById('status').textContent, /截图上传失败：图片读取失败/);
  assert.match(f.shadow.getElementById('image-status').textContent, /图片读取失败/);
  assert.equal(f.shadow.getElementById('image-preview').hidden, true);
});
