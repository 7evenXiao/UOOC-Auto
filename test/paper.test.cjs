const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createController, createDOMAdapter, createPaperSolver } = require('../uooc-helper.user.js');

const answerResponse = (answers) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers, uncertain: false }) } }] });
const questionHTML = (n, multiple = false) => `<div class="queContainer">
  <div class="queItems-type">${multiple ? '多选题' : '单选题'}</div><div class="ti-q-c">题目 ${n}</div>
  <div class="ti-alist">${[1, 2].map((i) => `<label class="ti-a"><input name="q${n}" type="${multiple ? 'checkbox' : 'radio'}"><span class="ti-a-i">${i}</span><span class="ti-a-c">选项 ${i}</span></label>`).join('')}</div></div>`;

function setup({ autoSubmit = true, transport, completeOnSubmit = true } = {}) {
  const dom = new JSDOM(`<ul class="rank-1"><li class="catalogItem">
    <div class="basic chapter"><div class="oneline">第1章</div></div><ul class="rank-2">
      <li><div class="basic"><div class="oneline">第1节</div></div><div class="resourcelist">
        <div id="videoA" class="basic"><span class="icon-video"></span><span class="tag-source-name">视频A</span></div>
        <div id="testA" class="basic"><span class="icon-dingdanguanli"></span><span class="tag-source-name">测试A</span></div>
      </div></li><li><div class="basic"><div class="oneline">第2节</div></div><div class="resourcelist">
        <div id="videoB" class="basic"><span class="icon-video"></span><span class="tag-source-name">视频B</span></div>
      </div></li></ul></li></ul>
    <div id="player"><video></video></div>
    <div id="paper" hidden><div class="testPaperShow"><div class="testPaper-Top">章节测试</div>${questionHTML(1)}${questionHTML(2, true)}<button id="submitPaper">提交试卷</button></div>
      <div id="commitConfirmDialog" class="mpopup" hidden><p>确认提交测验</p><button id="confirm">提交</button></div></div>`, { url: 'https://www.uooc.net.cn/home/learn/index#/course/section' });
  const doc = dom.window.document;
  const adapter = createDOMAdapter(dom.window);
  const config = { enabled: true, autoSubmit, key: 'mock-key', model: 'deepseek-flash' };
  let now = 0, submits = 0, confirms = 0, requests = 0;
  const logs = [], clicks = [];
  const state = { paused: true, ended: false, currentTime: 0, duration: 100, readyState: 4, currentSrc: 'a', error: null };
  const video = doc.querySelector('video');
  for (const prop of Object.keys(state)) Object.defineProperty(video, prop, { configurable: true, get: () => state[prop] });
  video.play = () => { state.paused = false; return Promise.resolve(); };
  video.pause = () => { state.paused = true; };
  for (const id of ['videoA', 'testA', 'videoB']) doc.getElementById(id).onclick = () => {
    clicks.push(id);
    doc.querySelectorAll('.resourcelist > .basic').forEach((el) => el.classList.remove('active'));
    doc.getElementById(id).classList.add('active');
    doc.getElementById('paper').hidden = id !== 'testA';
    doc.getElementById('player').hidden = id === 'testA';
    if (id !== 'testA') { state.currentSrc = id; state.ended = false; state.currentTime = 0; }
  };
  doc.getElementById('submitPaper').onclick = () => { submits++; doc.getElementById('commitConfirmDialog').hidden = false; };
  doc.getElementById('confirm').onclick = () => {
    confirms++; doc.getElementById('commitConfirmDialog').hidden = true;
    doc.querySelector('.testPaper-Top').textContent = '提交时间：2026-11-24 得分：100';
    if (completeOnSubmit) doc.getElementById('testA').classList.add('complete');
  };
  const io = { ...adapter, config: () => config, now: () => now, report: (value) => logs.push(value),
    wait: async (ms, signal) => { if (signal.aborted) throw new Error('已取消'); now += ms; },
    transport: async (...args) => { requests++; return transport ? transport(...args) : answerResponse(requests % 2 ? [2] : [1, 2]); }
  };
  const solver = createPaperSolver(io);
  const controller = createController({ ...io, solvePaper: solver.solve, cancelQuiz: solver.cancel, canSolvePaper: () => config.enabled, configure() {}, remember() {} });
  return { dom, doc, adapter, io, config, solver, controller, video, state, logs, clicks,
    counts: () => ({ submits, confirms, requests }),
    tick(ms = 3000) { now += ms; controller.tick(); },
    async flush() { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); },
    openTest() { doc.getElementById('testA').click(); return adapter.paper(); }
  };
}

