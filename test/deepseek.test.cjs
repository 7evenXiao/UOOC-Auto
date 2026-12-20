const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { askDeepSeek, gmTransport, createQuizSolver, createController, createDOMAdapter } = require('../uooc-helper.user.js');
const config = { enabled: true, autoSubmit: true, model: 'deepseek-flash', key: 'test-key' };
const question = { text: '1+1=?', options: ['1', '2'], multiple: false, fingerprint: 'q1', root: {} };
const response = (answers = [2], extra = {}) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers, uncertain: false, ...extra }) } }] });

test('同图不同选择题独立重试，区分截断和空回复', async () => {
  for (const [text, reason, expected] of [['反馈电流','length',2],['反馈系数','stop',3]]) {
    const calls = [], logs = [];
    const q = {...question,text,options:['甲','乙','丙','丁'],imageInputs:['data:image/png;base64,YQ==']};
    const answers = await askDeepSeek(q,config,async ({body}) => {
      calls.push(body);
      if (calls.length === 2) return response([expected]);
      return {usage:{completion_tokens:16384},choices:[{finish_reason:reason,message:{content:reason === 'stop' ? '' : '{"answers":['}}]};
    },null,{report:s=>logs.push(s)});
    assert.deepEqual(answers,[expected]);
    assert.deepEqual(calls.map(b=>b.max_tokens),[16384,32768]);
    assert.equal(calls[1].reasoning_effort,'low');
    assert.deepEqual(calls[0].messages.at(-1),calls[1].messages.at(-1));
    assert.ok(logs[0].includes('finish_reason='+reason));
    assert.match(logs[0],/已用 16384/);
  }
});

test('选择题可手动关闭思考，截断后扩大限制重试并接受完整 JSON 代码块', async () => {
  const calls = [];
  const answers = await askDeepSeek(question, { ...config, reasoning:false }, async ({body}) => {
    calls.push(body);
    if (calls.length === 1) return {choices:[{finish_reason:'length',message:{content:'{"answers":[1],"uncertain":false}'}}]};
    return {choices:[{finish_reason:'stop',message:{content:'```json\n{"answers":[2],"uncertain":false}\n```'}}]};
  });
  assert.deepEqual(answers,[2]);
  assert.equal(calls[0].thinking.type,'disabled');
  assert.ok(calls[1].max_tokens > calls[0].max_tokens);
});

test('不确定时不重试，连续格式错误最多两次，题目切换时不发送重试', async () => {
  let count = 0;
  await assert.rejects(askDeepSeek(question, config, async () => { count++; return response([], {uncertain:true}); }), /无法确定/);
  assert.equal(count, 1);
  await assert.rejects(askDeepSeek(question, config, async () => { count++; return response([99]); }), /重试一次/);
  assert.equal(count, 3);
  await assert.rejects(askDeepSeek(question, config, async () => { count++; return response([99]); }, null, {
    guard() { throw new Error('题目已切换'); }
  }), /题目已切换/);
  assert.equal(count, 4);
});

test('DeepSeek 请求只包含题干和编号选项，使用 JSON 模式并校验结果', async () => {
  let request;
  const result = await askDeepSeek(question, config, async (value) => { request = value; return response(); });
  assert.deepEqual(result, [2]);
  assert.equal(request.body.model, 'deepseek-flash');
  assert.equal(request.body.response_format.type, 'json_object');
  assert.equal(request.body.thinking.type, 'enabled');
  assert.deepEqual(JSON.parse(request.body.messages[1].content).options, [{ number: 1, text: '1' }, { number: 2, text: '2' }]);
  assert.equal(JSON.stringify(request.body).includes('test-key'), false);
});

test('拒绝越界、重复、字符串编号、单选多答、不确定和空答案', async () => {
  for (const data of [response([3]), response([2, 2]), response(['2']), response([1, 2]), response([], { uncertain: true }), response([])]) {
    await assert.rejects(askDeepSeek(question, config, async () => data), /无效|无法确定/);
  }
  assert.deepEqual(await askDeepSeek({ ...question, multiple: true }, config, async () => response([1, 2])), [1, 2]);
});

