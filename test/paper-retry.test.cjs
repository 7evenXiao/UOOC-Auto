const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createDOMAdapter, createPaperSolver, createWrongHistory } = require('../uooc-helper.user.js');

const answerResponse = (answers) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers, uncertain: false }) } }] });
const questionHTML = (n) => `<div class="queContainer" data-q="${n}"><div class="queItems-type">单选题</div><div class="ti-q-c">题目 ${n}</div>
  <div class="ti-alist"><label class="ti-a"><input name="q${n}" type="radio">甲</label><label class="ti-a"><input name="q${n}" type="radio">乙</label><label class="ti-a"><input name="q${n}" type="radio">丙</label><label class="ti-a"><input name="q${n}" type="radio">丁</label></div>
  <div class="scores"></div></div>`;

function setup({ autoRetry = true, failDialog = false, alwaysFail = false, lazyScores = false, failText = '提交时间：2026-12-20 得分：50 过关分数：60' } = {}) {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active" id="testA"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">练习（过关分数60）</div>${questionHTML(1)}${questionHTML(2)}<button id="submitPaper">提交试卷</button></div>`,
    { url: 'https://www.uooc.net.cn/home/learn/index#/course/retry', runScripts: 'outside-only' });
  const doc = dom.window.document;
  const adapter = createDOMAdapter(dom.window);
  const config = { enabled: true, autoSubmit: true, autoFill: true, autoRetry, key: 'mock-key', model: 'deepseek-flash' };
  const requests = [], logs = [];
  let now = 0, submits = 0;
  const boxes = Array.from(doc.querySelectorAll('.queContainer'));
  const setScores = (firstWrong) => {
    boxes[0].querySelector('.scores').innerHTML = firstWrong ? '<span class="color-red">0分/10分</span>' : '10分/10分';
    boxes[1].querySelector('.scores').textContent = '10分/10分';
  };
  doc.getElementById('submitPaper').onclick = () => {
    submits++;
    if (submits === 1 || alwaysFail) {
      doc.querySelector('.testPaper-Top').textContent = failText;
      if (!failDialog && !lazyScores) setScores(true);
      if (submits === 1 && failDialog) {
        doc.body.insertAdjacentHTML('beforeend', '<div class="layui-layer-dialog" id="failDialog"><div class="layui-layer-content">测验未通过，请重新提交</div><button id="failOk">确定</button></div>');
        doc.getElementById('failOk').onclick = () => doc.getElementById('failDialog').remove();
      }
      return;
    }
    doc.querySelector('.testPaper-Top').textContent = '提交时间：2026-12-20 得分：100';
    setScores(false);
    doc.getElementById('testA').classList.add('complete');
  };
  const io = {
    ...adapter, config: () => config, now: () => now, report: (message) => logs.push(message),
    wait: async (ms, signal) => { if (signal.aborted) throw new Error('已取消'); now += ms; },
    transport: async (request) => {
      requests.push(request);
      const index = requests.length;
      return index === 1 ? answerResponse([1]) : answerResponse([2]);
    }
  };
  return { dom, doc, adapter, io, config, requests, logs, boxes, renderScores: () => setScores(true),
    get submits() { return submits; },
    solve() { return createPaperSolver(io).solve(adapter.paper(), adapter.rows()[0].key); }
  };
}

test('测验未通过时只重做错题并重新提交，已答对题不重复请求模型', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  const result = await f.solve();
  assert.deepEqual(result, { submitted: true });
  assert.equal(f.submits, 2);
  assert.equal(f.requests.length, 3, '首轮两题 + 只重做错题一次');
  const retrySystem = f.requests[2].body.messages[0].content;
  assert.match(retrySystem, /平台判定整卷未通过/);
  assert.match(retrySystem, /上次提交的答案是 A/);
  assert.match(f.logs.join('\n'), /已重做 1 道错题，正在重新提交试卷/);
  const inputs = Array.from(f.doc.querySelectorAll('.queContainer')).map((box) => Array.from(box.querySelectorAll('input')).map((input) => input.checked));
  assert.deepEqual(inputs, [[false, true, false, false], [false, true, false, false]]);
});

test('未通过提示先出现、单题分数稍后才渲染时，等待分数出现后再重做错题', async (t) => {
  const f = setup({ lazyScores: true }); t.after(() => f.dom.window.close());
  const baseWait = f.io.wait;
  let rendered = false;
  f.io.wait = async (ms, signal) => {
    if (!rendered && f.logs.some((line) => /检测到测验未通过/.test(line))) { rendered = true; f.renderScores(); }
    return baseWait(ms, signal);
  };
  const result = await f.solve();
  assert.deepEqual(result, { submitted: true });
  assert.equal(f.submits, 2);
  assert.equal(f.requests.length, 3, '首轮两题 + 只重做稍后渲染出判分的错题');
});

test('无单题判分时不会盲目重交，停止并提示手动检查错题', async (t) => {
  const f = setup({ failDialog: true, failText: '提交时间：2026-12-20 得分：50' }); t.after(() => f.dom.window.close());
  await assert.rejects(f.solve(), /未读取到单题判分|请手动检查错题/);
  assert.equal(f.submits, 1);
  assert.equal(f.requests.length, 2);
  assert.equal(f.doc.getElementById('failDialog') === null, true, '未通过提示应已关闭');
});

test('关闭自动重做开关时，测验未通过直接停止并交给人工', async (t) => {
  const f = setup({ autoRetry: false }); t.after(() => f.dom.window.close());
  await assert.rejects(f.solve(), /测验未通过或提交失败，请手动检查/);
  assert.equal(f.submits, 1);
  assert.equal(f.requests.length, 2);
});

test('未通过重做最多 5 轮，仍未通过则停止并交由人工', async (t) => {
  const f = setup({ alwaysFail: true }); t.after(() => f.dom.window.close());
  f.boxes[0].querySelector('.ti-alist').insertAdjacentHTML('beforeend',
    ['戊', '己', '庚'].map((text) => '<label class="ti-a"><input name="q1" type="radio">' + text + '</label>').join(''));
  let calls = 0;
  f.io.transport = async (request) => {
    f.requests.push(request); calls++;
    if (calls === 1) return answerResponse([1]);
    if (calls === 2) return answerResponse([2]);
    return answerResponse([calls - 1]);
  };
  await assert.rejects(f.solve(), /已自动重做 5 轮仍未通过/);
  assert.equal(f.submits, 6, '首次提交 + 五轮重做提交');
  assert.equal(f.requests.length, 7, '首次两题 + 五轮各只重做错题一次');
});

test('分组小问按“（7.00 / 0 分）”读取每题判分，只标记答错的小问', (t) => {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">提交时间：今天 得分：7.00</div><div class="queContainer">
      <div class="ti-q-c">电路如图，回答下列问题。</div><span class="group-score">( 28.00 / 7 分 )</span>
      <div class="smallTest-view"><div class="ti-q-c">这个电路的净输入在哪里？<span class="q-score">( 7.00 / 0 分 )</span></div>
        <div class="ti-alist"><label class="ti-a"><input type="radio" name="a">A</label><label class="ti-a"><input type="radio" name="a">B</label></div></div>
      <div class="smallTest-view"><div class="ti-q-c">这是串联反馈还是并联反馈？<span class="q-score">( 7.00 / 7 分 )</span></div>
        <div class="ti-alist"><label class="ti-a"><input type="radio" name="b">A</label><label class="ti-a"><input type="radio" name="b">B</label></div></div>
      <button>提交试卷</button></div></div>`, { url: 'https://www.uooc.net.cn/home/learn/index#/grouped-retry', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const adapter = createDOMAdapter(dom.window, { imageMode: () => true });
  const paper = adapter.paper({ includeSubmitted: true });
  assert.equal(paper.questions.length, 2);
  assert.deepEqual(adapter.paperRetryState(paper).results, [false, true]);
  assert.equal(adapter.paperOutcome(paper), 'failed');
});

