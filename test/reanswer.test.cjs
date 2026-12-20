const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createDOMAdapter, createPaperSolver, createQuizSolver, createController, prepareVisualQuestion } = require('../uooc-helper.user.js');

const config = { enabled: true, autoSubmit: false, key: 'mock', model: 'deepseek-flash' };
const response = (value) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers: [value], uncertain: false }) } }] });
function fixture(t, popup = false) {
  const question = '<div class="ti-q-c">求输入电压对应的输出电压。</div><label>第1空：</label><textarea></textarea>';
  const dom = new JSDOM(popup ? `<div id="quizLayer">${question}</div>` : `<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div><div class="testPaperShow"><div class="queContainer">${question}</div></div>`, { url: 'https://www.uooc.net.cn/home/learn/index#/course/section1' });
  t.after(() => dom.window.close());
  const adapter = createDOMAdapter(dom.window);
  const io = { ...adapter, config: () => config, now: () => 0, report() {}, wait: async () => {} };
  return { dom, doc: dom.window.document, adapter, io, key: adapter.rows()[0]?.key };
}

test('同一份可编辑试卷可以多次请求，每次使用新返回的答案', async (t) => {
  const f = fixture(t); let calls = 0;
  const solver = createPaperSolver({ ...f.io, transport: async () => response(String(++calls)) });
  await solver.solve(f.adapter.paper(), f.key);
  assert.equal(f.doc.querySelector('textarea').value, '1');
  await solver.solve(f.adapter.paper(), f.key);
  assert.equal(calls, 2); assert.equal(f.doc.querySelector('textarea').value, '2');
});

for (const popup of [false, true]) {
  for (const change of ['route', 'question-id', 'field']) {
    test(`${popup ? '视频弹题' : '章节测验'}等待模型时${change}变化，旧回答不能写入`, async (t) => {
      const f = fixture(t, popup); let resolve;
      const solver = (popup ? createQuizSolver : createPaperSolver)({ ...f.io, transport: () => new Promise((done) => { resolve = done; }) });
      const pending = popup ? solver.solve(f.adapter.quiz()) : solver.solve(f.adapter.paper(), f.key);
      if (change === 'route') f.dom.window.location.hash = '#/course/section2';
      if (change === 'question-id') (popup ? f.doc.querySelector('#quizLayer') : f.doc.querySelector('.queContainer')).setAttribute('data-question-id', 'new-question');
      if (change === 'field') f.doc.querySelector('textarea').replaceWith(f.doc.createElement('textarea'));
      resolve(response('旧答案'));
      await assert.rejects(pending, /变化|重建/);
      assert.equal(f.doc.querySelector('textarea').value, '');
    });
  }
}

test('新版请求先完成后旧请求才返回，旧响应不能覆盖新答案', async (t) => {
  const f = fixture(t); const replies = [];
  const solver = createPaperSolver({ ...f.io, transport: () => new Promise((done) => replies.push(done)) });
  const old = solver.solve(f.adapter.paper(), f.key);
  const rejected = assert.rejects(old, /取消/);
  const latest = solver.solve(f.adapter.paper(), f.key);
  replies[1](response('新答案')); await latest;
  replies[0](response('旧答案')); await rejected;
  assert.equal(f.doc.querySelector('textarea').value, '新答案');
});

test('运行中的统一答题按钮可取消旧轮并重新请求当前弹题', async (t) => {
  const f = fixture(t, true); const replies = [];
  const solver = createQuizSolver({ ...f.io, transport: () => new Promise((done) => replies.push(done)) });
  const controller = createController({ ...f.io, solveQuiz: solver.solve, cancelQuiz: solver.cancel, remember() {}, configure() {} });
  controller.answerCurrent(); await new Promise(setImmediate);
  controller.answerCurrent(); await new Promise(setImmediate);
  assert.equal(replies.length, 2);
  replies[1](response('新答案')); await new Promise(setImmediate);
  replies[0](response('旧答案')); await new Promise(setImmediate);
  assert.equal(f.doc.querySelector('textarea').value, '新答案');
  assert.equal(controller.isRunning(), false);
});

test('切换题目后清除复用输入框中的助手旧值，保留手动修改', (t) => {
  const f = fixture(t); const field = f.doc.querySelector('textarea');
  f.adapter.fillPaperQuestion(f.adapter.paper(), 0, ['助手旧答案']);
  f.adapter.clearStaleAnswers(); assert.equal(field.value, '助手旧答案');
  f.dom.window.location.hash = '#/course/section2';
  f.adapter.clearStaleAnswers(); assert.equal(field.value, '');
  f.adapter.fillPaperQuestion(f.adapter.paper(), 0, ['助手新答案']);
  field.value = '用户修改';
  f.doc.querySelector('.ti-q-c').textContent = '下一道题';
  f.adapter.clearStaleAnswers(); assert.equal(field.value, '用户修改');
});

test('侧栏任务已换而题干和地址未换时，清除助手旧答案', (t) => {
  const f = fixture(t);
  f.doc.querySelector('.resourcelist').insertAdjacentHTML('beforeend', '<div class="basic"><i class="icon-dingdanguanli"></i><span class="tag-source-name">下一测验</span></div>');
  f.adapter.fillPaperQuestion(f.adapter.paper(), 0, ['旧答案']);
  const rows = f.doc.querySelectorAll('.basic'); rows[0].classList.remove('active'); rows[1].classList.add('active');
  f.adapter.clearStaleAnswers();
  assert.equal(f.doc.querySelector('textarea').value, '');
});

test('同一组选择控件被下一题复用时清除助手上次的勾选', (t) => {
  const f = fixture(t, true);
  f.doc.querySelector('textarea').outerHTML = '<div class="ti-alist"><label><input type="radio" name="q">A</label><label><input type="radio" name="q">B</label></div>';
  f.adapter.fillQuiz(f.adapter.quiz(), [2]);
  assert.equal(f.doc.querySelectorAll('input:checked').length, 1);
  f.doc.querySelector('.ti-q-c').textContent = '下一道选择题';
  f.adapter.clearStaleAnswers();
  assert.equal(f.doc.querySelectorAll('input:checked').length, 0);
});

test('相同题干和容器切换路径后，旧截图不能绑定给下一题', async (t) => {
  const f = fixture(t); const question = f.adapter.paper().questions[0];
  const manualImage = { question, root: question.root, fingerprint: question.fingerprint, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
  f.dom.window.location.hash = '#/course/section2';
  const next = f.adapter.paper().questions[0];
  assert.equal(next.fingerprint, question.fingerprint);
  await assert.rejects(prepareVisualQuestion(next, { mode: 'image', manualImage }), /截图对应的题目已变化/);
});
