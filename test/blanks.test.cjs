const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { createDOMAdapter, askDeepSeek, createPaperSolver, createQuizSolver, createController, paperToText } = require('../uooc-helper.user.js');

const stem = '如果一个放大器的电流放大器模型中，输入电阻为100欧姆，输出电阻为50欧姆，短路电流放大倍数为100。在这个放大器的输入端施加了一个正弦电压，有效值为10mV。1）输出端短路，输出电流有效值为（ ）mA，电流放大倍数=（ ）；2）输出端连接50欧姆电阻，输出电流有效值为（ ）mA，电流放大倍数=（ ），电压放大倍数Au=（ ）。';
const values = ['10', '100', '5', '50', '25'];
const config = { enabled: true, autoSubmit: false, key: 'mock-key', model: 'deepseek-flash' };
const response = (answers, uncertain = false) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers, uncertain }) } }] });
const blankHTML = `<div class="ti-q-c">${stem}</div>${values.map((_, i) => `<label>第${i + 1}空：</label><textarea class="ue-container1"></textarea>`).join('')}`;

function setup({ videoQuiz = false } = {}) {
  const dom = new JSDOM(videoQuiz ? `<div id="quizLayer">${blankHTML}<button id="submit">提交</button></div>` : `<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div><div class="testPaperShow"><div class="testPaper-Top">练习（过关分数70）</div><div class="queContainer"><div class="queItems-type">填空题</div>${blankHTML}</div><button id="submit">提交试卷</button></div>`, { url: 'https://www.uooc.net.cn/home/learn/index', runScripts: 'outside-only' });
  const adapter = createDOMAdapter(dom.window);
  return { dom, doc: dom.window.document, adapter };
}

test('提取截图同类题目：一题五空，保留完整题干和空格顺序', () => {
  const f = setup(); const paper = f.adapter.paper();
  assert.equal(paper.questions.length, 1);
  assert.equal(paper.questions[0].kind, 'blank');
  assert.equal(paper.questions[0].blankCount, 5);
  assert.equal(paper.questions[0].text, stem);
  assert.deepEqual(paper.questions[0].blanks.map((b) => b.label), ['第1空：', '第2空：', '第3空：', '第4空：', '第5空：']);
  assert.match(paperToText(paper), /填空题，共5空/);
  f.dom.window.close();
});

test('填空 API 请求明确五个字符串答案；保留负号、小数和分数', async () => {
  const f = setup(); const q = f.adapter.paper().questions[0];
  let sent;
  const answers = await askDeepSeek(q, config, async (request) => { sent = request; return response([' -10 ', '1e-3', '1/2', '0.5', '25']); });
  assert.deepEqual(answers, ['-10', '1e-3', '1/2', '0.5', '25']);
  const user = JSON.parse(sent.body.messages[1].content);
  assert.equal(user.type, 'blank'); assert.equal(user.blank_count, 5);
  assert.match(sent.body.messages[0].content, /字符串数组/);
  f.dom.window.close();
});

test('答案数量不符、数字类型、空答案、不确定结果均拒绝，不写入网页', async () => {
  const f = setup(); const q = f.adapter.paper().questions[0];
  for (const [answers, uncertain] of [[['10'], false], [[10, 100, 5, 50, 25], false], [['10', '', '5', '50', '25'], false], [values, true]]) {
    await assert.rejects(askDeepSeek(q, config, async () => response(answers, uncertain)), /无效|无法确定/);
  }
  assert.ok(Array.from(f.doc.querySelectorAll('textarea')).every((el) => el.value === ''));
  f.dom.window.close();
});

test('逐空填写并触发 input/change/blur，支持页面保存答案', () => {
  const f = setup(); const paper = f.adapter.paper();
  const events = [];
  for (const el of f.doc.querySelectorAll('textarea')) for (const type of ['input', 'change', 'blur']) el.addEventListener(type, () => events.push(type));
  f.adapter.fillPaperQuestion(paper, 0, values);
  f.adapter.verifyPaper(paper, [values]);
  assert.deepEqual(Array.from(f.doc.querySelectorAll('textarea'), (el) => el.value), values);
  assert.equal(events.filter((type) => type === 'input').length, 5);
  assert.equal(events.filter((type) => type === 'change').length, 5);
  assert.equal(events.filter((type) => type === 'blur').length, 5);
  f.dom.window.close();
});

test('填空输入框发生变化或内容被页面改写时，验证失败不交卷', () => {
  const f = setup(); const paper = f.adapter.paper();
  f.adapter.fillPaperQuestion(paper, 0, values);
  f.doc.querySelector('textarea').value = '';
  assert.throws(() => f.adapter.verifyPaper(paper, [values]), /未正确填写/);
  f.doc.querySelector('textarea').remove();
  assert.throws(() => f.adapter.fillPaperQuestion(paper, 0, values), /输入框已变化/);
  f.dom.window.close();
});