test('两次手动验证失败后继续等待，明确通过且提交按钮启用后进入下一节', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close()); f.openTest();
  const dialog = f.doc.getElementById('commitConfirmDialog');
  dialog.insertAdjacentHTML('afterbegin', '<div id="aliyunCaptcha-checkbox-body"><button id="aliyunCaptcha-checkbox-icon" disabled>安全验证</button></div><div role="alert" id="verification-status"></div><div role="status"><span hidden>验证已通过</span></div>');
  const target = f.doc.getElementById('aliyunCaptcha-checkbox-icon'); const confirm = f.doc.getElementById('confirm');
  const status = f.doc.getElementById('verification-status'); let openedAt = null, passedAt = null, checks = 0;
  const submit = f.doc.getElementById('submitPaper').onclick;
  f.doc.getElementById('submitPaper').onclick = () => { openedAt = f.io.now(); confirm.disabled = true; submit(); };
  target.onclick = () => { checks++; };
  const originalConfirm = confirm.onclick;
  confirm.onclick = () => { assert.ok(f.io.now() - passedAt >= 1500); originalConfirm(); };
  const io = { ...f.io, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (openedAt === null) return;
    const elapsed = f.io.now() - openedAt;
    if (elapsed === 1500) target.disabled = false;
    if (elapsed === 1800 || elapsed === 2700) status.textContent = '安全验证未通过，请重试';
    if (elapsed === 2100 || elapsed === 3000) status.textContent = '正在验证';
    if (elapsed === 3600) {
      status.textContent = '安全验证已通过';
      passedAt = f.io.now();
    }
    if (passedAt !== null && f.io.now() - passedAt >= 1500) confirm.disabled = false;
  } };
  const solver = createPaperSolver(io);
  const controller = createController({ ...io, solvePaper: solver.solve, cancelQuiz: solver.cancel, canSolvePaper: () => true, configure() {}, remember() {} });
  controller.start(); controller.tick(); await f.flush();
  assert.equal(checks, 0); assert.deepEqual(f.counts(), { submits: 1, confirms: 1, requests: 2 });
  assert.equal(f.logs.filter((line) => line.includes('平台提示验证未通过')).length, 2);
  const verifiedAt = f.logs.indexOf('平台已确认验证通过');
  assert.ok(verifiedAt >= 0 && verifiedAt < f.logs.indexOf('已点击最终提交，等待平台记录结果…'));
  for (let i = 0; i < 3; i++) { f.tick(); controller.tick(); }
  assert.equal(f.doc.getElementById('videoB').classList.contains('active'), true);
  assert.equal(f.state.paused, false);
});

for (const completion of ['目录完成标记', '测验通过弹窗', '带逗号的通过提示']) {
  test(`手动验证后确认外层交卷窗口，等待${completion}再进入下一部分`, async (t) => {
    const f = setup();
    t.after(() => f.dom.window.close());
    const dialog = f.doc.getElementById('commitConfirmDialog');
    dialog.innerHTML = '<div class="captcha"><input type="checkbox"></div><p>验证通过后请提交</p><p id="feedback" hidden>验证已通过，请提交试卷</p><input type="button" value="确认提交" disabled>';
    const challenge = dialog.querySelector('.captcha');
    const checkbox = challenge.querySelector('input');
    const feedback = dialog.querySelector('#feedback');
    const confirm = dialog.querySelector('input[type="button"]');
    const frame = f.doc.createElement('iframe');
    f.doc.getElementById('paper').append(frame);
    const paperRoot = f.doc.querySelector('.testPaperShow');
    frame.contentDocument.body.append(paperRoot);

    let opens = 0, verificationClicks = 0, confirms = 0, advance;
    paperRoot.querySelector('#submitPaper').onclick = () => { opens++; dialog.hidden = false; };
    checkbox.onclick = () => { verificationClicks++; };
    confirm.onclick = () => { confirms++; dialog.hidden = true; paperRoot.hidden = true; };
    const io = { ...f.io, wait: async (ms, signal) => {
      if (opens) await new Promise((resolve) => { advance = resolve; });
      await f.io.wait(ms, signal);
    } };
    const solver = createPaperSolver(io);
    const controller = createController({ ...io, solvePaper: solver.solve, cancelQuiz: solver.cancel, configure() {}, remember() {} });
    const tick = () => { f.tick(); controller.tick(); };
    const advanceMany = async (until, max = 25) => {
      for (let i = 0; i < max && !until(); i++) { advance(); await f.flush(); }
    };
    f.openTest();
    controller.start(); tick(); await f.flush();
    assert.equal(opens, 1);
    assert.equal(verificationClicks, 0);
    advance(); await f.flush();
    assert.ok(f.logs.some((message) => message.includes('请在课程页面完成人机验证')));

    checkbox.click(); // 用户完成验证这一操作由测试驱动。
    confirm.disabled = false;
    challenge.hidden = true;
    advance(); await f.flush();

    confirm.disabled = true;
    feedback.hidden = false;
    await advanceMany(() => f.logs.includes('平台已确认验证通过'));
    assert.ok(f.logs.includes('平台已确认验证通过'));
    advance(); await f.flush();
    assert.equal(confirms, 0);

    confirm.disabled = false;
    await advanceMany(() => confirms === 1);
    assert.equal(confirms, 1);
    tick();
    assert.deepEqual(f.clicks, ['testA']);

    if (completion === '目录完成标记') {
      f.doc.getElementById('testA').classList.add('complete');
    } else {
      f.doc.body.insertAdjacentHTML('beforeend', '<div class="layui-layer-dialog"><div class="layui-layer-content">测验通过！</div><button>确定</button></div>');
      const result = f.doc.querySelector('.layui-layer-dialog');
      if (completion === '带逗号的通过提示') result.querySelector('.layui-layer-content').textContent = '测验通过，可以继续后面的学习！';
      result.querySelector('button').onclick = () => { result.hidden = true; };
    }
    advance(); await f.flush();
    tick(); tick(); tick();
    if (completion === '带逗号的通过提示') assert.equal(f.doc.querySelector('.layui-layer-dialog').hidden, true);
    assert.deepEqual(f.clicks, ['testA', 'videoB']);
    assert.equal(f.state.paused, false);
    assert.deepEqual({ opens, verificationClicks, confirms, requests: f.counts().requests }, { opens: 1, verificationClicks: 1, confirms: 1, requests: 2 });
  });
}