test('单题分数显示在小问容器外的同级元素时，仍能按小问读取', (t) => {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">提交时间：今天 得分：14.00</div><div class="queContainer">
      <div class="ti-q-c">电路如图，回答下列问题。</div><span class="group-score">( 28.00 / 14 分 )</span>
      <div class="smallTest-row">
        <div class="smallTest-view"><div class="ti-q-c">这个电路的净输入在哪里？</div>
          <div class="ti-alist"><label class="ti-a"><input type="radio" name="a">A</label><label class="ti-a"><input type="radio" name="a">B</label></div></div>
        <div class="result-line">( 7.00 / 0 分 )</div>
      </div>
      <div class="smallTest-row">
        <div class="smallTest-view"><div class="ti-q-c">这是串联反馈还是并联反馈？</div>
          <div class="ti-alist"><label class="ti-a"><input type="radio" name="b">A</label><label class="ti-a"><input type="radio" name="b">B</label></div></div>
        <div class="result-line">( 7.00 / 7 分 )</div>
      </div>
      <button>提交试卷</button></div></div>`, { url: 'https://www.uooc.net.cn/home/learn/index#/grouped-sibling', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const adapter = createDOMAdapter(dom.window, { imageMode: () => true });
  const paper = adapter.paper({ includeSubmitted: true });
  assert.equal(paper.questions.length, 2);
  const state = adapter.paperRetryState(paper);
  assert.deepEqual(state.results, [false, true]);
  assert.equal(adapter.paperOutcome(paper), 'failed');
});

test('分数直接紧跟在小问容器后且无分数 class 时，仍能读取', (t) => {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">提交时间：今天 得分：14.00</div><div class="queContainer">
      <div class="ti-q-c">电路如图，回答下列问题。</div>
      <div class="smallTest-view"><div class="ti-q-c">这个电路的净输入在哪里？</div>
        <div class="ti-alist"><label class="ti-a"><input type="radio" name="a">A</label><label class="ti-a"><input type="radio" name="a">B</label></div></div>
      <div>( 7.00 / 0 分 )</div>
      <div class="smallTest-view"><div class="ti-q-c">这是串联反馈还是并联反馈？</div>
        <div class="ti-alist"><label class="ti-a"><input type="radio" name="b">A</label><label class="ti-a"><input type="radio" name="b">B</label></div></div>
      <div>( 7.00 / 7 分 )</div>
      <button>提交试卷</button></div></div>`, { url: 'https://www.uooc.net.cn/home/learn/index#/grouped-plain-sibling', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const adapter = createDOMAdapter(dom.window, { imageMode: () => true });
  const paper = adapter.paper({ includeSubmitted: true });
  assert.equal(paper.questions.length, 2);
  assert.deepEqual(adapter.paperRetryState(paper).results, [false, true]);
  assert.equal(adapter.paperOutcome(paper), 'failed');
});

test('分数文本带“正确答案”时以数字判分为准，不误判为答对', (t) => {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">提交时间：今天 得分：7.00</div><div class="queContainer">
      <div class="ti-q-c">题目 1</div>
      <div class="smallTest-view"><div class="ti-q-c">小问</div>
        <div class="ti-alist"><label class="ti-a"><input type="radio" name="a">A</label><label class="ti-a"><input type="radio" name="a">B</label></div>
        <div class="scores">( 7.00 / 0 分 ) 正确答案：B</div></div>
      <button>提交试卷</button></div></div>`, { url: 'https://www.uooc.net.cn/home/learn/index#/score-with-answer', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const adapter = createDOMAdapter(dom.window, { imageMode: () => true });
  const paper = adapter.paper({ includeSubmitted: true });
  assert.deepEqual(adapter.paperRetryState(paper).results, [false]);
});

test('重做后再次提交时旧未通过状态仍在，会继续点击阿里云验证和确认提交而不是误判失败', async (t) => {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active" id="testA"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">练习（过关分数60）</div>${questionHTML(1)}${questionHTML(2)}<button id="submitPaper">提交试卷</button></div>`,
    { url: 'https://www.uooc.net.cn/home/learn/index#/retry-verify', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  const adapter = createDOMAdapter(dom.window, { autoVerify: () => true, random: () => 0.1 });
  const boxes = Array.from(doc.querySelectorAll('.queContainer'));
  const config = { enabled: true, autoSubmit: true, autoFill: true, autoRetry: true, key: 'mock-key', model: 'deepseek-flash' };
  const requests = [], logs = [];
  let now = 0, submitClicks = 0, finalSubmits = 0, verifyClicks = 0;
  doc.getElementById('submitPaper').onclick = () => {
    submitClicks++;
    if (submitClicks === 1) {
      doc.querySelector('.testPaper-Top').textContent = '提交时间：2026-12-20 得分：50 过关分数：60';
      boxes[0].querySelector('.scores').innerHTML = '<span class="color-red">0分/10分</span>';
      boxes[1].querySelector('.scores').textContent = '10分/10分';
      return;
    }
    // 重做后重新提交：旧未通过分数仍留在页面上，同时弹出阿里云验证框
    const widget = doc.createElement('div');
    widget.id = 'aliyunCaptcha-checkbox-body';
    widget.innerHTML = '<span id="aliyunCaptcha-checkbox-icon">点击验证</span>';
    widget.querySelector('#aliyunCaptcha-checkbox-icon').addEventListener('click', () => {
      verifyClicks++;
      widget.remove();
      const verify = doc.createElement('div');
      verify.className = 'layui-layer-dialog';
      verify.innerHTML = '<div class="layui-layer-content">验证通过</div><button id="verifyOk">确定</button>';
      doc.body.append(verify);
      doc.getElementById('verifyOk').onclick = () => {
        verify.remove();
        const dlg = doc.createElement('div');
        dlg.id = 'commitConfirmDialog';
        dlg.setAttribute('role', 'dialog');
        dlg.innerHTML = '<div>确定要提交试卷吗？只能提交一次</div><button id="finalSubmit">确认提交</button>';
        doc.body.append(dlg);
        doc.getElementById('finalSubmit').onclick = () => {
          finalSubmits++;
          dlg.remove();
          doc.querySelector('.testPaper-Top').textContent = '测验通过';
          doc.getElementById('testA').classList.add('complete');
        };
      };
    });
    doc.body.append(widget);
  };
  const io = {
    ...adapter, config: () => config, now: () => now, report: (message) => logs.push(message), random: () => 0.1,
    wait: async (ms, signal) => { if (signal.aborted) throw new Error('已取消'); now += ms; },
    transport: async (request) => {
      requests.push(request);
      return answerResponse(requests.length === 1 ? [1] : [2]);
    }
  };
  const result = await createPaperSolver(io).solve(adapter.paper(), adapter.rows()[0].key);
  assert.deepEqual(result, { submitted: true });
  assert.equal(submitClicks, 2);
  assert.equal(verifyClicks, 1, '重做后的提交必须点击验证框');
  assert.equal(finalSubmits, 1, '验证后必须点击确认提交');
  assert.equal(requests.length, 3, '只重做判错的第1题');
  assert.match(logs.join('\n'), /已点击最终提交/);
});

test('重做时模型仍给出相同错误答案会再试一次，仍相同则停止', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  let calls = 0;
  f.io.transport = async (request) => {
    f.requests.push(request);
    calls++;
    // 第一轮 Q1=A、Q2=B；重做 Q1 两次都仍回答 A
    if (calls === 1) return answerResponse([1]);
    if (calls === 2) return answerResponse([2]);
    return answerResponse([1]);
  };
  await assert.rejects(f.solve(), /仍给出相同错误答案/);
  assert.equal(f.submits, 1);
  assert.equal(f.requests.length, 4);
});

function allWrong(f) {
  f.doc.getElementById('submitPaper').addEventListener('click', () => {
    f.boxes.forEach((box) => { box.querySelector('.scores').textContent = '( 50.00 / 0 分 )'; });
  });
}

test('先填好第一题，第二题重复错答，保留已填答案和上次提交记录', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  allWrong(f);
  let snapshot;
  f.io.onRetryProgress = (data) => { snapshot = data; };
  await assert.rejects(f.solve(), /第 2 题 模型仍给出相同错误答案/);
  const [one, two] = snapshot.rounds[0].items;
  assert.equal(one.submitted, 'A');
  assert.equal(one.pending, 'B');
  assert.equal(f.boxes[0].querySelectorAll('input')[1].checked, true);
  assert.equal(two.pending, null);
  assert.deepEqual(two.attempts.map((a) => a.answer), ['B', 'B']);
  assert.equal(f.submits, 1);
  assert.ok(!JSON.stringify(snapshot).includes('mock-key'));
});

