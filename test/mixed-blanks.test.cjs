const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { createDOMAdapter, askDeepSeek, createPaperSolver, paperToText } = require('../uooc-helper.user.js');

const config = { enabled: true, autoSubmit: false, key: 'mock', model: 'deepseek-flash' };
const answers = ['11', '1.1%', '0.011%', '小', '大'];
const response = (values = answers) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers: values, uncertain: false }) } }] });
const png = 'data:image/png;base64,iVBORw0KGgo=';
function fixture(t, { popup = false, image = false } = {}) {
  const select = '<select><option value="" disabled selected>请选择</option><option value="1">大</option><option value="2">小</option></select>';
  const parts = `<div class="ti-q-c">用运放组成的电路如下图所示。${image ? '<img src="circuit.png">' : ''}</div>
    <div class="smallTest-view"><div class="ti-q-c">近似电压放大倍数（ ）。</div><div class="ti-alist"><div class="ti-a"><input type="text"></div></div></div>
    <div class="smallTest-view"><div class="ti-q-c">60dB时误差（ ）。</div><div class="ti-alist"><div class="ti-a"><input type="text"></div></div></div>
    <div class="smallTest-view"><div class="ti-q-c">100dB时误差（ ）。</div><div class="ti-alist"><div class="ti-a"><input type="text"></div></div></div>
    <div class="smallTest-view"><div class="ti-q-c">增益越大误差越（大，小），增益很（大，小）时适用近似。</div><div class="ti-alist"><div class="ti-a">${select}</div><div class="ti-a">${select}</div></div></div>`;
  const dom = new JSDOM(popup ? `<div id="quizLayer">${parts}</div>` : `<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div><div class="testPaperShow"><div class="queContainer">${parts}</div></div>`, { url: 'https://www.uooc.net.cn/home/learn/index#/mixed', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const adapter = createDOMAdapter(dom.window, { imageMode: () => image });
  return { dom, doc: dom.window.document, adapter };
}

test('诊断同类结构：一题四段小问，三个输入框和两个下拉框按DOM顺序提取', (t) => {
  const f = fixture(t, { image: true }); const paper = f.adapter.paper(); const q = paper.questions[0];
  assert.equal(q.kind, 'blank'); assert.equal(q.blankCount, 5);
  assert.deepEqual(q.fieldElements.map((field) => field.tagName), ['INPUT', 'INPUT', 'INPUT', 'SELECT', 'SELECT']);
  assert.deepEqual(q.blanks[3].choices, [{ text: '大', value: '1' }, { text: '小', value: '2' }]);
  assert.match(q.text, /用运放.*IMG内容未读取/); assert.match(q.text, /100dB/); assert.match(q.text, /增益很/);
  assert.equal(f.adapter.quiz(), null);
  assert.match(paperToText(paper), /共5空/); assert.match(paperToText(paper), /下拉选择（大 \/ 小）/);
});

test('API携带各下拉框的选项并要求返回文本，填写时转换为页面value并校验', async (t) => {
  const f = fixture(t); const paper = f.adapter.paper(); let request;
  const solver = createPaperSolver({ ...f.adapter, config: () => config, now: () => 0, wait: async () => {}, report() {}, transport: async (req) => { request = req; return response(); } });
  await solver.solve(paper, f.adapter.rows()[0].key);
  const data = JSON.parse(request.body.messages[1].content);
  assert.equal(data.blank_count, 5); assert.deepEqual(data.blanks[4].choices.map((c) => c.text), ['大', '小']);
  assert.match(request.body.messages[0].content, /不能返回选项序号/);
  assert.deepEqual(Array.from(f.doc.querySelectorAll('input,select'), (field) => field.value), ['11', '1.1%', '0.011%', '2', '1']);
  f.adapter.verifyPaper(paper, [answers]);
});

test('无效下拉答案在调用填写前拒绝，不会把前几个输入框先填上', async (t) => {
  const f = fixture(t); const paper = f.adapter.paper();
  const solver = createPaperSolver({ ...f.adapter, config: () => config, now: () => 0, wait: async () => {}, report() {}, transport: async () => response(['11', '1%', '0.01%', '中', '1']) });
  await assert.rejects(solver.solve(paper, f.adapter.rows()[0].key), /匹配下拉框/);
  assert.ok(Array.from(f.doc.querySelectorAll('input,select')).every((el) => el.value === ''));
});

test('下拉选项文本重复时不猜测，模型返回value也拒绝', async (t) => {
  const f = fixture(t); let q = f.adapter.paper().questions[0];
  await assert.rejects(askDeepSeek(q, config, async () => response(['11', '1%', '0.01%', '2', '1'])), /匹配下拉框/);
  f.doc.querySelector('select').insertAdjacentHTML('beforeend', '<option value="3">小</option>');
  q = f.adapter.paper().questions[0];
  await assert.rejects(askDeepSeek(q, config, async () => response()), /匹配下拉框/);
});

test('原生下拉填入触发input/change，页面改写选择时校验失败', (t) => {
  const f = fixture(t); const paper = f.adapter.paper(); const events = [];
  const select = f.doc.querySelector('select');
  select.addEventListener('input', () => events.push('input')); select.addEventListener('change', () => events.push('change'));
  f.adapter.fillPaperQuestion(paper, 0, answers);
  assert.deepEqual(events, ['input', 'change']);
  select.value = '1';
  assert.throws(() => f.adapter.verifyPaper(paper, [answers]), /未正确填写/);
});

test('切题清除助手写入的下拉选择，不误选首项；保留手动改过的选择', (t) => {
  const f = fixture(t); f.adapter.fillPaperQuestion(f.adapter.paper(), 0, answers);
  const selects = f.doc.querySelectorAll('select'); selects[1].value = '2';
  f.dom.window.location.hash = '#/next'; f.adapter.clearStaleAnswers();
  assert.equal(selects[0].selectedIndex, -1); assert.equal(selects[1].value, '2');
});

test('模型等待期间下拉选项改变，旧答案不能写入', async (t) => {
  const f = fixture(t); let resolve;
  const solver = createPaperSolver({ ...f.adapter, config: () => config, now: () => 0, wait: async () => {}, report() {}, transport: () => new Promise((done) => { resolve = done; }) });
  const pending = solver.solve(f.adapter.paper(), f.adapter.rows()[0].key);
  f.doc.querySelector('select option[value="2"]').textContent = '其他';
  resolve(response()); await assert.rejects(pending, /变化/);
  assert.equal(f.doc.querySelector('input').value, '');
});

test('视频内组合题也按五空填写；不会只识别第一组ti-alist', (t) => {
  const f = fixture(t, { popup: true }); const q = f.adapter.quiz();
  assert.equal(q.blankCount, 5); f.adapter.fillQuiz(q, answers); f.adapter.verifyQuiz(q, answers);
});

test('原生下拉未加载或多选下拉会明确暂停', (t) => {
  const f = fixture(t); const select = f.doc.querySelector('select');
  select.multiple = true; assert.match(f.adapter.paper().error, /多选下拉框/);
  select.multiple = false; select.innerHTML = '<option value="">加载中</option>';
  assert.match(f.adapter.paper().error, /选项未加载/);
});

test('截图上传→五空组合题识别→模型→原生输入框与下拉框填写', async (t) => {
  const f = fixture(t, { image: true }); let sent;
  f.dom.window.localStorage.setItem('uooc-local-playback-v1', JSON.stringify({ inputMode: 'image' }));
  f.dom.window.setInterval = () => 0;
  const setTimer = f.dom.window.setTimeout.bind(f.dom.window);
  f.dom.window.setTimeout = (callback, ms) => setTimer(callback, ms === 400 ? 0 : ms);
  f.dom.window.GM_getValue = (key, fallback) => key === 'uooc-local-deepseek-key' ? 'mock' : key === 'uooc-local-deepseek-v1' ? config : fallback;
  f.dom.window.GM_xmlhttpRequest = (request) => { sent = JSON.parse(request.data); request.onload({ status: 200, responseText: JSON.stringify(response()) }); return { abort() {} }; };
  f.dom.window.FileReader = class { readAsDataURL() { this.result = png; this.onload(); } };
  f.dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const shadow = f.doc.getElementById('uooc-local-helper').shadowRoot; const file = shadow.getElementById('image-file');
  Object.defineProperty(file, 'files', { value: [new f.dom.window.File(['image'], 'mixed.png', { type: 'image/png' })] });
  await file.onchange();
  assert.match(shadow.getElementById('image-status').textContent, /截图已绑定/); assert.equal(sent, undefined);
  shadow.getElementById('answer-paper').click();
  await new Promise((resolve) => {
    const status = shadow.getElementById('status');
    const observer = new f.dom.window.MutationObserver(() => {
      if (!/手动提交|停止/.test(status.textContent)) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(status, { childList: true });
  });
  assert.equal(sent.messages[1].content[1].image_url.url, png);
  assert.equal(JSON.parse(sent.messages[1].content[0].text.split('\n')[0]).blank_count, 5);
  assert.deepEqual(Array.from(f.doc.querySelectorAll('input,select'), (field) => field.value), ['11', '1.1%', '0.011%', '2', '1']);
  assert.match(shadow.getElementById('status').textContent, /手动提交/);
});

test('诊断导出控件类型和下拉选项，不导出用户已填答案', (t) => {
  const f = fixture(t); f.doc.querySelector('input').value = '私有草稿值';
  const data = f.adapter.diagnostics(); const controls = data.candidates.find((item) => item.className === 'testPaperShow').controls;
  assert.equal(controls.length, 5); assert.equal(controls[3].tag, 'SELECT'); assert.equal(controls[3].choices[1].text, '小');
  assert.equal(JSON.stringify(data).includes('私有草稿值'), false);
});