for (const separateDialogs of [true, false]) {
  test(`验证后依次点击${separateDialogs ? '独立弹窗' : '同一弹窗'}中的确认和确认提交`, async (t) => {
    const f = setup({ completeOnSubmit: false });
    t.after(() => f.dom.window.close());
    f.openTest();
    const dialog = f.doc.getElementById('commitConfirmDialog');
    dialog.innerHTML = '<div class="captcha"><input type="checkbox"><button>确认</button></div>';
    const challenge = dialog.querySelector('.captcha');
    const clicks = [];
    challenge.querySelector('input').onclick = () => { clicks.push('用户验证'); };
    challenge.querySelector('button').onclick = () => { clicks.push('组件按钮'); };
    const notice = separateDialogs ? f.doc.createElement('div') : dialog;
    if (separateDialogs) {
      notice.className = 'layui-layer-dialog';
      notice.hidden = true;
      f.doc.body.append(notice);
    }
    notice.insertAdjacentHTML('beforeend', '<div class="layui-layer-content" hidden>人机验证成功！</div><button disabled hidden>确认</button>');
    const message = notice.querySelector('.layui-layer-content');
    const acknowledgment = Array.from(notice.querySelectorAll('button')).at(-1);
    const submission = separateDialogs ? f.doc.createElement('div') : dialog;
    if (separateDialogs) {
      submission.setAttribute('role', 'dialog');
      submission.hidden = true;
      f.doc.body.append(submission);
      submission.innerHTML = '<p>请确认提交测验</p>';
    }
    submission.insertAdjacentHTML('beforeend', '<button disabled>确认提交</button>');
    const confirm = Array.from(submission.querySelectorAll('button')).at(-1);
    let elapsed = 0, passedAt = null;
    acknowledgment.onclick = () => {
      assert.ok(passedAt !== null && elapsed >= passedAt + 1200, '验证通过后应等待再点击确认：' + elapsed);
      clicks.push('确认');
      if (separateDialogs) notice.hidden = true;
      submission.hidden = false;
    };
    confirm.onclick = () => {
      assert.ok(elapsed >= 2700);
      clicks.push('确认提交');
      submission.hidden = true;
      dialog.hidden = true;
      f.doc.querySelector('.testPaper-Top').textContent = '得分：100';
    };
    const io = { ...f.io, random: () => 0, wait: async (ms, signal) => {
      await f.io.wait(ms, signal);
      if (!f.counts().submits) return;
      elapsed += ms;
      if (elapsed === 600) challenge.querySelector('input').click();
      if (elapsed === 900) {
        assert.deepEqual(clicks, ['用户验证']);
        passedAt = elapsed;
        challenge.hidden = true;
        notice.hidden = false;
        message.hidden = false;
        acknowledgment.hidden = false;
      }
      if (elapsed === 1800) acknowledgment.disabled = false;
      if (elapsed === 2700) confirm.disabled = false;
    } };
    const solver = createPaperSolver(io);
    const controller = createController({ ...io, solvePaper: solver.solve, cancelQuiz: solver.cancel, remember() {}, configure() {} });
    controller.start(); controller.tick(); await f.flush();
    assert.deepEqual(clicks, ['用户验证', '确认', '确认提交']);
    f.tick(); controller.tick();
    assert.deepEqual(f.clicks, ['testA']);
    f.doc.getElementById('testA').classList.add('complete');
    for (let i = 0; i < 3; i++) { f.tick(); controller.tick(); }
    assert.deepEqual(f.clicks, ['testA', 'videoB']);
    assert.deepEqual(f.counts(), { submits: 1, confirms: 0, requests: 2 });
  });
}

test('同一确认窗口被下一测验复用时允许提交，同一测验不重复点击', (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  const first = f.openTest(); const dialog = f.doc.getElementById('commitConfirmDialog'); dialog.hidden = false;
  let clicks = 0; f.doc.getElementById('confirm').onclick = () => { clicks++; };
  assert.equal(f.adapter.confirmPaper(first), true); assert.equal(f.adapter.confirmPaper(first), false);
  f.dom.window.location.hash = '#/course/next-test';
  const second = f.adapter.paper();
  assert.equal(f.adapter.confirmPaper(second), true); assert.equal(f.adapter.confirmPaper(second), false);
  assert.equal(clicks, 2);
});