test('前题冲突不阻断后题，批量模式返回待核对原因', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  allWrong(f);
  const sequence = [1, 2, 1, 1, 1];
  f.io.transport = async () => answerResponse([sequence.shift()]);
  const result = await createPaperSolver(f.io).solve(f.adapter.paper(), f.adapter.rows()[0].key, { batch: true });
  assert.match(result.issue, /第 1 题/);
  assert.equal(result.submitted, false);
  assert.equal(f.boxes[1].querySelector('input').checked, true);
  assert.equal(f.submits, 1);
});

test('部分判分缺失时仅请求已判错题，未知题不改写、不交卷', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  f.doc.getElementById('submitPaper').addEventListener('click', () => {
    f.boxes[1].querySelector('.scores').textContent = '';
  });
  await assert.rejects(f.solve(), /第 2 题 未读取到单题判分/);
  assert.equal(f.requests.length, 3);
  assert.equal(f.submits, 1);
});

test('跨轮拦截 A → B → A 的历史错答循环', async (t) => {
  const f = setup({ alwaysFail: true }); t.after(() => f.dom.window.close());
  const sequence = [1, 2, 2, 1, 1];
  f.io.transport = async (request) => {
    f.requests.push(request);
    return answerResponse([sequence.shift()]);
  };
  await assert.rejects(f.solve(), /仍给出相同错误答案/);
  assert.equal(f.submits, 2);
  assert.deepEqual(JSON.parse(f.requests.at(-1).body.messages[1].content).previous_wrong, [[1], [2]]);
});