test('填空长度限制不会静默截断，输入框不可编辑时也会停止', () => {
  const f = setup(); const paper = f.adapter.paper();
  f.doc.querySelector('textarea').maxLength = 1;
  assert.throws(() => f.adapter.fillPaperQuestion(paper, 0, values), /长度限制/);
  f.doc.querySelector('textarea').readOnly = true;
  assert.match(f.adapter.paper().error, /无法编辑/);
  f.dom.window.close();
});

test('填空测试完成整卷作答与提交确认，提交只发生一次', async () => {
  const f = setup(); const paper = f.adapter.paper();
  let now = 0, submitted = 0;
  f.doc.getElementById('submit').onclick = () => { submitted++; f.doc.querySelector('.testPaper-Top').textContent = '提交时间：今天 得分：100'; };
  const solver = createPaperSolver({ ...f.adapter, config: () => ({ ...config, autoSubmit: true }), now: () => now, report() {}, wait: async (ms) => { now += ms; }, transport: async () => response(values) });
  const result = await solver.solve(paper, f.adapter.rows()[0].key);
  assert.deepEqual(result, { submitted: true }); assert.equal(submitted, 1);
  assert.deepEqual(Array.from(f.doc.querySelectorAll('textarea'), (el) => el.value), values);
  f.dom.window.close();
});

test('视频内填空弹题：填完并提交，关闭弹题后可交回播放控制器', async () => {
  const f = setup({ videoQuiz: true }); const q = f.adapter.quiz();
  let now = 0;
  assert.equal(q.kind, 'blank');
  f.doc.getElementById('submit').onclick = () => { f.doc.getElementById('quizLayer').hidden = true; };
  const solver = createQuizSolver({ ...f.adapter, config: () => ({ ...config, autoSubmit: true }), now: () => now, report() {}, wait: async (ms) => { now += ms; }, transport: async () => response(values) });
  assert.deepEqual(await solver.solve(q), { submitted: true });
  assert.deepEqual(Array.from(f.doc.querySelectorAll('textarea'), (el) => el.value), values);
  f.dom.window.close();
});

test('题目提取按钮只读取题干，不调用 API，不修改已填答案', () => {
  const f = setup(); let requests = 0;
  f.doc.querySelector('textarea').value = '已有答案';
  f.dom.window.GM_xmlhttpRequest = () => { requests++; };
  f.dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const shadow = f.doc.getElementById('uooc-local-helper').shadowRoot;
  shadow.getElementById('extract-paper').click();
  assert.match(shadow.getElementById('extracted-text').value, /共5空/);
  assert.equal(shadow.getElementById('extracted-text').value.includes('已有答案'), false);
  assert.equal(f.doc.querySelector('textarea').value, '已有答案'); assert.equal(requests, 0);
  assert.equal(shadow.getElementById('extraction').hidden, false);
  f.dom.window.close();
});

test('回答当前测验从当前选择开始，完成后向后查找，不返回旧视频', async () => {
  const f = setup(); let now = 0;
  const key = f.adapter.rows()[0].key;
  let calls = 0;
  const controller = createController({ ...f.adapter, now: () => now, report() {}, remember() {}, configure() {},
    solvePaper: async () => { calls++; f.doc.querySelector('.basic').classList.add('complete'); return { submitted: true }; }
  });
  controller.startCurrentPaper();
  await new Promise((resolve) => setImmediate(resolve));
  now += 3000; controller.tick(); controller.tick();
  assert.equal(calls, 1); assert.equal(controller.isRunning(), false);
  assert.equal(f.adapter.selected(key), true);
  f.dom.window.close();
});

test('同源 iframe 内的填空输入框使用该文档的原生 setter 与事件', () => {
  const dom = new JSDOM('<iframe></iframe>', { url: 'https://www.uooc.net.cn/home/learn/index' });
  const child = dom.window.document.querySelector('iframe').contentDocument;
  child.body.innerHTML = '<div class="testPaperShow"><div class="queContainer">' + blankHTML + '</div></div>';
  const adapter = createDOMAdapter(dom.window); const paper = adapter.paper();
  adapter.fillPaperQuestion(paper, 0, values); adapter.verifyPaper(paper, [values]);
  assert.deepEqual(Array.from(child.querySelectorAll('textarea'), (el) => el.value), values);
  dom.window.close();
});

test('提取按钮也支持视频内的填空弹题', () => {
  const f = setup({ videoQuiz: true });
  f.dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const shadow = f.doc.getElementById('uooc-local-helper').shadowRoot;
  shadow.getElementById('extract-paper').click();
  assert.match(shadow.getElementById('extracted-text').value, /填空题，共5空/);
  assert.equal(f.doc.getElementById('quizLayer').hidden, false);
  f.dom.window.close();
});