test('等待最终确认时关闭自动提交，保留已填答案供用户处理', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  const paper = f.openTest();
  const dialog = f.doc.getElementById('commitConfirmDialog');
  const solver = createPaperSolver({ ...f.io, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (!dialog.hidden) f.config.autoSubmit = false;
  } });
  const task = f.adapter.currentTask();
  assert.deepEqual(await solver.solve(paper, task.key), { submitted: false });
  assert.deepEqual(f.counts(), { submits: 1, confirms: 0, requests: 2 });
  assert.equal(dialog.hidden, false);
});

test('验证控件已关闭时确认窗口的说明文字不阻塞最终提交，登录提示仍拦截', (t) => {
  const f = setup(); t.after(() => f.dom.window.close()); const paper = f.openTest();
  const dialog = f.doc.getElementById('commitConfirmDialog'); dialog.hidden = false;
  dialog.insertAdjacentHTML('afterbegin', '<p>完成人机验证后提交</p><div class="captcha" hidden><input type="checkbox"></div>');
  assert.equal(f.adapter.blocker(true, true), null);
  assert.equal(f.adapter.confirmPaper(paper), true);
  dialog.hidden = false; dialog.insertAdjacentHTML('afterbegin', '<p>请先登录</p>');
  assert.match(f.adapter.blocker(true, true), /提示/);
});

test('完整流程：视频A结束 → 同节测验两题作答及确认提交 → 视频B', async () => {
  const f = setup();
  f.controller.start(); f.tick(); f.tick();
  assert.deepEqual(f.clicks, ['videoA']);
  f.state.ended = true; f.state.paused = true; f.doc.getElementById('videoA').classList.add('complete');
  f.tick(); f.tick();
  assert.deepEqual(f.clicks, ['videoA', 'testA']);
  f.tick(); await f.flush();
  assert.deepEqual(f.counts(), { submits: 1, confirms: 1, requests: 2 });
  f.tick(); f.tick(); f.tick();
  assert.deepEqual(f.clicks, ['videoA', 'testA', 'videoB']);
  assert.equal(f.state.paused, false);
  assert.ok(f.logs.some((text) => /第 2\/2 题/.test(text)));
  f.dom.window.close();
});

test('试卷已提交但目录未完成时等待确认，不跳到后续视频也不重复交卷', async () => {
  const f = setup({ completeOnSubmit: false });
  f.doc.getElementById('videoA').classList.add('complete');
  f.controller.start(); f.tick(); f.tick(); await f.flush();
  f.tick(); f.tick(30000);
  assert.deepEqual(f.clicks, ['testA']);
  assert.deepEqual(f.counts(), { submits: 1, confirms: 1, requests: 2 });
  f.tick(31000);
  assert.equal(f.controller.isRunning(), false);
  assert.match(f.logs.at(-1), /平台未确认/);
  f.dom.window.close();
});

test('手动提交模式填完全部题，保留答案并停止', async () => {
  const f = setup({ autoSubmit: false });
  const paper = f.openTest();
  const result = await f.solver.solve(paper, f.adapter.rows().find((row) => row.type === 'test').key);
  assert.deepEqual(result, { submitted: false });
  assert.deepEqual(f.counts(), { submits: 0, confirms: 0, requests: 2 });
  assert.equal(f.doc.querySelectorAll('.testPaperShow input:checked').length, 3);
  f.dom.window.close();
});

test('停止时取消尚未返回的测验答案，不填写不提交', async () => {
  let resolve;
  const f = setup({ transport: () => new Promise((done) => { resolve = done; }) });
  const paper = f.openTest();
  const promise = f.solver.solve(paper, f.adapter.rows().find((row) => row.type === 'test').key);
  f.solver.cancel(); resolve(answerResponse([2]));
  await assert.rejects(promise, /取消/);
  assert.equal(f.doc.querySelectorAll('input:checked').length, 0);
  assert.equal(f.counts().submits, 0);
  f.dom.window.close();
});