test('模型不确定时保留待核对项，继续处理下一题', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  allWrong(f);
  let calls = 0;
  f.io.transport = async () => {
    if (++calls === 3) return { choices: [{ finish_reason: 'stop', message: { content: '{"answers":[],"uncertain":true}' } }] };
    return answerResponse([calls === 4 ? 2 : 1]);
  };
  await assert.rejects(f.solve(), /第 1 题 模型无法确定/);
  assert.equal(calls, 4);
  assert.equal(f.submits, 1);
});

test('重做时题图丢失，跳过该题的模型请求并保留其余题目', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  allWrong(f);
  const read = f.io.paperRetryState;
  f.io.paperRetryState = (paper) => {
    const state = read(paper);
    state.questions[0].needsImage = true;
    return state;
  };
  f.io.prepareQuestion = async (q) => ({ ...q, imageInputs: [] });
  await assert.rejects(f.solve(), /第 1 题 题图缺失/);
  // 后一题连续给出 B，需要独立验算。两次请求都只能是第二题。
  assert.deepEqual(f.requests.slice(2).map((r) => JSON.parse(r.body.messages[1].content).question),
    ['题目 2', '题目 2']);
  assert.equal(f.submits, 1);
});

test('重做中途取消时忽略迟到的模型结果', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  const solver = createPaperSolver(f.io);
  const ask = f.io.transport;
  f.io.transport = async (request) => {
    const response = await ask(request);
    if (f.submits) solver.cancel();
    return response;
  };
  await assert.rejects(solver.solve(f.adapter.paper(), f.adapter.rows()[0].key), /取消/);
  assert.equal(f.submits, 1);
  assert.equal(f.boxes[0].querySelector('input').checked, true);
});