test('缺失 Key 不发请求；截断及空白模型输出不会填写答案', async () => {
  let called = false;
  await assert.rejects(askDeepSeek(question, { ...config, key: '' }, async () => { called = true; }), /Key/);
  assert.equal(called, false);
  await assert.rejects(askDeepSeek(question, config, async () => ({ choices: [{ finish_reason: 'length' }] })), /完整/);
  await assert.rejects(askDeepSeek(question, config, async () => ({ choices: [{ finish_reason: 'stop', message: { content: ' ' } }] })), /格式/);
});

test('油猴请求固定官方域名，使用 Bearer，取消会中止请求', async () => {
  const abort = new AbortController();
  let options, aborted = false;
  const promise = gmTransport({ key: 'secret', body: {} }, abort.signal, (value) => { options = value; return { abort() { aborted = true; } }; });
  assert.equal(options.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(options.headers.Authorization, 'Bearer secret');
  assert.equal(options.anonymous, true);
  abort.abort();
  await assert.rejects(promise, /取消/);
  assert.equal(aborted, true);
});

test('接口错误只显示状态与提示，不回显响应内容或密钥', async () => {
  await assert.rejects(gmTransport({ key: 'secret', body: {} }, null, (options) => {
    options.onload({ status: 401, responseText: 'secret' }); return {};
  }), (error) => error.message.includes('401') && !error.message.includes('secret'));
  await assert.rejects(gmTransport({ key: 'secret', body: {} }, null, (options) => {
    options.ontimeout(); return {};
  }), /90 秒/);
});

function solverFixture(overrides = {}) {
  let now = 0;
  let fresh = question;
  const calls = [];
  const io = {
    config: () => config, context: () => 'course', video: () => ({ currentSrc: 'video' }), blocker: () => null,
    quiz: () => fresh, fillQuiz: () => calls.push('fill'), verifyQuiz: () => calls.push('verify'),
    submitQuiz: () => calls.push('submit'), quizOutcome: () => 'closed', closeQuiz: () => calls.push('close'),
    transport: async () => response(), report() {}, now: () => now,
    wait: async (ms, signal) => { if (signal.aborted) throw new Error('已取消'); now += ms; },
    ...overrides
  };
  return { solver: createQuizSolver(io), calls, change: (value) => { fresh = value; } };
}

test('无图选择题模型不确定时默认选A，答错后读取页面正确答案重填并正常关闭', async () => {
  let phase = 'incorrect';
  const filled = [], submits = [], logs = [];
  let retryCalls = 0;
  const active = { ...question, options: ['甲', '乙', '丙', '丁'] };
  const f = solverFixture({
    quiz: () => active,
    transport: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers: [], uncertain: true, reason: '条件不足' }) } }] }),
    report: (message) => logs.push(message),
    fillQuiz: (q, answers) => filled.push(answers),
    verifyQuiz: () => {},
    retryQuiz: () => { retryCalls++; return true; },
    quizCorrectAnswer: () => [4],
    quizOutcome: () => phase,
    submitQuiz: () => { submits.push(phase); if (submits.length === 2) phase = 'correct'; },
    closeQuiz: () => { phase = 'closed'; return true; }
  });
  assert.deepEqual(await f.solver.solve(active), { submitted: true });
  assert.deepEqual(filled, [[1], [4]]);
  assert.equal(submits.length, 2);
  assert.equal(retryCalls, 1);
  assert.ok(logs.some((line) => line.includes('默认选择 A')));
  assert.ok(logs.some((line) => line.includes('正确答案：D')));
});

test('无图填空题模型不确定时不默认选A，仍交由人工处理', async () => {
  const blank = { kind: 'blank', text: '填空', blankCount: 1, fingerprint: 'b1', root: {} };
  const f = solverFixture({ quiz: () => blank,
    transport: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers: [], uncertain: true, reason: '条件不足' }) } }] }) });
  await assert.rejects(f.solver.solve(blank), /模型无法确定/);
  assert.deepEqual(f.calls, []);
});

test('每次答题只提交一次；明确再次调用时允许重新回答', async () => {
  const f = solverFixture();
  assert.deepEqual(await f.solver.solve(question), { submitted: true });
  assert.deepEqual(f.calls, ['fill', 'verify', 'submit']);
  assert.deepEqual(await f.solver.solve(question), { submitted: true });
  assert.equal(f.calls.filter((item) => item === 'submit').length, 2);
});

