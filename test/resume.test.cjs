const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createController, createDOMAdapter, waitForVerification, createPaperSolver } = require('../uooc-helper.user.js');

function controllerFixture() {
  let now = 0, selected = 'second';
  const rows = ['first', 'second', 'third'].map((key) => ({ key, title: key, type: 'video', complete: false }));
  const video = { currentTime: 42, currentSrc: 'second.mp4', paused: true, ended: false, readyState: 4,
    play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; } };
  const clicks = [], logs = [];
  const controller = createController({ rows: () => rows, currentTask: () => rows.find((row) => row.key === selected), selected: (key) => selected === key,
    video: () => video, click: (key) => { clicks.push(key); selected = key; video.currentTime = 0; video.ended = false; },
    now: () => now, report: (text) => logs.push(text), context: () => 'course', blocker: () => null, configure() {}, remember() {}
  });
  return { controller, video, rows, clicks, logs, tick(ms = 3000) { now += ms; controller.tick(); } };
}

test('开始从第二节已有42秒处继续，不重新点开第一节或重置播放', () => {
  const f = controllerFixture(); f.controller.start(); f.tick();
  assert.deepEqual(f.clicks, []); assert.equal(f.video.currentTime, 42); assert.equal(f.video.paused, false);
  f.controller.start(); assert.equal(f.video.currentTime, 42);
  f.video.ended = true; f.video.paused = true; f.rows[1].complete = true;
  f.tick(); f.tick(); assert.deepEqual(f.clicks, ['third']);
});

test('停止后再次开始保留当前视频，已完成当前任务也只向后走', () => {
  const f = controllerFixture(); f.controller.start(); f.tick(); f.controller.stop();
  f.controller.start(); f.tick(); assert.deepEqual(f.clicks, []);
  f.video.ended = true; f.video.paused = true; f.rows[1].complete = true;
  f.tick(); f.tick(); assert.deepEqual(f.clicks, ['third']);
});

function verificationFixture(html, options) {
  const dom = new JSDOM(html, { url: 'https://www.uooc.net.cn/home/learn/index' });
  const adapter = createDOMAdapter(dom.window, options); let now = 0;
  return { dom, adapter, io: { ...adapter, now: () => now, report() {}, wait: async (ms, signal) => { if (signal?.aborted) throw new Error('取消'); now += ms; } } };
}

test('阿里云复选框由用户处理，等待真实verified标记', async () => {
  const f = verificationFixture('<div id="aliyunCaptcha-checkbox-body"><span id="aliyunCaptcha-checkbox-icon">验证</span></div>');
  let clicks = 0;
  f.dom.window.document.getElementById('aliyunCaptcha-checkbox-icon').onclick = () => { clicks++; };
  await waitForVerification({ ...f.io, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (f.io.now() >= 1500) f.dom.window.document.getElementById('aliyunCaptcha-checkbox-body').classList.add('verified');
  } });
  assert.equal(clicks, 0); assert.equal(f.adapter.verification().status, 'passed'); assert.equal(f.adapter.blocker(true, true), null);
  f.dom.window.close();
});

test('复选框被勾选不代表通过，未通过前持续等待', async () => {
  const f = verificationFixture('<div class="captcha"><input type="checkbox"><span>安全验证</span></div>');
  const checkbox = f.dom.window.document.querySelector('input'); checkbox.checked = true;
  let clicks = 0; checkbox.onclick = () => { clicks++; };
  const abort = new AbortController();
  await assert.rejects(waitForVerification({ ...f.io, wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (f.io.now() > 5000) abort.abort();
  } }, abort.signal), /取消/);
  assert.equal(clicks, 0);
  assert.equal(f.adapter.verification().status, 'pending'); f.dom.window.close();
});