test('单选逐轮排除，保留原编号，唯一剩余无需模型，交卷后返回完成', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  const button = f.doc.getElementById('submitPaper');
  const submit = button.onclick;
  const submitted = [];
  button.onclick = () => {
    submitted.push([...f.boxes[0].querySelectorAll('input')].findIndex((el) => el.checked) + 1);
    submit();
    if (submitted.length < 4) {
      f.doc.getElementById('testA').classList.remove('complete');
      f.doc.querySelector('.testPaper-Top').textContent = '提交时间：2026-12-20 得分：50 过关分数：60';
      f.renderScores();
    }
  };
  let last;
  f.io.onRetryProgress = (data) => { last = data; };
  const sequence = [2, 1, 4, 1];
  f.io.transport = async (request) => {
    f.requests.push(request);
    return answerResponse([sequence.shift()]);
  };
  assert.deepEqual(await f.solve(), { submitted: true });
  assert.deepEqual(submitted, [2, 4, 1, 3]);
  assert.equal(f.requests.length, 4);
  const retry = f.requests.slice(2).map((req) => JSON.parse(req.body.messages[1].content));
  assert.deepEqual(retry.map((q) => q.allowed_numbers), [[1, 3, 4], [1, 3]]);
  assert.deepEqual(retry[1].options, [{ number: 1, text: '甲' }, { number: 3, text: '丙' }]);
  assert.equal(last.rounds.at(-1).items[0].eliminated, true);
  assert.equal(last.rounds.at(-1).items[0].attempts.length, 0);
});