test('章节试卷复用 smallTest-view 类时不会被误识别为视频弹题', async () => {
  for (const position of ['self', 'parent', 'child']) {
    const f = setup(); const root = f.doc.querySelector('.testPaperShow');
    if (position === 'self') root.classList.add('smallTest-view');
    if (position === 'parent') {
      const wrapper = f.doc.createElement('div'); wrapper.className = 'smallTest-view mpopup';
      root.before(wrapper); wrapper.append(root);
    }
    if (position === 'child') f.doc.querySelector('.queContainer').classList.add('smallTest-view');
    assert.equal(f.adapter.quiz(), null);
    assert.equal(f.adapter.blocker(false, true), null);
    let paperCalls = 0, quizCalls = 0;
    const controller = createController({ ...f.adapter, now: () => 0, report() {}, remember() {}, configure() {},
      solveQuiz: async () => { quizCalls++; return { submitted: true }; },
      solvePaper: async () => { paperCalls++; return { submitted: false }; }
    });
    controller.startCurrentPaper(); await new Promise((resolve) => setImmediate(resolve));
    assert.equal(paperCalls, 1); assert.equal(quizCalls, 0);
    f.dom.window.close();
  }
});

test('当前章节测验任务有优先权，不调用视频弹题识别器', async () => {
  const f = setup(); let quizReads = 0, paperCalls = 0;
  const controller = createController({ ...f.adapter, now: () => 0, report() {}, remember() {}, configure() {},
    quiz: () => { quizReads++; throw new Error('不应读取视频弹题'); }, solveQuiz: async () => ({}),
    solvePaper: async () => { paperCalls++; return { submitted: false }; }
  });
  controller.startCurrentPaper(); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(quizReads, 0); assert.equal(paperCalls, 1);
  f.dom.window.close();
});

test('多段题干与换行全部保留，不能只读取第一段条件', () => {
  const f = setup();
  f.doc.querySelector('.ti-q-c').outerHTML = '<div class="ti-q-c">已知条件<br>输入10mV</div><div class="ti-q-c">1）短路情况</div><div class="ti-q-c">2）接入50欧姆负载</div>';
  assert.equal(f.adapter.paper().questions[0].text, '已知条件\n输入10mV\n1）短路情况\n2）接入50欧姆负载');
  f.dom.window.close();
});

test('填空默认启用深度思考且留出推理预算，也可明确关闭', async () => {
  const f = setup(); const q = f.adapter.paper().questions[0];
  let body;
  const transport = async (request) => { body = request.body; return response(values); };
  await askDeepSeek(q, config, transport);
  assert.equal(body.thinking.type, 'enabled'); assert.equal(body.max_tokens, 16384);
  await askDeepSeek(q, { ...config, reasoning: false }, transport);
  assert.equal(body.thinking.type, 'disabled');
  f.dom.window.close();
});

test('不确定时显示模型原因并隐藏可能的密钥，不强制填写', async () => {
  const f = setup(); const q = f.adapter.paper().questions[0];
  await assert.rejects(askDeepSeek(q, config, async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers: [], uncertain: true, reason: '题干缺少负载条件 sk-secret123' }) } }] })), (error) => error.message.includes('负载条件') && !error.message.includes('sk-secret123'));
  assert.ok(Array.from(f.doc.querySelectorAll('textarea')).every((el) => el.value === ''));
  f.dom.window.close();
});

test('真实反馈：ti-alist/ti-a 包装的第1空至第5空是填空，不是ABCDE选项', async () => {
  for (const videoQuiz of [false, true]) {
    const f = setup({ videoQuiz });
    const root = videoQuiz ? f.doc.getElementById('quizLayer') : f.doc.querySelector('.queContainer');
    root.innerHTML = `<div class="ti-q-c">${stem}</div><div class="ti-alist">${values.map((_, i) => `<div class="ti-a"><span class="ti-a-i">第${i + 1}空:</span><textarea class="ue-container1"></textarea></div>`).join('')}</div>`;
    const q = videoQuiz ? f.adapter.quiz() : f.adapter.paper().questions[0];
    assert.equal(q.kind, 'blank'); assert.equal(q.blankCount, 5);
    const text = paperToText({ questions: [q] });
    assert.match(text, /填空题，共5空/); assert.equal(text.includes('A. 第1空'), false);
    let userData;
    const answers = await askDeepSeek(q, config, async (request) => { userData = JSON.parse(request.body.messages[1].content); return response(values); });
    assert.equal(userData.type, 'blank'); assert.equal(userData.blank_count, 5); assert.equal(userData.options, undefined);
    if (videoQuiz) { f.adapter.fillQuiz(q, answers); f.adapter.verifyQuiz(q, answers); }
    else { const paper = f.adapter.paper(); f.adapter.fillPaperQuestion(paper, 0, answers); f.adapter.verifyPaper(paper, [answers]); }
    assert.deepEqual(Array.from(root.querySelectorAll('textarea'), (el) => el.value), values);
    f.dom.window.close();
  }
});