test('整条流程：自动勾选阿里云验证→等待后提交→点击结果确定→进入下一部分', async (t) => {
  const f = setup({ completeOnSubmit: false }); t.after(() => f.dom.window.close()); f.openTest();
  const doc = f.doc, dialog = doc.getElementById('commitConfirmDialog');
  dialog.innerHTML = '<p>请完成安全验证后提交</p><div id="aliyunCaptcha-checkbox-body"><button id="aliyunCaptcha-checkbox-icon">安全验证</button></div><button id="confirm" disabled>提交</button>';
  const root = doc.getElementById('aliyunCaptcha-checkbox-body'), target = doc.getElementById('aliyunCaptcha-checkbox-icon'), confirm = doc.getElementById('confirm');
  const timeline = []; let checkClickedAt = null, verifiedAt = null, confirmAt = null, resultClickAt = null, confirms = 0;
  doc.getElementById('submitPaper').onclick = () => { dialog.hidden = false; confirm.disabled = true; };
  target.onclick = () => { checkClickedAt = f.io.now(); timeline.push('勾选'); };
  confirm.onclick = () => {
    confirms++; confirmAt = f.io.now(); timeline.push('提交');
    dialog.hidden = true;
    const result = doc.createElement('div'); result.className = 'layui-layer-dialog';
    result.innerHTML = '<div class="layui-layer-content">提交成功，请点击确定</div><button>确定</button>';
    result.querySelector('button').onclick = () => {
      resultClickAt = f.io.now(); timeline.push('确定'); result.hidden = true;
      doc.querySelector('.testPaper-Top').textContent = '提交时间：2026-12-20 得分：100';
      doc.getElementById('testA').classList.add('complete');
    };
    doc.body.append(result);
  };
  const io = { ...f.io, autoVerify: () => true, random: () => 0, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (checkClickedAt !== null && verifiedAt === null && f.io.now() - checkClickedAt >= 400) {
      verifiedAt = f.io.now(); root.classList.add('verified'); confirm.disabled = false;
    }
  } };
  const solver = createPaperSolver(io);
  const controller = createController({ ...io, solvePaper: solver.solve, cancelQuiz: solver.cancel, remember() {}, configure() {} });
  controller.start(); controller.tick(); await f.flush();
  assert.deepEqual(timeline, ['勾选', '提交', '确定']);
  assert.equal(f.counts().requests, 2);
  assert.ok(checkClickedAt >= 1500, '勾选前应等待：' + checkClickedAt);
  assert.ok(verifiedAt !== null && confirmAt >= verifiedAt + 1200, '验证通过后应等待再提交：' + (confirmAt - verifiedAt));
  assert.ok(resultClickAt >= confirmAt + 800, '提交后应等待再点确定：' + (resultClickAt - confirmAt));
  assert.equal(confirms, 1);
  assert.ok(f.logs.some((line) => line.includes('正在自动勾选阿里云验证（第 1/5 次）')));
  assert.ok(f.logs.some((line) => line.includes('已点击最终提交')));
  assert.ok(f.logs.some((line) => line.includes('已点击提交结果「确定」')));
  for (let i = 0; i < 3; i++) { f.tick(); controller.tick(); }
  assert.equal(doc.getElementById('videoB').classList.contains('active'), true);
});

test('交卷后验证框尚未加载时不中断，加载完成后继续勾选、提交和确定', async (t) => {
  const f = setup({ completeOnSubmit: false }); t.after(() => f.dom.window.close()); f.openTest();
  const doc = f.doc;
  let submitClicks = 0, checkClicks = 0, resultClicks = 0, submittedAt = null, checkClickedAt = null, loadingShownAt = null, verified = false;
  const loading = doc.createElement('div'); loading.className = 'layui-layer-dialog'; loading.hidden = true;
  loading.innerHTML = '<div class="layui-layer-content">安全验证加载中，请稍候…</div>';
  doc.body.append(loading);
  const submitDialog = doc.createElement('div'); submitDialog.className = 'layui-layer-dialog'; submitDialog.hidden = true;
  submitDialog.innerHTML = '<div class="layui-layer-title">提交试卷</div><div class="layui-layer-content">只能提交一次，提交以后不能再修改！确定要提交吗？</div><div class="layui-layer-btn"><a class="layui-layer-btn0" id="onceSubmit">提交</a><a class="layui-layer-btn1">取消</a></div>';
  doc.body.append(submitDialog);
  doc.getElementById('submitPaper').onclick = () => { submitDialog.hidden = false; };
  doc.getElementById('onceSubmit').onclick = () => {
    submitClicks++;
    if (submittedAt === null) { submittedAt = f.io.now(); return; }
    submitDialog.hidden = true; loading.hidden = true;
    const result = doc.createElement('div'); result.className = 'layui-layer-dialog';
    result.innerHTML = '<div class="layui-layer-content">提交成功，请点击确定</div><button>确定</button>';
    result.querySelector('button').onclick = () => {
      resultClicks++; result.hidden = true;
      doc.querySelector('.testPaper-Top').textContent = '提交时间：2026-12-20 得分：100';
      doc.getElementById('testA').classList.add('complete');
    };
    doc.body.append(result);
  };
  const io = { ...f.io, autoVerify: () => true, random: () => 0, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    const now = f.io.now();
    if (submittedAt !== null && loadingShownAt === null && now - submittedAt >= 500) {
      loadingShownAt = now; loading.hidden = false;
    }
    if (loadingShownAt !== null && !doc.getElementById('aliyunCaptcha-checkbox-body') && now - submittedAt >= 2500) {
      loading.insertAdjacentHTML('beforeend', '<div id="aliyunCaptcha-checkbox-body"><button id="aliyunCaptcha-checkbox-icon">安全验证</button></div>');
      doc.getElementById('aliyunCaptcha-checkbox-icon').onclick = () => { checkClicks++; checkClickedAt = f.io.now(); };
    }
    if (checkClickedAt !== null && !verified && now - checkClickedAt >= 400) {
      verified = true; doc.getElementById('aliyunCaptcha-checkbox-body').classList.add('verified');
    }
  } };
  const solver = createPaperSolver(io);
  assert.deepEqual(await solver.solve(f.adapter.paper(), f.adapter.rows().find((row) => row.type === 'test').key), { submitted: true });
  assert.equal(submitClicks, 2, '验证前后各点击一次提交');
  assert.equal(checkClicks, 1);
  assert.equal(resultClicks, 1);
  assert.ok(checkClickedAt !== null && loadingShownAt !== null && checkClickedAt > loadingShownAt);
  assert.ok(f.logs.some((line) => line.includes('正在自动勾选阿里云验证')));
  assert.ok(f.logs.some((line) => line.includes('已点击提交结果「确定」')));
  assert.equal(f.logs.some((line) => line.includes('测验答题停止')), false);
});