test('二选一直接填写，若平台把两项都判错则停止交卷', async (t) => {
  const f = setup({ alwaysFail: true }); t.after(() => f.dom.window.close());
  [...f.boxes[0].querySelectorAll('.ti-a')].slice(2).forEach((el) => el.remove());
  await assert.rejects(f.solve(), /全部选项均曾被判错/);
  assert.equal(f.submits, 2);
  assert.equal(f.requests.length, 2);
});

test('多选错误组合不排除组合中的单个选项', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  f.boxes[0].querySelectorAll('input').forEach((el) => { el.type = 'checkbox'; });
  const sequence = [[1, 2], [1], [1, 3]];
  f.io.transport = async (req) => {
    f.requests.push(req);
    return answerResponse(sequence.shift());
  };
  assert.deepEqual(await f.solve(), { submitted: true });
  const data = JSON.parse(f.requests[2].body.messages[1].content);
  assert.equal(data.options.length, 4);
  assert.equal(data.allowed_numbers, undefined);
});

test('单选题选项顺序改变时禁止沿用上轮判分', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  f.doc.getElementById('submitPaper').addEventListener('click', () => {
    const list = f.boxes[0].querySelector('.ti-alist');
    list.append(list.firstElementChild);
  });
  await assert.rejects(f.solve(), /内容已变化/);
  assert.equal(f.requests.length, 2);
  assert.equal(f.submits, 1);
});

test('多选跨轮排除历史组合，乱序重复时重新分析，允许复用单项', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  f.boxes[0].querySelectorAll('input').forEach((el) => { el.type = 'checkbox'; });
  const seq = [[3, 1], [2], [2, 1], [1, 3], [4, 1]];
  f.io.transport = async (r) => { f.requests.push(r); return answerResponse(seq.shift()); };
  const button = f.doc.getElementById('submitPaper');
  button.addEventListener('click', () => {
    if (f.submits !== 2) return;
    f.doc.getElementById('testA').classList.remove('complete');
    f.doc.querySelector('.testPaper-Top').textContent = '提交时间：2026-12-20 得分：50 过关分数：60';
    f.renderScores();
  });
  let last;
  f.io.onRetryProgress = (data) => { last = data; };
  assert.deepEqual(await f.solve(), { submitted: true });
  assert.equal(f.submits, 3);
  const req = f.requests.at(-1).body.messages;
  assert.match(req[0].content, /漏选和多选/);
  assert.deepEqual(JSON.parse(req[1].content).previous_wrong, [[1, 3], [1, 2]]);
  const item = last.rounds[1].items[0];
  assert.deepEqual(item.excludedCombinations, ['A、C', 'A、B']);
  assert.equal(item.attempts[0].repeated, true);
  assert.equal(item.pending, 'A、D');
});

for (const fresh of [true, false]) {
  test('验证后旧判分签名变化，等待最终确认' + (fresh ? '并读取通过结果' : '后无新判分则保留答案'), async (t) => {
    const f = setup({ alwaysFail: true }); t.after(() => f.dom.window.close());
    let confirmed = 0, passed = false, last;
    f.io.onRetryProgress = (data) => { last = data; };
    f.io.verification = () => {
      if (f.submits < 2 || passed) return null;
      return { status: 'passed' };
    };
    f.io.report = (line) => { if (line.includes('平台验证已通过')) passed = true; };
    f.io.paperFailureSignature = () => passed ? '弹窗消失，旧成绩' : '旧成绩';
    f.io.paperOutcome = () => confirmed && fresh ? 'submitted' : 'failed';
    f.io.confirmPaper = () => {
      if (!passed || confirmed) return false;
      confirmed++;
      return true;
    };
    const run = f.solve();
    if (fresh) assert.deepEqual(await run, { submitted: true });
    else await assert.rejects(run, /未收到新的判分/);
    assert.equal(confirmed, 1);
    assert.equal(f.submits, 2);
    assert.equal(last.rounds.length, 1);
    assert.equal(last.rounds[0].items[0].pending, 'B');
  });
}