test('关闭自动提交只填写，不提交', async () => {
  const f = solverFixture({ config: () => ({ ...config, autoSubmit: false }) });
  assert.deepEqual(await f.solver.solve(question), { submitted: false });
  assert.deepEqual(f.calls, ['fill']);
});

test('等待模型时题目变化，旧答案不会被填写', async () => {
  let resolve;
  const f = solverFixture({ transport: () => new Promise((done) => { resolve = done; }) });
  const promise = f.solver.solve(question);
  f.change({ ...question, fingerprint: 'q2' });
  resolve(response());
  await assert.rejects(promise, /题目已变化/);
  assert.deepEqual(f.calls, []);
});

test('取消操作后，即使模型稍后返回也不会填写或提交', async () => {
  let resolve;
  const f = solverFixture({ transport: () => new Promise((done) => { resolve = done; }) });
  const promise = f.solver.solve(question);
  f.solver.cancel(); resolve(response());
  await assert.rejects(promise, /取消/);
  assert.deepEqual(f.calls, []);
});

test('提交失败不会重复提交，15 秒后停止', async () => {
  const f = solverFixture({ quizOutcome: () => 'waiting' });
  await assert.rejects(f.solver.solve(question), /未关闭/);
  assert.equal(f.calls.filter((item) => item === 'submit').length, 1);
});

test('选择状态无法确认时不会提交', async () => {
  const f = solverFixture({ verifyQuiz() { throw new Error('无法确认勾选'); } });
  await assert.rejects(f.solver.solve(question), /无法确认/);
  assert.deepEqual(f.calls, ['fill']);
});

test('未保存 Key 的题目，在保存 Key 后仍能首次调用', async () => {
  let key = '';
  const f = solverFixture({ config: () => ({ ...config, key }) });
  await assert.rejects(f.solver.solve(question), /Key/);
  key = 'saved-key';
  assert.deepEqual(await f.solver.solve(question), { submitted: true });
});

test('模型返回前出现验证提示，不填写也不提交', async () => {
  let blocked = false;
  const f = solverFixture({ blocker: () => blocked ? '安全验证' : null, transport: async () => { blocked = true; return response(); } });
  await assert.rejects(f.solver.solve(question), /页面提示/);
  assert.deepEqual(f.calls, []);
});

function quizDOM(multiple = false) {
  const dom = new JSDOM(`<div id="quizLayer" class="mpopup"><div class="smallTest-view">
    <div class="ti-q-c">${multiple ? '多选：' : ''}1+1=?</div><div class="ti-alist">
    <label><input type="${multiple ? 'checkbox' : 'radio'}" name="q">1</label>
    <label><input type="${multiple ? 'checkbox' : 'radio'}" name="q">2</label></div></div>
    <button id="submit">提交</button></div>`, { url: 'https://www.uooc.net.cn/home/learn/index' });
  return { dom, adapter: createDOMAdapter(dom.window) };
}

test('真实 DOM 适配：识别、勾选、验证并点击弹题内提交按钮', () => {
  const { dom, adapter } = quizDOM();
  let clicked = 0;
  dom.window.document.getElementById('submit').onclick = () => { clicked++; dom.window.document.getElementById('quizLayer').hidden = true; };
  const q = adapter.quiz();
  assert.equal(adapter.blocker(true), null);
  adapter.fillQuiz(q, [2]); adapter.verifyQuiz(q, [2]); adapter.submitQuiz(q);
  assert.equal(clicked, 1);
  assert.equal(adapter.quizOutcome(q), 'closed');
  dom.window.close();
});

test('多选会清除原有勾选；题目重绘后拒绝旧答案', () => {
  const { dom, adapter } = quizDOM(true);
  dom.window.document.querySelector('input').checked = true;
  const q = adapter.quiz();
  adapter.fillQuiz(q, [2]); adapter.verifyQuiz(q, [2]);
  assert.equal(dom.window.document.querySelector('input').checked, false);
  dom.window.document.querySelector('.ti-q-c').textContent = '新问题';
  assert.throws(() => adapter.submitQuiz(q), /变化/);
  dom.window.close();
});