test('平台明确提示验证失败时立刻提示手动接手，等待真实通过再继续', async (t) => {
  const f = verificationFixture('<div id="aliyunCaptcha-checkbox-body"><button id="aliyunCaptcha-checkbox-icon">验证</button><span hidden>验证失败</span></div>');
  t.after(() => f.dom.window.close());
  const root = f.dom.window.document.getElementById('aliyunCaptcha-checkbox-body');
  const button = root.querySelector('button');
  const logs = [];
  let clicks = 0;
  button.onclick = () => { clicks++; };
  await waitForVerification({ ...f.io, report: (message) => logs.push(message), wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (f.io.now() === 900) button.textContent = '验证失败，请重新验证';
    if (f.io.now() === 1500) button.textContent = '重新点击复选框';
    if (f.io.now() === 2400) button.textContent = '验证成功';
  } });
  assert.equal(clicks, 0);
  assert.equal(logs.filter((line) => line.includes('平台提示验证未通过')).length, 1);
  assert.match(logs.at(-1), /验证通过/);
});

test('滑块、图片类未知验证要求手动，不自动点击；取消后不再操作', async () => {
  const f = verificationFixture('<div class="captcha"><span>拖动滑块</span></div>', { autoVerify: () => true });
  const logs = []; let clicks = 0;
  f.dom.window.document.querySelector('.captcha').onclick = () => { clicks++; };
  const abort = new AbortController();
  await assert.rejects(waitForVerification({ ...f.io, report: (message) => logs.push(message), wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (f.io.now() > 2000) abort.abort();
  } }, abort.signal), /取消/);
  assert.equal(clicks, 0); assert.ok(logs.some((line) => line.includes('请在课程页面完成')));
  f.dom.window.close();
  const g = verificationFixture('<div id="aliyunCaptcha-checkbox-body"><span>验证</span></div>', { autoVerify: () => true });
  let cancelled = 0; g.dom.window.document.querySelector('div').onclick = () => { cancelled++; };
  const stopped = new AbortController(); stopped.abort();
  await assert.rejects(waitForVerification(g.io, stopped.signal), /取消/); assert.equal(cancelled, 0); g.dom.window.close();
});

test('自动勾选先等待且偏心点击，验证通过后返回', async (t) => {
  const f = verificationFixture('<div id="aliyunCaptcha-checkbox-body"><button id="aliyunCaptcha-checkbox-icon">安全验证</button></div>', { autoVerify: () => true });
  t.after(() => f.dom.window.close());
  const doc = f.dom.window.document, root = doc.getElementById('aliyunCaptcha-checkbox-body'), target = doc.getElementById('aliyunCaptcha-checkbox-icon');
  target.getBoundingClientRect = () => ({ left: 100, top: 200, width: 100, height: 40, right: 200, bottom: 240 });
  const events = []; let clickedAt = null;
  target.addEventListener('pointerdown', (event) => events.push(['pointerdown', event.clientX, event.clientY]));
  target.addEventListener('mousedown', (event) => events.push(['mousedown', event.clientX, event.clientY]));
  target.addEventListener('click', (event) => { clickedAt = f.io.now(); events.push(['click', event.clientX, event.clientY]); });
  const logs = [];
  const io = { ...f.io, autoVerify: () => true, random: () => 0, report: (message) => logs.push(message), wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (clickedAt !== null && f.io.now() - clickedAt >= 600) root.classList.add('verified');
  } };
  assert.equal(await waitForVerification(io), 'passed');
  assert.ok(clickedAt >= 1500 && clickedAt <= 1800, '点击前等待约1.5秒：' + clickedAt);
  const click = events.find((event) => event[0] === 'click');
  assert.ok(click[1] >= 100 && click[1] <= 200 && click[2] >= 200 && click[2] <= 240);
  assert.notEqual(click[1], 150, '不应点击正中心');
  assert.ok(events.findIndex((event) => event[0] === 'pointerdown') < events.findIndex((event) => event[0] === 'click'));
  assert.ok(logs.some((line) => line.includes('正在自动勾选阿里云验证（第 1/5 次）')));
  assert.equal(logs.at(-1), '平台已确认验证通过');
});