test('三空重做后通过弹窗优先于旧的 66.67 分，关闭确定且不再重交', async (t) => {
  const f = setup({ alwaysFail: true }); t.after(() => f.dom.window.close());
  f.boxes[0].querySelector('.queItems-type').textContent = '填空题';
  f.boxes[0].querySelector('.ti-alist').innerHTML = '<textarea></textarea>'.repeat(3);
  let clicked = 0;
  const answers = [['电压', '电压', '-1'], [1], ['电压', '电流', '1']];
  f.io.transport = async (request) => {
    f.requests.push(request);
    return answerResponse(answers.shift());
  };
  f.doc.getElementById('submitPaper').addEventListener('click', () => {
    f.boxes[0].querySelector('.scores').textContent = '( 100.00 / 66.67 分 )';
    if (f.submits !== 2) return;
    const dialog = f.doc.createElement('div');
    dialog.className = 'layui-layer-dialog';
    dialog.innerHTML = '<div class="layui-layer-content">测验通过，可以继续后面的学习！</div><div class="layui-layer-btn"><a>确定</a></div>';
    dialog.querySelector('a').onclick = () => { clicked++; dialog.remove(); };
    f.doc.body.append(dialog);
  });
  assert.deepEqual(await f.solve(), { submitted: true });
  assert.equal(f.adapter.paper().passed, true);
  f.adapter.closePaperResult();
  assert.equal(clicked, 1);
  assert.equal(f.submits, 2);
  assert.equal(f.requests.length, 3);
  assert.deepEqual(JSON.parse(f.requests[2].body.messages[1].content).previous_wrong, [['电压', '电压', '-1']]);
  assert.deepEqual([...f.boxes[0].querySelectorAll('textarea')].map((el) => el.value), ['电压', '电流', '1']);
});

test('未通过弹窗退出后只清理配对的残留遮罩，其他编号不受影响', (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  f.doc.body.insertAdjacentHTML('beforeend', '<div id="layui-layer-shade3" class="layui-layer-shade"></div><div id="layui-layer-shade4" class="layui-layer-shade"></div><div class="layui-layer-dialog" id="layui-layer3">测验未通过<button>确定</button></div>');
  const dialog = f.doc.getElementById('layui-layer3');
  dialog.querySelector('button').onclick = () => dialog.remove();
  let cleanup;
  f.dom.window.setTimeout = (fn) => { cleanup = fn; };
  assert.equal(f.adapter.retryPaper(f.adapter.paper()), 'dismissed');
  const other = f.doc.createElement('div');
  other.setAttribute('role', 'dialog');
  f.doc.body.append(other);
  cleanup();
  assert.ok(f.doc.getElementById('layui-layer-shade3'));
  other.remove();
  cleanup();
  assert.equal(f.doc.getElementById('layui-layer-shade3'), null);
  assert.ok(f.doc.getElementById('layui-layer-shade4'));
});

test('重交后旧零分短暂可见，随后显示通过时不再排除新答案', async (t) => {
  const f = setup({ alwaysFail: true }); t.after(() => f.dom.window.close());
  const wait = f.io.wait;
  let since;
  f.io.paperFailureSignature = () => String(f.submits);
  f.io.wait = async (ms, signal) => {
    await wait(ms, signal);
    if (f.submits !== 2) return;
    since ??= f.io.now();
    if (f.io.now() - since >= 900) f.doc.getElementById('testA').classList.add('complete');
  };
  assert.deepEqual(await f.solve(), { submitted: true });
  assert.equal(f.requests.length, 3);
  assert.equal(f.submits, 2);
});