test('自定义提交弹窗：验证控件消失后凭验证通过提示仍能点击提交和确定', async (t) => {
  const f = setup({ completeOnSubmit: false }); t.after(() => f.dom.window.close()); f.openTest();
  const doc = f.doc;
  const custom = doc.createElement('div'); custom.className = 'custom-confirm'; custom.hidden = true;
  custom.innerHTML = '<h3>提交试卷</h3><p>只能提交一次，提交以后不能再修改！确定要提交吗？</p><div id="tip"></div><div class="btn-row"><button id="customSubmit" disabled>提交</button><button id="customCancel">取消</button></div>';
  doc.body.append(custom);
  const tip = custom.querySelector('#tip'), submit = custom.querySelector('#customSubmit');
  let submits = 0, confirms = 0, checkClickedAt = null;
  doc.getElementById('submitPaper').onclick = () => { custom.hidden = false; };
  submit.onclick = () => {
    submits++; custom.hidden = true;
    const result = doc.createElement('div'); result.className = 'custom-result';
    result.innerHTML = '<div class="result-text">提交成功</div><button>确定</button>';
    result.querySelector('button').onclick = () => {
      confirms++; result.hidden = true;
      doc.querySelector('.testPaper-Top').textContent = '提交时间：2026-12-20 得分：100';
      doc.getElementById('testA').classList.add('complete');
    };
    doc.body.append(result);
  };
  const io = { ...f.io, autoVerify: () => true, random: () => 0, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    const now = f.io.now();
    if (checkClickedAt === null && !custom.hidden && !doc.getElementById('aliyunCaptcha-checkbox-body')) {
      // 第一次等待后验证框才加载，且放在自定义弹窗内。
      if (now >= 300) {
        custom.insertAdjacentHTML('afterbegin', '<div id="aliyunCaptcha-checkbox-body"><button id="aliyunCaptcha-checkbox-icon">安全验证</button></div>');
        doc.getElementById('aliyunCaptcha-checkbox-icon').onclick = () => {
          checkClickedAt = now; tip.textContent = '';
        };
      }
    }
    if (checkClickedAt !== null && doc.getElementById('aliyunCaptcha-checkbox-body')) {
      if (now - checkClickedAt >= 400) {
        // 验证通过后验证控件被平台移除，只剩弹窗内的“验证通过!”提示。
        doc.getElementById('aliyunCaptcha-checkbox-body').remove();
        tip.innerHTML = '<span>验证通过!</span>'; submit.disabled = false;
      }
    }
  } };
  const solver = createPaperSolver(io);
  assert.deepEqual(await solver.solve(f.adapter.paper(), f.adapter.rows().find((row) => row.type === 'test').key), { submitted: true });
  assert.equal(submits, 1); assert.equal(confirms, 1);
  assert.ok(f.logs.some((line) => line.includes('平台已确认验证通过')));
  assert.ok(f.logs.some((line) => line.includes('已点击最终提交')));
  assert.ok(f.logs.some((line) => line.includes('已点击提交结果「确定」')));
  assert.equal(f.logs.some((line) => line.includes('等待交卷确认超时')), false);
});

test('Layui 提交弹窗：验证前多次点击后，验证通过仍需等待并从新一轮重试提交', async (t) => {
  const f = setup({ completeOnSubmit: false }); t.after(() => f.dom.window.close()); f.openTest();
  const doc = f.doc, dialog = doc.getElementById('commitConfirmDialog');
  dialog.className = 'examplain-block uwidth layui-layer-wrap'; dialog.hidden = false;
  dialog.innerHTML = '<p>只能提交一次，提交以后不能再修改！确定要提交吗？</p><div id="tip"></div><button id="realSubmit">提交</button><button>取消</button>';
  const layer = doc.createElement('div'); layer.className = 'layui-layer layui-layer-page'; layer.id = 'layui-layer3';
  layer.innerHTML = '<div class="layui-layer-title">提交试卷</div><div class="layui-layer-content"></div>';
  layer.querySelector('.layui-layer-content').append(dialog);
  doc.body.append(layer);
  const submit = doc.getElementById('realSubmit'), tip = doc.getElementById('tip');
  const clickTimes = []; let confirms = 0, checkClickedAt = null, verifiedAt = null, resultClickedAt = null;
  submit.onclick = () => {
    clickTimes.push(f.io.now());
    if (clickTimes.length < 4) return;
    layer.hidden = true;
    const result = doc.createElement('div'); result.className = 'layui-layer-dialog';
    result.innerHTML = '<div class="layui-layer-content">提交成功</div><button>确定</button>';
    result.querySelector('button').onclick = () => {
      resultClickedAt = f.io.now(); confirms++; result.hidden = true;
      doc.querySelector('.testPaper-Top').textContent = '提交时间：2026-12-20 得分：100';
      doc.getElementById('testA').classList.add('complete');
    };
    doc.body.append(result);
  };
  const io = { ...f.io, autoVerify: () => true, random: () => 0, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    const now = f.io.now();
    if (now >= 3500 && !doc.getElementById('aliyunCaptcha-checkbox-body') && verifiedAt === null) {
      if (!doc.getElementById('aliyunCaptcha-checkbox-body')) {
        dialog.insertAdjacentHTML('afterbegin', '<div id="aliyunCaptcha-checkbox-body"><button id="aliyunCaptcha-checkbox-icon">安全验证</button></div>');
        doc.getElementById('aliyunCaptcha-checkbox-icon').onclick = () => { checkClickedAt = f.io.now(); };
      }
    }
    if (checkClickedAt !== null && verifiedAt === null && now - checkClickedAt >= 400) {
      verifiedAt = now; doc.getElementById('aliyunCaptcha-checkbox-body').remove();
      tip.innerHTML = '<span>验证通过!</span>';
    }
  } };
  const solver = createPaperSolver(io);
  assert.deepEqual(await solver.solve(f.adapter.paper(), f.adapter.rows().find((row) => row.type === 'test').key, { resumeSubmission: true }), { submitted: true });
  assert.equal(clickTimes.length, 4, '验证前点击3次，验证通过后应从新一轮再点击1次');
  assert.ok(clickTimes[2] < 3500 && clickTimes[3] >= verifiedAt + 1200, '验证通过后的提交必须等待：' + (clickTimes[3] - verifiedAt));
  assert.ok(resultClickedAt !== null && resultClickedAt >= clickTimes[3] + 800);
  assert.equal(confirms, 1);
  assert.ok(f.logs.some((line) => line.includes('平台验证已通过，稍候再点击提交…')));
  assert.equal(f.logs.some((line) => line.includes('等待交卷确认超时')), false);
});