test('自动验证失败最多尝试5次后转人工，人工通过后继续', async (t) => {
  const f = verificationFixture('<div id="aliyunCaptcha-checkbox-body"><button id="aliyunCaptcha-checkbox-icon">安全验证</button><span id="msg"></span></div>', { autoVerify: () => true });
  t.after(() => f.dom.window.close());
  const doc = f.dom.window.document, root = doc.getElementById('aliyunCaptcha-checkbox-body'), target = doc.getElementById('aliyunCaptcha-checkbox-icon'), msg = doc.getElementById('msg');
  const clicks = []; const logs = []; let markedAt = null;
  target.onclick = () => { clicks.push(f.io.now()); msg.textContent = ''; };
  const io = { ...f.io, autoVerify: () => true, random: () => 0, report: (message) => logs.push(message), wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    const last = clicks.at(-1);
    if (last == null) return;
    const elapsed = f.io.now() - last;
    if (elapsed >= 400 && elapsed < 12000) { msg.textContent = '验证失败，请重新验证'; return; }
    if (markedAt == null && elapsed >= 12000) { markedAt = f.io.now(); msg.textContent = ''; root.classList.add('verified'); }
  } };
  assert.equal(await waitForVerification(io), 'passed');
  assert.equal(clicks.length, 5);
  for (let i = 1; i < clicks.length; i++) assert.ok(clicks[i] - clicks[i - 1] >= 2000, '失败重试之间应有等待');
  assert.equal(logs.filter((line) => line.includes('自动验证未通过，请手动完成验证')).length, 1);
  assert.ok(logs.some((line) => line.includes('已尝试 1/5 次')) && logs.some((line) => line.includes('已尝试 4/5 次')));
  assert.ok(clicks.at(-1) <= markedAt && logs.at(-1) === '平台已确认验证通过');
});

test('验证失败后重新出现的验证框图标不可用时回退点击外层并继续重试', async (t) => {
  const f = verificationFixture('<div id="aliyunCaptcha-checkbox-body" class="old"><button id="aliyunCaptcha-checkbox-icon">安全验证</button></div>', { autoVerify: () => true });
  t.after(() => f.dom.window.close());
  const doc = f.dom.window.document, oldRoot = doc.getElementById('aliyunCaptcha-checkbox-body'), oldIcon = doc.getElementById('aliyunCaptcha-checkbox-icon');
  const logs = []; let firstClickAt = null, retryAt = null, oldClicks = 0, newClicks = 0, newRoot = null;
  oldIcon.onclick = () => { oldClicks++; firstClickAt = f.io.now(); };
  const io = { ...f.io, autoVerify: () => true, random: () => 0, report: (message) => logs.push(message), wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    const now = f.io.now();
    if (firstClickAt !== null && newRoot === null && now - firstClickAt >= 1200) {
      oldRoot.style.display = 'none';
      oldRoot.removeAttribute('id');
      const holder = doc.createElement('div');
      holder.innerHTML = '<div id="aliyunCaptcha-checkbox-body" class="new"><button id="aliyunCaptcha-checkbox-icon" disabled>安全验证</button></div>';
      newRoot = holder.firstElementChild; doc.body.append(newRoot);
      newRoot.onclick = () => { newClicks++; retryAt = f.io.now(); };
    }
    if (retryAt !== null && !newRoot.classList.contains('verified') && now - retryAt >= 400) newRoot.classList.add('verified');
  } };
  assert.equal(await waitForVerification(io), 'passed');
  assert.equal(oldClicks, 1);
  assert.equal(newClicks, 1, '图标禁用时应回退点击外层容器');
  assert.ok(retryAt !== null && retryAt - firstClickAt >= 2000);
  assert.ok(logs.some((line) => line.includes('验证组件已刷新')));
  assert.ok(logs.some((line) => line.includes('正在自动勾选阿里云验证（第 2/5 次）')));
  assert.equal(logs.some((line) => line.includes('验证控件暂不可用') || line.includes('请手动完成验证')), false);
});