test('图片题与验证码暂停；不会点击页面外部的提交按钮', () => {
  const { dom, adapter } = quizDOM();
  const img = dom.window.document.createElement('img');
  dom.window.document.querySelector('.ti-q-c').append(img);
  assert.match(adapter.quiz().error, /图片/); img.remove();
  dom.window.document.body.insertAdjacentHTML('beforeend', '<div role="dialog">验证码</div>');
  assert.match(adapter.blocker(true), /提示/);
  dom.window.document.querySelector('[role="dialog"]').remove();
  dom.window.document.getElementById('submit').remove();
  dom.window.document.body.insertAdjacentHTML('beforeend', '<button>提交</button>');
  assert.throws(() => adapter.submitQuiz(adapter.quiz()), /未找到/);
  dom.window.close();
});

test('弹题同一容器中的验证码也会暂停；答对后可点击继续按钮', () => {
  const { dom, adapter } = quizDOM();
  const root = dom.window.document.getElementById('quizLayer');
  root.insertAdjacentHTML('beforeend', '<p id="feedback">安全验证码</p>');
  assert.match(adapter.blocker(true), /提示/);
  dom.window.document.getElementById('feedback').textContent = '回答正确';
  const q = adapter.quiz();
  assert.equal(adapter.quizOutcome(q), 'correct');
  const button = dom.window.document.getElementById('submit');
  button.textContent = '继续播放'; button.onclick = () => { root.hidden = true; };
  adapter.closeQuiz(q);
  assert.equal(adapter.quizOutcome(q), 'closed');
  assert.equal(root.isConnected, true);
  dom.window.close();
});

test('播放控制器在回答完成后恢复播放，等待期间不会重复请求', async () => {
  let now = 0, q = null, count = 0, done;
  const video = { paused: true, ended: false, currentSrc: 'v', readyState: 4, currentTime: 0, play() { this.paused = false; }, pause() { this.paused = true; } };
  const controller = createController({
    context: () => 'c', now: () => now, rows: () => [{ key: 'v', type: 'video', complete: false, title: 'video' }],
    blocker: (ignore) => q && !ignore ? '题目' : null, quiz: () => q, video: () => video,
    selected: () => true, click() {}, report() {}, remember() {}, configure() {}, cancelQuiz() {},
    solveQuiz: () => { count++; return new Promise((resolve) => { done = resolve; }); }
  });
  controller.start(); controller.tick(); now = 3000; controller.tick();
  assert.equal(video.paused, false);
  q = question; controller.tick(); await Promise.resolve();
  controller.tick(); controller.tick(); assert.equal(count, 1);
  assert.equal(video.paused, true);
  q = null; done({ submitted: true });
  await new Promise((resolve) => setImmediate(resolve));
  controller.tick();
  assert.equal(video.paused, false);
  assert.equal(controller.isRunning(), true);
});

test('面板保存 Key 到油猴存储，网页 localStorage 不含 Key', () => {
  const fs = require('node:fs');
  const dom = new JSDOM('<body></body>', { url: 'https://www.uooc.net.cn/home/learn/index', runScripts: 'outside-only' });
  const vault = new Map();
  dom.window.GM_getValue = (key, fallback) => vault.has(key) ? vault.get(key) : fallback;
  dom.window.GM_setValue = (key, value) => vault.set(key, value);
  dom.window.GM_deleteValue = (key) => vault.delete(key);
  dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const panel = dom.window.document.getElementById('uooc-local-helper').shadowRoot;
  panel.getElementById('ai-key').value = 'secret-test-key'; panel.getElementById('ai-save').click();
  assert.equal(vault.get('uooc-local-deepseek-key'), 'secret-test-key');
  assert.equal(panel.getElementById('ai-key').value, '');
  assert.equal(JSON.stringify(dom.window.localStorage).includes('secret-test-key'), false);
  assert.equal(panel.textContent.includes('secret-test-key'), false);
  panel.getElementById('ai-clear').click();
  assert.equal(vault.has('uooc-local-deepseek-key'), false);
  dom.window.close();
});