test('自动验证5次失败后转人工，人工通过仍自动继续提交', async (t) => {
  const f = setup({ completeOnSubmit: false }); t.after(() => f.dom.window.close()); f.openTest();
  const doc = f.doc, dialog = doc.getElementById('commitConfirmDialog');
  dialog.innerHTML = '<div id="aliyunCaptcha-checkbox-body"><button id="aliyunCaptcha-checkbox-icon">安全验证</button><span id="msg"></span></div><button id="confirm">提交</button>';
  const root = doc.getElementById('aliyunCaptcha-checkbox-body'), target = doc.getElementById('aliyunCaptcha-checkbox-icon'), msg = doc.getElementById('msg'), confirm = doc.getElementById('confirm');
  let clicks = 0, confirms = 0, lastClick = null, verified = false;
  doc.getElementById('submitPaper').onclick = () => { dialog.hidden = false; };
  target.onclick = () => { clicks++; lastClick = f.io.now(); msg.textContent = ''; };
  confirm.onclick = () => {
    confirms++; dialog.hidden = true;
    doc.querySelector('.testPaper-Top').textContent = '提交时间：2026-12-20 得分：100';
    doc.getElementById('testA').classList.add('complete');
  };
  const io = { ...f.io, autoVerify: () => true, random: () => 0, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (lastClick === null || verified) return;
    const elapsed = f.io.now() - lastClick;
    if (elapsed >= 400 && elapsed < 12000) msg.textContent = '验证失败，请重新验证';
    if (elapsed >= 12000) { verified = true; msg.textContent = ''; root.classList.add('verified'); }
  } };
  const solver = createPaperSolver(io);
  assert.deepEqual(await solver.solve(f.adapter.paper(), f.adapter.rows().find((row) => row.type === 'test').key), { submitted: true });
  assert.equal(clicks, 5);
  assert.equal(confirms, 1);
  assert.ok(f.logs.some((line) => line.includes('自动验证未通过，请手动完成验证')));
  assert.ok(f.logs.some((line) => line.includes('已点击最终提交')));
});

test('提交按钮仍可用时最多重试点击3次，按钮禁用后不再点击', async (t) => {
  const f = setup({ completeOnSubmit: false }); t.after(() => f.dom.window.close()); f.openTest();
  const dialog = f.doc.getElementById('commitConfirmDialog'), confirm = f.doc.getElementById('confirm');
  let clicks = 0; confirm.onclick = () => { clicks++; if (clicks === 3) confirm.disabled = true; };
  const io = { ...f.io, random: () => 0, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (clicks >= 3) f.doc.getElementById('testA').classList.add('complete');
  } };
  const solver = createPaperSolver(io);
  const result = await solver.solve(f.adapter.paper(), f.adapter.rows().find((row) => row.type === 'test').key);
  assert.deepEqual(result, { submitted: true });
  assert.equal(clicks, 3);
  assert.equal(f.logs.filter((line) => line.includes('正在重试点击提交')).length, 2);
});

test('提交确认中出现无法自动处理的验证码时不自动确认，持续等待人工', async () => {
  const f = setup(); const paper = f.openTest();
  f.doc.getElementById('submitPaper').onclick = () => {
    f.doc.getElementById('commitConfirmDialog').hidden = false;
    f.doc.getElementById('commitConfirmDialog').insertAdjacentHTML('beforeend', '<div class="captcha"><span>请完成安全验证</span></div>');
  };
  const io = { ...f.io, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (f.io.now() > 3000) throw new Error('测试中止');
  } };
  const solver = createPaperSolver(io);
  await assert.rejects(solver.solve(paper, f.adapter.rows().find((row) => row.type === 'test').key), /测试中止/);
  assert.equal(f.counts().confirms, 0);
  assert.ok(f.logs.some((line) => line.includes('请在课程页面完成人机验证')));
  f.dom.window.close();
});