test('等待自动验证期间检测到手动操作就停止自动点击，手动通过后返回', async (t) => {
  const f = verificationFixture('<div id="aliyunCaptcha-checkbox-body"><button id="aliyunCaptcha-checkbox-icon">安全验证</button></div>', { autoVerify: () => true });
  t.after(() => f.dom.window.close());
  const doc = f.dom.window.document, root = doc.getElementById('aliyunCaptcha-checkbox-body'), target = doc.getElementById('aliyunCaptcha-checkbox-icon');
  let clicks = 0, handover = null; target.onclick = () => { clicks++; };
  const logs = [];
  const io = { ...f.io, autoVerify: () => true, random: () => 0, report: (message) => logs.push(message),
    watchVerificationTrustedInput: (activeRoot, callback) => { handover = callback; return () => { handover = null; }; },
    wait: async (ms, signal) => {
      await f.io.wait(ms, signal);
      if (handover && f.io.now() >= 500) handover({ isTrusted: true });
      if (f.io.now() >= 3000) root.classList.add('verified');
    } };
  assert.equal(await waitForVerification(io), 'passed');
  assert.equal(clicks, 0);
  assert.equal(logs.filter((line) => line.includes('已停止自动验证')).length, 1);
  assert.equal(handover, null, '等待结束后应移除监听');
});

test('交卷→机器人复选框验证→最终提交→完成，不重复请求模型', async () => {
  const f = verificationFixture(`<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测试</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">测试</div><div class="queContainer"><div class="ti-q-c">1+1=?</div><label class="ti-a"><input type="radio" name="q">1</label><label class="ti-a"><input type="radio" name="q">2</label></div><button id="submit">提交试卷</button></div>
    <div id="commitConfirmDialog" class="mpopup" hidden><div id="aliyunCaptcha-checkbox-body"><span id="aliyunCaptcha-checkbox-icon">安全验证</span></div><button id="confirm">提交</button></div>`);
  const doc = f.dom.window.document; let requests = 0, clicks = 0, confirms = 0;
  doc.getElementById('submit').onclick = () => { doc.getElementById('commitConfirmDialog').hidden = false; };
  doc.getElementById('aliyunCaptcha-checkbox-icon').onclick = () => { clicks++; };
  doc.getElementById('confirm').onclick = () => { confirms++; doc.getElementById('commitConfirmDialog').hidden = true; doc.querySelector('.testPaper-Top').textContent = '得分：100'; };
  const solver = createPaperSolver({ ...f.io, config: () => ({ enabled: true, autoSubmit: true, key: 'mock', model: 'deepseek-flash' }),
    wait: async (ms, signal) => {
      await f.io.wait(ms, signal);
      if (f.io.now() >= 1500) doc.getElementById('aliyunCaptcha-checkbox-body').classList.add('verified');
    },
    transport: async () => { requests++; return { choices: [{ finish_reason: 'stop', message: { content: '{"answers":[2],"uncertain":false}' } }] }; }
  });
  assert.deepEqual(await solver.solve(f.adapter.paper(), f.adapter.rows()[0].key), { submitted: true });
  assert.deepEqual({ requests, clicks, confirms }, { requests: 1, clicks: 0, confirms: 1 });
  f.dom.window.close();
});

test('恢复已有交卷确认不重新作答、不再次点击提交试卷', async () => {
  const f = verificationFixture(`<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">测验</div><div class="queContainer"><div class="ti-q-c">1+1=?</div><label class="ti-a"><input type="radio" name="q">1</label><label class="ti-a"><input type="radio" name="q" checked>2</label></div><button id="submit">提交试卷</button></div>
    <div id="commitConfirmDialog" class="mpopup"><div id="aliyunCaptcha-checkbox-body" class="verified">验证通过</div><button id="confirm">提交</button></div>`);
  const doc = f.dom.window.document; let requests = 0, submissions = 0, confirms = 0;
  doc.getElementById('submit').onclick = () => { submissions++; };
  doc.getElementById('confirm').onclick = () => { confirms++; doc.getElementById('commitConfirmDialog').hidden = true; doc.querySelector('.testPaper-Top').textContent = '得分：100'; };
  const solver = createPaperSolver({ ...f.io, config: () => ({ enabled: true, autoSubmit: true, key: 'mock', model: 'deepseek-flash' }), transport: async () => { requests++; throw new Error('不应调用'); } });
  assert.equal(f.adapter.paperConfirmation(), true);
  assert.deepEqual(await solver.solve(f.adapter.paper(), f.adapter.rows()[0].key, { resumeSubmission: true }), { submitted: true });
  assert.deepEqual({ requests, submissions, confirms }, { requests: 0, submissions: 0, confirms: 1 });
  f.dom.window.close();
});