test('红色总分不能当作判错，混合显示时只采信单题成绩', (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  const box = f.boxes[0];
  box.insertAdjacentHTML('afterbegin', '<div class="scores color-red">(共 100.00 分)</div>');
  const score = box.querySelectorAll('.scores')[1];
  const read = () => f.adapter.paperRetryState(f.adapter.paper());
  assert.equal(read().results[0], null);
  score.textContent = '( 100.00 / 0 分 )';
  assert.equal(read().results[0], false);
  assert.deepEqual(read().scoreSamples.map((e) => e.text), ['( 100.00 / 0 分 )']);
  score.textContent = '( 100.00 / 100 分 )';
  assert.equal(read().results[0], true);
  box.insertAdjacentHTML('beforeend', '<div class="scores">0分/100分</div>');
  assert.equal(read().results[0], null);
});

test('跨页面恢复错答并排除，历史题启用思考，普通题保持关闭', async (t) => {
  let saved = [];
  const store = () => createWrongHistory(() => structuredClone(saved), (_, data) => { saved = structuredClone(data); });
  const first = setup();
  t.after(() => first.dom.window.close());
  first.io.wrongHistory = store();
  await first.solve();
  assert.equal(saved.length, 1);
  assert.ok(!JSON.stringify(saved).includes('mock-key'));
  assert.ok(!JSON.stringify(saved).includes('题目 1'));
  const next = setup();
  t.after(() => next.dom.window.close());
  next.io.wrongHistory = store();
  next.config.reasoning = false;
  next.config.autoSubmit = false;
  const sequence = [1, 3, 2];
  next.io.transport = async (req) => { next.requests.push(req); return answerResponse([sequence.shift()]); };
  await next.solve();
  const data = JSON.parse(next.requests[0].body.messages[1].content);
  assert.deepEqual(data.previous_wrong, [[1]]);
  assert.deepEqual(data.allowed_numbers, [2, 3, 4]);
  assert.deepEqual(next.requests.map((r) => r.body.thinking.type), ['enabled', 'enabled', 'disabled']);
  assert.equal(next.boxes[0].querySelectorAll('input')[2].checked, true);
  assert.equal(next.config.reasoning, false);
  next.io.wrongHistory.clear();
  assert.deepEqual(saved, []);
});

test('错答历史按课程、测验和试卷内容隔离并过期', async () => {
  let saved = [];
  const store = createWrongHistory(() => saved, (_, data) => { saved = data; });
  const open = (course, task, fingerprint) => store.open(course, task, { fingerprint, questions: [
    { kind: 'blank', blankCount: 2 }, { kind: 'choice', multiple: true, options: ['a', 'b', 'c'] }
  ] });
  const item = await open('c', 't', 'p');
  item.history.set(0, [['1', '2']]);
  item.history.set(1, [[1, 3]]);
  item.save();
  assert.deepEqual((await open('c', 't', 'p')).history, item.history);
  for (const args of [['x','t','p'], ['c','x','p'], ['c','t','x']]) {
    assert.equal((await open(...args)).history.size, 0);
  }
  saved[0].time = 0;
  assert.equal((await open('c', 't', 'p')).history.size, 0);
});

for (const automatic of [true, false]) {
  test('重复错答后仅验算请求自动思考，开关 ' + automatic, async (t) => {
    const f = setup(); t.after(() => f.dom.window.close());
    f.config.reasoning = false;
    f.config.autoReasoning = automatic;
    const sequence = [1, 2, 1, 3];
    f.io.transport = async (r) => { f.requests.push(r); return answerResponse([sequence.shift()]); };
    await f.solve();
    assert.deepEqual(f.requests.map((r) => r.body.thinking.type),
      ['disabled', 'disabled', 'disabled', automatic ? 'enabled' : 'disabled']);
  });
}

test('普通请求不确定时启用一次深度思考，下一题恢复普通模式', async (t) => {
  const f = setup(); t.after(() => f.dom.window.close());
  f.config.reasoning = false;
  f.config.autoSubmit = false;
  f.io.transport = async (r) => {
    f.requests.push(r);
    if (f.requests.length === 1) return { choices: [{ finish_reason: 'stop', message: { content: '{"answers":[],"uncertain":true}' } }] };
    return answerResponse([1]);
  };
  await f.solve();
  assert.deepEqual(f.requests.map((r) => r.body.thinking.type), ['disabled', 'enabled', 'disabled']);
});
