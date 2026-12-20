const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { createDOMAdapter, paperToText } = require('../uooc-helper.user.js');

const subquestions = [
  ['这个电路里有没有负反馈？', '有', '没有'],
  ['为什么同相端电压等于零？', '因为虚短路', '因为虚断开'],
  ['反相端电压如何确定？', '虚短路使两端同电位', '虚断开使两端同电位'],
  ['下面哪个式子不正确？', 'i_1=u1/R1', 'i_2=u2/R2', 'i_f=u_O/Rf'],
  ['哪个式子可推导下图结论？', 'i_1+i_2=i_f', 'i_1=i_2+i_f', 'i_2=i_1+i_f']
];
const png = (encoded) => 'data:image/png;base64,' + encoded;

function makePaper(t, wrapped = true) {
  const markup = subquestions.map(([text, ...options], index) => {
    const content = `<div class="ti-q-c">${text}${index === 4 ? '<img src="formula.png">' : ''}</div><div class="ti-alist">${options.map((option, n) => `<label class="ti-a"><input type="radio" name="q${index}"><span class="ti-a-i">${String.fromCharCode(65 + n)}.</span><span class="ti-a-c">${option}</span></label>`).join('')}</div>`;
    return wrapped ? `<div class="smallTest-view">${content}</div>` : content;
  }).join('');
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div><div class="testPaperShow"><div class="queContainer"><div class="ti-q-c">反相求和电路如下图所示。<img src="circuit.png"></div>${markup}</div></div>`, { url: 'https://www.uooc.net.cn/home/learn/index#/summing', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  return dom;
}

test('题干外的共用电路图与小问独立配图按位置区分，保留行内公式',t=>{
  const {window} = makePaper(t);
  const doc = window.document;
  const stem = doc.querySelector('.ti-q-c');
  stem.after(stem.querySelector('img'));
  doc.querySelectorAll('.smallTest-view .ti-q-c')[2].insertAdjacentHTML('afterend','<p><img src="local.png"></p>');
  const adapter = createDOMAdapter(window,{ imageMode:()=>true });
  const questions = adapter.paper().questions;
  const sources = q => adapter.imageNodes(q).map(el=>el.getAttribute('src'));
  assert.deepEqual(sources(questions[0].sharedContext),['circuit.png']);
  assert.deepEqual(questions.map(sources),[[],[],['local.png'],[],['formula.png']]);
});

function makeMixedPaper(t, wrapped) {
  const dom = makePaper(t);
  const box = dom.window.document.querySelector('.queContainer');
  const fields = (count) => Array.from({ length: count }, (_, i) => `<label>第${i + 1}空:</label><textarea></textarea>`).join('');
  const choiceOptions = (n) => `<div class="ti-alist">${['10%', '1%', '0.1%', '0.01%'].map((text) => `<label class="ti-a"><input type="radio" name="q${n}"><span class="ti-a-c">${text}</span></label>`).join('')}</div>`;
  function group(text, answers) {
    const content = `<div class="ti-q-c">${text}</div>${answers}`;
    return wrapped ? `<div class="smallTest-view">${content}</div>` : content;
  }
  box.innerHTML = '<div class="ti-q-c">同相放大电路如下图。<img src="circuit.png"></div>' +
    group('开环增益很大时，闭环增益近似为多少？', fields(1)) +
    group('开环增益为60dB（10<sup>3</sup>）时，误差是多少？', choiceOptions(2)) +
    group('开环增益为100dB（10<sup>5</sup>）时，上述误差是多少？', choiceOptions(3)) +
    group('开环增益越大，误差越（大、小），增益很（大、小）时可用近似值。', fields(2));
  return dom;
}

for (const wrapped of [true, false]) {
  test(`组合题混合填空和单选${wrapped ? '且各有容器' : '且文本框没有专用容器'}时，分别绑定四小问`, (t) => {
    const dom = makeMixedPaper(t, wrapped);
    const adapter = createDOMAdapter(dom.window, { imageMode: () => true });
    const paper = adapter.paper();
    assert.equal(paper.error, undefined);
    assert.deepEqual(paper.questions.map((q) => q.kind), ['blank', 'choice', 'choice', 'blank']);
    assert.deepEqual(paper.questions.map((q) => q.blankCount), [1, undefined, undefined, 2]);
    assert.deepEqual(paper.questions[1].options, ['10%', '1%', '0.1%', '0.01%']);
    assert.ok(paper.questions.every((q) => q.sharedContext.root === paper.questions[0].sharedContext.root && q.groupNumber === 1));
    assert.match(paperToText(paper), /第4题【填空题，共2空】/);
    const answers = [['10'], [2], [4], ['小', '大']];
    answers.forEach((answer, i) => adapter.fillPaperQuestion(paper, i, answer));
    adapter.verifyPaper(paper, answers);
  });
}

test('混合题的局部电路图能绑定第1大题并用于全部四个小问', async (t) => {
  const { window } = makeMixedPaper(t, true);
  const circuit = png('Y2lyY3VpdA=');
  window.localStorage.setItem('uooc-local-playback-v1', JSON.stringify({ inputMode: 'image' }));
  window.setInterval = () => 0;
  window.fetch = () => { throw new Error('已绑定电路图'); };
  window.GM_getValue = (key, fallback) => key === 'uooc-local-deepseek-key' ? 'mock' : key === 'uooc-local-deepseek-v1' ? { enabled: true, autoSubmit: false, model: 'deepseek-flash' } : fallback;
  window.FileReader = class { readAsDataURL() { this.result = circuit; this.onload(); } };
  const answers = [['10'], [2], [4], ['小', '大']];
  const inputs = [];
  window.GM_xmlhttpRequest = (request) => {
    const result = answers[inputs.length];
    inputs.push(JSON.parse(request.data).messages[1].content);
    request.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers: result, uncertain: false }) } }] }) });
    return { abort() {} };
  };
  window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const panel = window.document.getElementById('uooc-local-helper').shadowRoot;
  panel.getElementById('image-question').value = 'group:1';
  const file = panel.getElementById('image-file');
  Object.defineProperty(file, 'files', { value: [new window.File(['mock'], 'circuit.png', { type: 'image/png' })] });
  await file.onchange();
  assert.match(panel.getElementById('image-bindings').textContent, /1/);
  assert.match(panel.getElementById('image-status').textContent, /共用题图/);
  panel.getElementById('answer-paper').click();
  await new Promise(setImmediate);
  assert.equal(inputs.length, 4, panel.getElementById('status').textContent);
  assert.ok(inputs.every((content) => content[1].image_url.url === circuit));
  const payloads = inputs.map((content) => JSON.parse(content[0].text.split('\n')[0]));
  assert.deepEqual(payloads.map((body) => body.blank_count), [1, undefined, undefined, 2]);
  assert.deepEqual(Array.from(window.document.querySelectorAll('textarea'), (field) => field.value), ['10', '小', '大']);
  panel.getElementById('stop').click();
});

test('第1问已答且共用电路图有效时，第2问读图失败只定位第2问补图', async (t) => {
  const { window } = makeMixedPaper(t, true);
  const second = window.document.querySelectorAll('.smallTest-view .ti-q-c')[1];
  second.querySelector('sup').replaceWith(window.document.createElement('img'));
  second.querySelector('img').src = 'https://figures.example.net/power.png';
  const circuit = png('Y2lyY3VpdA=');
  const formula = png('Zm9ybXVsYQ=');
  window.localStorage.setItem('uooc-local-playback-v1', JSON.stringify({ inputMode: 'image', autoCapture: true }));
  window.setInterval = () => 0;
  let sharePrompts = 0;
  Object.defineProperty(window.navigator, 'mediaDevices', { value: { getDisplayMedia() { sharePrompts++; throw new Error('不应请求共享'); } } });
  window.fetch = async () => { throw new Error('CORS'); };
  window.GM_getValue = (key, fallback) => key === 'uooc-local-deepseek-key' ? 'mock' : key === 'uooc-local-deepseek-v1' ? { enabled: true, autoSubmit: false } : fallback;
  window.FileReader = class { readAsDataURL(file) { this.result = file.name === 'circuit.png' ? circuit : formula; this.onload(); } };
  const requests = [];
  window.GM_xmlhttpRequest = (request) => {
    const content = JSON.parse(request.data).messages[1].content;
    requests.push(content);
    const question = JSON.parse(content[0].text.split('\n')[0]);
    const answers = question.blank_count ? Array(question.blank_count).fill('10') : [2];
    request.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers, uncertain: false }) } }] }) });
    return { abort() {} };
  };
  const script = fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8');
  window.eval(script);
  const panel = window.document.getElementById('uooc-local-helper').shadowRoot;
  const target = panel.getElementById('image-question');
  target.value = 'group:1';
  const file = panel.getElementById('image-file');
  Object.defineProperty(file, 'files', { configurable: true, value: [new window.File(['mock'], 'circuit.png', { type: 'image/png' })] });
  await file.onchange();
  panel.getElementById('answer-paper').click();
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  assert.equal(requests[0][1].image_url.url, circuit);
  assert.equal(window.document.querySelector('textarea').value, '10');
  assert.match(panel.getElementById('status').textContent, /第 1 大题 · 小问 2的题图或公式/);
  assert.match(panel.getElementById('image-recovery-hint').textContent, /共用题图已绑定/);
  assert.equal(target.value, 'group:1');
  panel.getElementById('locate-image-target').click();
  assert.equal(target.value, '2');
  assert.match(panel.getElementById('image-bindings').textContent, /第 1 大题共用题图已绑定/);
  Object.defineProperty(file, 'files', { value: [new window.File(['mock'], 'formula.png', { type: 'image/png' })] });
  await file.onchange();
  panel.getElementById('answer-paper').click();
  await new Promise(setImmediate);
  assert.equal(requests.length, 5, panel.getElementById('status').textContent);
  assert.deepEqual(requests[2].slice(1).map((entry) => entry.image_url.url), [circuit, formula]);
  assert.equal(sharePrompts, 0);
  panel.getElementById('stop').click();
});

test('第1问含本地公式图时，可以另行上传本组共用图', async (t) => {
  const { window } = makeMixedPaper(t, true);
  window.document.querySelector('.smallTest-view .ti-q-c').insertAdjacentHTML('beforeend', '<img src="own.png">');
  window.document.querySelector('.testPaperShow').insertAdjacentHTML('beforeend', '<div class="queContainer"><div class="ti-q-c">下一道独立题</div><label class="ti-a"><input type="radio" name="independent">甲</label><label class="ti-a"><input type="radio" name="independent">乙</label></div>');
  const circuit = png('Y2lyY3VpdA=');
  const formula = png('Zm9ybXVsYQ=');
  window.localStorage.setItem('uooc-local-playback-v1', JSON.stringify({ inputMode: 'image' }));
  window.setInterval = () => 0;
  window.fetch = async (url) => {
    assert.match(url, /own\.png$/);
    return { ok: true, blob: async () => new window.Blob(['formula'], { type: 'image/png' }) };
  };
  window.GM_getValue = (key, fallback) => key === 'uooc-local-deepseek-key' ? 'mock' : key === 'uooc-local-deepseek-v1' ? { enabled: true, autoSubmit: false } : fallback;
  window.FileReader = class { readAsDataURL(blob) { this.result = blob.name ? circuit : formula; this.onload(); } };
  const answers = [['10'], [2], [4], ['小', '大'], [1]];
  const inputs = [];
  window.GM_xmlhttpRequest = (request) => {
    const result = answers[inputs.length];
    inputs.push(JSON.parse(request.data).messages[1].content);
    request.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers: result, uncertain: false }) } }] }) });
    return { abort() {} };
  };
  window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const panel = window.document.getElementById('uooc-local-helper').shadowRoot;
  const number = panel.getElementById('image-question');
  number.value = 'group:1'; number.oninput();
  const file = panel.getElementById('image-file');
  Object.defineProperty(file, 'files', { value: [new window.File(['mock'], 'circuit.png', { type: 'image/png' })] });
  await file.onchange();
  assert.match(panel.getElementById('image-bindings').textContent, /第 1 大题共用题图已绑定/);
  number.value = '4'; number.oninput();
  assert.equal(panel.getElementById('image-preview').getAttribute('src'), circuit);
  number.value = '5'; number.oninput();
  assert.equal(panel.getElementById('image-preview').hidden, true);
  panel.getElementById('answer-paper').click();
  await new Promise(setImmediate);
  assert.equal(inputs.length, 5, panel.getElementById('status').textContent);
  assert.deepEqual(inputs[0].slice(1).map((entry) => entry.image_url.url), [circuit, formula]);
  assert.ok(inputs.slice(1, 4).every((content) => content[1].image_url.url === circuit));
  assert.equal(typeof inputs[4], 'string');
  panel.getElementById('stop').click();
});

for (const wrapped of [true, false]) {
  test(`一份组合题的五组单选${wrapped ? '各有容器' : '直接排列'}时，保留各自的题干、选项与图片`, (t) => {
    const dom = makePaper(t, wrapped);
    const adapter = createDOMAdapter(dom.window, { imageMode: () => true });
    const paper = adapter.paper();
    assert.equal(paper.questions.length, 5);
    assert.equal(new Set(paper.questions.map((q) => q.root)).size, 5);
    assert.deepEqual(paper.questions.map((q) => q.options), subquestions.map((q) => q.slice(1)));
    assert.match(paper.questions[2].text, /共用题干：反相求和电路.*\n当前小问：反相端电压如何确定/);
    assert.doesNotMatch(paper.questions[3].text, /可推导下图结论/);
    assert.deepEqual(adapter.imageNodes(paper.questions[0]).map((img) => img.getAttribute('src')), []);
    assert.deepEqual(adapter.imageNodes(paper.questions[4]).map((img) => img.getAttribute('src')), ['formula.png']);
    assert.deepEqual(adapter.imageNodes(paper.questions[4].sharedContext).map((img) => img.getAttribute('src')), ['circuit.png']);
    assert.match(paperToText(paper), /第5题【单选\/判断】/);
  });
}

test('第1大题共用电路图可与第5题单独公式叠加，五个答案只填写各自选项', async (t) => {
  const dom = makePaper(t);
  const { window } = dom;
  window.localStorage.setItem('uooc-local-playback-v1', JSON.stringify({ inputMode: 'image' }));
  window.setInterval = () => 0;
  window.fetch = () => { throw new Error('已上传截图，不该读取网页图片'); };
  window.GM_getValue = (key, fallback) => key === 'uooc-local-deepseek-key' ? 'mock' : key === 'uooc-local-deepseek-v1' ? { enabled: true, autoSubmit: false, model: 'deepseek-flash' } : fallback;
  const requests = [];
  const picks = [1, 2, 1, 3, 1];
  window.GM_xmlhttpRequest = (request) => {
    const i = requests.length;
    requests.push(JSON.parse(request.data));
    request.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers: [picks[i]], uncertain: false }) } }] }) });
    return { abort() {} };
  };
  window.FileReader = class { readAsDataURL(file) { this.result = png(file.name); this.onload(); } };
  window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const panel = window.document.getElementById('uooc-local-helper').shadowRoot;
  async function upload(number, encoded) {
    panel.getElementById('image-question').value = String(number);
    const file = panel.getElementById('image-file');
    Object.defineProperty(file, 'files', { configurable: true, value: [new window.File(['mock'], encoded, { type: 'image/png' })] });
    await file.onchange();
  }
  const circuit = 'Y2lyY3VpdA=';
  const formula = 'Zm9ybXVsYQ=';
  await upload('group:1', circuit);
  assert.match(panel.getElementById('image-status').textContent, /共用题图/);
  await upload(5, formula);
  assert.match(panel.getElementById('image-bindings').textContent, /已绑定题号：5.*第 1 大题共用题图/);
  assert.equal(requests.length, 0);
  panel.getElementById('answer-paper').click();
  // setImmediate lets the mocked request and the answer writes finish without a wall-clock delay.
  await new Promise(setImmediate);
  assert.equal(requests.length, 5, panel.getElementById('status').textContent);
  for (const [i, request] of requests.entries()) {
    const content = request.messages[1].content;
    const data = JSON.parse(content[0].text.split('\n')[0]);
    assert.deepEqual(data.options.map(({ text }) => text), subquestions[i].slice(1));
    assert.deepEqual(content.slice(1).map((part) => part.image_url.url), i === 4 ? [png(circuit), png(formula)] : [png(circuit)]);
    const marked = Array.from(window.document.querySelectorAll(`input[name="q${i}"]`)).findIndex((el) => el.checked);
    assert.equal(marked + 1, picks[i]);
  }
  panel.getElementById('stop').click();
});

test('进入测验后自动解析，两个大题的小问按结构分别接收大题、试卷及指定题组图片', async (t) => {
  const { window } = makeMixedPaper(t, true);
  const paper = window.document.querySelector('.testPaperShow');
  const second = paper.firstElementChild.cloneNode(true);
  second.querySelectorAll('img').forEach((image) => image.remove());
  second.querySelector('.ti-q-c').textContent = '第二大题的说明。';
  second.querySelectorAll('input').forEach((input) => { input.name += '-second'; });
  paper.append(second);
  window.setInterval = () => 0;
  window.fetch = () => { throw new Error('已提供所需截图'); };
  window.GM_getValue = (key, fallback) => key === 'uooc-local-deepseek-key' ? 'mock' : key === 'uooc-local-deepseek-v1' ? { enabled: true, autoSubmit: false } : fallback;
  window.FileReader = class { readAsDataURL(file) { this.result = png(file.name); this.onload(); } };
  const requests = [];
  window.GM_xmlhttpRequest = (request) => {
    const content = JSON.parse(request.data).messages[1].content;
    const data = JSON.parse(content[0].text.split('\n')[0]);
    const answers = data.blank_count ? Array(data.blank_count).fill('10') : [1];
    requests.push(content);
    request.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers, uncertain: false }) } }] }) });
    return { abort() {} };
  };
  window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const panel = window.document.getElementById('uooc-local-helper').shadowRoot;
  const picker = panel.getElementById('image-question');
  const file = panel.getElementById('image-file');
  assert.match(panel.getElementById('structure-status').textContent, /8 道.*2 道大题/);
  assert.match(picker.querySelector('option[value="1"]').textContent, /第 1 大题 · 小问 1.*开环增益/);
  assert.match(picker.querySelector('option[value="5"]').textContent, /第 2 大题 · 小问 1.*开环增益/);
  const mode = panel.getElementById('input-mode');
  assert.equal(mode.value, 'text');
  mode.value = 'image'; mode.onchange();
  async function upload(target, data) {
    picker.value = target;
    picker.oninput();
    Object.defineProperty(file, 'files', { configurable: true, value: [new window.File(['mock'], data, { type: 'image/png' })] });
    await file.onchange();
  }
  const whole = 'cGFwZXI=';
  const group = 'Z3JvdXA=';
  const subset = 'c3Vic2V0';
  await upload('paper', whole);
  await upload('group:1', group);
  picker.value = 'subset'; picker.oninput();
  for (const option of panel.getElementById('image-subset').options) option.selected = ['2', '5'].includes(option.value);
  await upload('subset', subset);
  assert.match(panel.getElementById('image-bindings').textContent, /整份试卷共用题图.*第 1 大题共用题图.*题号 2、5/);
  panel.getElementById('answer-paper').click();
  await new Promise(setImmediate);
  assert.equal(requests.length, 8, panel.getElementById('status').textContent);
  const sent = requests.map((content) => content.slice(1).map((part) => part.image_url.url));
  assert.deepEqual(sent[0], [png(whole), png(group)]);
  assert.deepEqual(sent[1], [png(whole), png(subset), png(group)]);
  assert.deepEqual(sent[4], [png(whole), png(subset)]);
  assert.deepEqual(sent[5], [png(whole)]);
  panel.getElementById('stop').click();
});