test('提示手动验证，超过交卷等待期限后通过仍能自动恢复', async (t) => {
  const f = verificationFixture('<div id="aliyunCaptcha-checkbox-body"><span id="aliyunCaptcha-checkbox-icon">安全验证</span></div>');
  t.after(() => f.dom.window.close());
  const root = f.dom.window.document.getElementById('aliyunCaptcha-checkbox-body');
  const logs = []; let clicks = 0;
  root.onclick = () => { clicks++; };
  await waitForVerification({ ...f.io, report: (message) => logs.push(message), wait: async (ms, signal) => {
    await f.io.wait(ms, signal);
    if (f.io.now() >= 45000) root.classList.add('verified');
  } });
  assert.equal(clicks, 0);
  assert.equal(logs.filter((message) => message.includes('请在课程页面完成')).length, 1);
  assert.match(logs.at(-1), /验证通过/);
});

test('手动接手等待期间点击停止会取消，不再点击验证框', async (t) => {
  const f = verificationFixture('<div id="aliyunCaptcha-checkbox-body">验证</div>');
  t.after(() => f.dom.window.close());
  let clicks = 0; const abort = new AbortController();
  f.dom.window.document.querySelector('div').onclick = () => { clicks++; };
  await assert.rejects(waitForVerification({ ...f.io, wait: async (ms, signal) => {
    await f.io.wait(ms, signal); if (f.io.now() > 5000) abort.abort();
  } }, abort.signal), /取消/);
  assert.equal(clicks, 0);
});

for (const submitted of [true, false]) {
  test(`验证框消失时${submitted ? '有' : '没有'}平台提交结果，不能只靠消失判断通过`, async (t) => {
    const f = verificationFixture('<div id="aliyunCaptcha-checkbox-body">验证</div>');
    t.after(() => f.dom.window.close());
    const root = f.dom.window.document.querySelector('div');
    const pending = waitForVerification({ ...f.io, verificationResolved: () => submitted, wait: async (ms, signal) => { await f.io.wait(ms, signal); root.remove(); } });
    if (submitted) await pending;
    else await assert.rejects(pending, /未收到平台验证结果/);
  });
}

test('交卷后手动验证通过自动最终提交，不重复模型请求或交卷', async (t) => {
  const f = verificationFixture(`<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">练习</div><div class="queContainer"><div class="ti-q-c">1+1=?</div><label class="ti-a"><input type="radio" name="q">1</label><label class="ti-a"><input type="radio" name="q">2</label></div><button id="submit">提交试卷</button></div>
    <div id="commitConfirmDialog" hidden><div id="aliyunCaptcha-checkbox-body">安全验证</div><button id="confirm">提交</button></div>`);
  t.after(() => f.dom.window.close());
  const doc = f.dom.window.document; const counts = { requests: 0, submits: 0, confirms: 0, clicks: 0 };
  doc.getElementById('submit').onclick = () => { counts.submits++; doc.getElementById('commitConfirmDialog').hidden = false; };
  doc.getElementById('aliyunCaptcha-checkbox-body').onclick = () => { counts.clicks++; };
  doc.getElementById('confirm').onclick = () => { counts.confirms++; doc.getElementById('commitConfirmDialog').hidden = true; doc.querySelector('.testPaper-Top').textContent = '得分：100'; };
  const solver = createPaperSolver({ ...f.io, config: () => ({ enabled: true, autoSubmit: true, key: 'mock', model: 'deepseek-flash' }),
    wait: async (ms, signal) => { await f.io.wait(ms, signal); if (f.io.now() >= 45000) doc.getElementById('aliyunCaptcha-checkbox-body').classList.add('verified'); },
    transport: async () => { counts.requests++; return { choices: [{ finish_reason: 'stop', message: { content: '{"answers":[2],"uncertain":false}' } }] }; }
  });
  assert.deepEqual(await solver.solve(f.adapter.paper(), f.adapter.rows()[0].key), { submitted: true });
  assert.deepEqual(counts, { requests: 1, submits: 1, confirms: 1, clicks: 0 });
});