test('整份试卷预检发现主观题时不调用模型、不提交部分答案', () => {
  const f = setup(); f.openTest();
  f.doc.querySelector('.queContainer').insertAdjacentHTML('beforeend', '<textarea></textarea>');
  assert.match(f.adapter.paper().error, /主观题/);
  assert.deepEqual(f.counts(), { submits: 0, confirms: 0, requests: 0 });
  f.dom.window.close();
});

test('测验完成结果是同源 iframe 时也能解析', () => {
  const f = setup();
  const frame = f.doc.createElement('iframe'); f.doc.body.append(frame);
  frame.contentDocument.body.innerHTML = '<div class="testPaperShow"><div class="testPaper-Top">提交时间：今天 得分：100</div></div>';
  assert.equal(f.adapter.paper().submitted, true);
  f.dom.window.close();
});

test('旧版 Angular 测验标记能进入测试队列；展开的章节不被重复折叠', () => {
  const f = setup();
  f.doc.getElementById('testA').innerHTML = '<span ng-if="source.type == 80">测验</span>';
  assert.equal(f.adapter.rows().find((row) => row.title === '测验').type, 'test');
  assert.equal(f.adapter.rows()[0].expanded, true);
  f.controller.start(); f.tick();
  assert.deepEqual(f.clicks, ['videoA']);
  f.dom.window.close();
});

test('平台在结束前一瞬暂停且已确认完成时，会进入同节测试', () => {
  const f = setup();
  f.controller.start(); f.tick(); f.tick();
  f.state.currentTime = 99.9; f.state.paused = true;
  f.doc.getElementById('videoA').classList.add('complete');
  f.tick(); f.tick();
  assert.deepEqual(f.clicks, ['videoA', 'testA']);
  f.dom.window.close();
});

test('播放期间定期输出进度，视频结束即点击侧栏测验', () => {
  const f = setup();
  f.controller.start(); f.tick(); f.tick();
  f.state.currentTime = 15; f.tick(15000);
  assert.match(f.logs.at(-1), /已播放 15 秒/);
  f.state.ended = true; f.state.paused = true;
  f.tick(); f.tick(6000);
  assert.match(f.logs.at(-1), /打开测验/);
  assert.deepEqual(f.clicks, ['videoA', 'testA']);
  f.dom.window.close();
});

test('目录先展开当前节，再处理其视频，不跳到后面已经展开的视频', () => {
  const f = setup();
  const list = f.doc.getElementById('videoA').parentElement;
  list.hidden = true;
  list.previousElementSibling.onclick = () => { f.clicks.push('expand-section-1'); list.hidden = false; };
  f.controller.start(); f.tick();
  assert.deepEqual(f.clicks, ['expand-section-1']);
  f.tick();
  assert.deepEqual(f.clicks, ['expand-section-1', 'videoA']);
  f.dom.window.close();
});

test('自动答题关闭时停在测试前，不跳过测试去播放下一节', () => {
  const f = setup();
  f.doc.getElementById('videoA').classList.add('complete');
  f.config.enabled = false;
  f.controller.start(); f.tick();
  assert.equal(f.controller.isRunning(), false);
  assert.deepEqual(f.clicks, []);
  assert.match(f.logs.at(-1), /下一部分是测验/);
  f.dom.window.close();
});

test('题干中包含“测试通过”不能被误判为试卷已完成', () => {
  const f = setup(); f.openTest();
  f.doc.querySelector('.ti-q-c').textContent = '单元测试通过需要满足什么条件？';
  assert.equal(f.adapter.paper().passed, false);
  assert.equal(f.adapter.paper().submitted, false);
  f.dom.window.close();
});

test('已经显示提交结果的测试不会被重新作答或再次交卷', async () => {
  const f = setup();
  f.doc.getElementById('videoA').classList.add('complete');
  f.doc.querySelector('.testPaper-Top').textContent = '提交时间：今天 得分：90';
  f.controller.start(); f.tick(); f.tick(); await f.flush();
  assert.deepEqual(f.counts(), { submits: 0, confirms: 0, requests: 0 });
  assert.match(f.logs.at(-1), /等待平台确认/);
  f.dom.window.close();
});

test('控制器停止后旧的模型回答不会继续交卷', async () => {
  let resolve;
  const f = setup({ transport: () => new Promise((done) => { resolve = done; }) });
  f.doc.getElementById('videoA').classList.add('complete');
  f.controller.start(); f.tick(); f.tick(); await Promise.resolve();
  f.controller.stop(); resolve(answerResponse([2])); await f.flush();
  assert.equal(f.controller.isRunning(), false);
  assert.equal(f.doc.querySelectorAll('input:checked').length, 0);
  assert.deepEqual(f.counts(), { submits: 0, confirms: 0, requests: 1 });
  f.dom.window.close();
});
