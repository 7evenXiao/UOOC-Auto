const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { createController, createDOMAdapter, createQuizSolver, createBackgroundPlayback } = require('../uooc-helper.user.js');

function fixture() {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active" id="videoTask"><i class="icon-video"></i><span class="tag-source-name">当前视频</span></div></div>
    <video></video><div id="quizLayer" class="mpopup"><div class="ti-q-c">1+1=?</div><div class="ti-alist"><label><input type="radio" name="q">1</label><label><input type="radio" name="q">2</label></div><button id="submit">提交</button></div>`, { url: 'https://www.uooc.net.cn/home/learn/index', runScripts: 'outside-only' });
  const doc = dom.window.document;
  const video = doc.querySelector('video');
  const state = { paused: true, ended: false, currentTime: 42, readyState: 4, currentSrc: 'video-current' };
  for (const prop of Object.keys(state)) Object.defineProperty(video, prop, { get: () => state[prop] });
  video.play = () => { state.paused = false; return Promise.resolve(); };
  video.pause = () => { state.paused = true; };
  doc.getElementById('submit').onclick = () => { doc.getElementById('quizLayer').hidden = true; };
  return { dom, doc, state, adapter: createDOMAdapter(dom.window) };
}

function playback(t, overrides) {
  const f = fixture();
  t.after(() => f.dom.window.close());
  const root = f.doc.querySelector('#quizLayer');
  root.hidden = true;
  const logs = [];
  const controller = createController({
    ...f.adapter, report: (line) => logs.push(line), configure() {}, remember() {}, now: () => 0,
    solveQuiz: async () => { throw new Error('意外调用'); }, ...overrides
  });
  controller.start(); controller.tick();
  root.hidden = false;
  controller.tick();
  assert.equal(f.state.paused, true);
  return { ...f, controller, root, logs };
}

test('从弹题反馈读取正确答案并映射为选项序号', () => {
  const f = fixture();
  const root = f.doc.querySelector('#quizLayer');
  const options = '<label class="ti-a"><input type="radio" name="q">甲</label><label class="ti-a"><input type="radio" name="q">乙</label><label class="ti-a"><input type="radio" name="q">丙</label><label class="ti-a"><input type="radio" name="q">丁</label>';
  root.innerHTML = `<div class="ti-q-c">选择题</div><div class="ti-alist">${options}</div><div class="answer-tip">回答错误，正确答案：C</div><button>重新作答</button>`;
  assert.deepEqual(f.adapter.quizCorrectAnswer(f.adapter.quiz()), [3]);
  root.querySelector('.answer-tip').textContent = '正确答案:["B"]';
  assert.deepEqual(f.adapter.quizCorrectAnswer(f.adapter.quiz()), [2]);
  assert.equal(f.adapter.quizOutcome(f.adapter.quiz()), 'incorrect');
  root.querySelector('.answer-tip').textContent = '正确答案:["C"]';
  assert.deepEqual(f.adapter.quizCorrectAnswer(f.adapter.quiz()), [3]);
  root.querySelector('.answer-tip').textContent = '请选择正确答案后提交';
  root.querySelector('button').remove();
  assert.equal(f.adapter.quizOutcome(f.adapter.quiz()), 'waiting');
  root.innerHTML = `<div class="ti-q-c">选择题</div><div class="ti-alist">${options}</div><div class="answer-tip">正确答案：A、C</div>`;
  // 单选设置下多字母无效，不猜测。
  assert.equal(f.adapter.quizCorrectAnswer(f.adapter.quiz()), null);
  root.innerHTML = `<div class="ti-q-c">多选题</div><div class="ti-alist">${options.replace(/type="radio"/g, 'type="checkbox"')}</div><div class="answer-tip">正确答案：A、C</div>`;
  assert.deepEqual(f.adapter.quizCorrectAnswer(f.adapter.quiz()), [1, 3]);
  root.innerHTML = `<div class="ti-q-c">选择题</div><div class="ti-alist">${options}</div><div class="answer-tip">参考答案：丙</div>`;
  assert.deepEqual(f.adapter.quizCorrectAnswer(f.adapter.quiz()), [3]);
  f.dom.window.close();
});

test('模型无法确定后人工答错再改对，弹题能释放并恢复播放', async (t) => {
  const f = playback(t, { solveQuiz: async () => { throw new Error('模型无法确定答案：条件不足'); } });
  await new Promise(setImmediate);
  assert.ok(f.logs.some((line) => line.includes('请手动处理弹题')));
  assert.equal(f.state.paused, true);
  f.root.innerHTML = '<div>回答错误</div><button>重新作答</button>';
  f.controller.tick();
  assert.equal(f.state.paused, true);
  // 平台可能同时保留旧的“回答错误”并显示最新“回答正确”，以正确结果为准。
  f.root.innerHTML = '<div>回答错误</div><div>回答正确</div><button id="ok">确定</button>';
  let clicks = 0; f.doc.getElementById('ok').onclick = () => { clicks++; f.root.hidden = true; };
  f.controller.tick();
  assert.equal(clicks, 1);
  f.controller.tick();
  assert.equal(f.state.paused, false);
  assert.equal(f.controller.isRunning(), true);
});

test('人工补答时弹题 DOM 重建也能重新接管、释放并继续播放', async (t) => {
  const f = playback(t, { solveQuiz: async () => { throw new Error('模型无法确定答案：条件不足'); } });
  await new Promise(setImmediate);
  const next = f.doc.createElement('div');
  next.id = 'quizLayer'; next.className = 'mpopup';
  next.innerHTML = '<div class="ti-q-c">1+1=?</div><div class="ti-alist"><label><input type="radio" name="q">1</label><label><input type="radio" name="q">2</label></div><div>回答正确</div><button id="continue">继续播放</button>';
  f.root.remove(); f.doc.body.append(next);
  let clicks = 0; next.querySelector('#continue').onclick = () => { clicks++; next.hidden = true; };
  f.controller.tick();
  assert.equal(clicks, 1);
  f.controller.tick();
  assert.equal(f.state.paused, false);
  assert.equal(f.controller.isRunning(), true);
});

test('关闭自动答题后手答，网页保留隐藏题目和外壳，恢复原视频且新弹题仍能识别', (t) => {
  const f = playback(t, {canSolveQuiz: () => false});
  const body = f.doc.createElement('div');
  body.className = 'smallTest-view';
  body.append(...f.root.children);
  f.root.append(body);
  body.hidden = true;
  f.controller.tick();
  assert.equal(f.state.paused, false, f.logs.join(' '));
  body.hidden = false;
  f.controller.tick();
  assert.equal(f.state.paused, true);
  f.root.replaceChildren();
  f.controller.tick();
  assert.equal(f.state.paused, false);
});

test('手答关闭时主动取消仍在等待的模型请求，迟到结果不能暂停视频', async (t) => {
  let reject, cancelled = 0;
  const f = playback(t, {
    solveQuiz: () => new Promise((_, fail) => { reject = fail; }),
    cancelQuiz() { if (reject) cancelled++; }
  });
  await new Promise(setImmediate);
  f.root.hidden = true;
  f.controller.tick();
  assert.equal(cancelled, 1);
  reject(new Error('模型已过期'));
  await new Promise(setImmediate);
  assert.equal(f.state.paused, false);
  assert.equal(f.controller.isRunning(), true);
});

test('手动接管弹题后不重复请求，错误反馈要求重答时等待，继续播放按钮只点一次', async (t) => {
  let takeOver, calls = 0;
  const f = playback(t, {
    watchManualAnswer(root, callback) { takeOver = callback; },
    solveQuiz: async () => { calls++; return { submitted: false }; }
  });
  await Promise.resolve();
  takeOver();
  f.root.innerHTML = '<div>回答错误</div><button>重新作答</button>';
  const btn = f.root.querySelector('button');
  let clicks = 0;
  btn.onclick = () => { clicks++; };
  f.controller.tick();
  assert.equal(clicks, 0);
  assert.equal(f.state.paused, true);
  btn.textContent = '继续播放';
  f.controller.tick(); f.controller.tick();
  assert.equal(clicks, 1);
  f.root.hidden = true;
  f.controller.tick();
  assert.equal(f.state.paused, false);
  assert.equal(calls, 1);
});

test('弹题未返回时页面已切到测验，取消旧请求，按当前测验处理', async (t) => {
  let papers = 0;
  const f = playback(t, { solveQuiz: () => new Promise(() => {}), solvePaper: async () => { papers++; return { submitted:false }; } });
  await new Promise(setImmediate);
  f.doc.querySelector('.basic').classList.remove('active');
  f.doc.querySelector('.resourcelist').insertAdjacentHTML('beforeend','<div class="basic active"><span class="tag-source-name">测验</span></div>');
  f.doc.body.insertAdjacentHTML('beforeend','<div class="testPaperShow"><div class="queContainer"><div class="ti-q-c">新题</div><label>第1空</label><textarea></textarea></div></div>');
  f.controller.tick();
  await new Promise(setImmediate);
  assert.equal(papers, 1, f.logs.join(' '));
});

test('答题反馈和隐藏的旧选项不会触发第二次请求，按钮关闭后继续播放', async (t) => {
  let calls = 0;
  const f = playback(t, {
    solveQuiz: async () => { calls++; return { submitted:false }; }
  });
  await new Promise(setImmediate);
  f.root.innerHTML = '<div class="smallTest-view"><div hidden class="ti-q-c">旧题</div></div><span>回答正确</span><button>继续播放</button>';
  f.root.querySelector('button').onclick = () => {
    f.root.querySelector('span').hidden = true;
    f.root.querySelector('button').hidden = true;
  };
  f.controller.tick(); f.controller.tick();
  assert.equal(calls, 1);
  assert.equal(f.state.paused, false, f.logs.join(' '));
});

for (const controlsGone of [false, true]) {
  test('提交后残留旧弹题，' + (controlsGone ? '控件失效自动恢复' : '控件仍启用时超时自动恢复') + '，后续续播和新题仍有效',async t=>{
    const f = fixture();
    t.after(()=>f.dom.window.close());
    const root = f.doc.querySelector('#quizLayer');
    let now = 0, submits = 0, requests = 0;
    const logs = [];
    const background = createBackgroundPlayback(f.dom.window,()=>now);
    const io = { ...f.adapter, background, now:()=>now, report:text=>logs.push(text), remember(){},
      configure:video=>background.watch(video), wait:async ms=>{now+=ms;},
      config:()=>({enabled:true,autoSubmit:true,key:'mock',model:'deepseek-flash'}),
      transport:async()=>{requests++;return {choices:[{finish_reason:'stop',message:{content:'{"answers":[2],"uncertain":false}'}}]};}
    };
    f.doc.getElementById('submit').onclick=()=>{
      submits++;
      if (submits>1) root.hidden=true;
      else if(controlsGone) root.querySelectorAll('input,button').forEach(el=>el.disabled=true);
    };
    const solver = createQuizSolver(io);
    const controller = createController({...io,solveQuiz:solver.solve,cancelQuiz:solver.cancel});
    root.hidden=true;
    controller.start();controller.tick();
    root.hidden=false;controller.tick();
    await new Promise(setImmediate);
    assert.ok(now>=15000,logs.join(' '));
    assert.equal(submits,1);
    controller.tick();
    assert.equal(f.state.paused,false,logs.join(' '));
    f.doc.querySelector('video').pause(); now+=2000; controller.tick();
    assert.equal(f.state.paused,false);
    assert.equal(requests,1);
    root.querySelectorAll('input,button').forEach(el=>el.disabled=false);
    root.querySelector('.ti-q-c').textContent='下一道题';
    controller.tick(); await new Promise(setImmediate); controller.tick();
    assert.equal(requests,2);
    assert.equal(submits,2);
    assert.equal(f.state.paused,false);
  });
}

test('上个视频模型未作答，手答后切换视频，旧弹题重建不再请求或暂停，真正的新题仍生效',async t=>{
  const f=fixture();
  t.after(()=>f.dom.window.close());
  const root=f.doc.getElementById('quizLayer');
  const first=f.doc.getElementById('videoTask');
  first.insertAdjacentHTML('afterend','<div class="basic" id="next"><i class="icon-video"></i><span class="tag-source-name">视频</span></div>');
  let calls=0, now=0;
  const logs=[];
  const controller=createController({...f.adapter,now:()=>now,remember(){},configure(){},report:s=>logs.push(s),
    solveQuiz:async()=>{calls++; throw new Error('模型无法确定答案');}});
  controller.start();controller.tick();await new Promise(setImmediate);
  assert.equal(calls,1);
  f.state.paused=false; f.state.currentTime+=3; controller.tick();
  root.hidden=true; controller.tick();
  f.doc.getElementById('next').onclick=()=>{
    first.classList.remove('active');f.doc.getElementById('next').classList.add('active');
    Object.assign(f.state,{currentSrc:'next-video',currentTime:0,paused:true,ended:false});
  };
  f.state.ended=true;f.state.paused=true;controller.tick();controller.tick();
  now+=3000; controller.tick();
  const clone=root.cloneNode(true);
  root.replaceWith(clone);clone.hidden=false;
  now+=1500;f.state.currentTime=3;controller.tick();await new Promise(setImmediate);
  assert.equal(calls,1,logs.join(' '));
  assert.equal(f.state.paused,false);
  clone.querySelector('.ti-q-c').textContent='下一题';
  controller.tick();await new Promise(setImmediate);
  assert.equal(calls,2);
  assert.equal(f.state.paused,true);
});

test('弹题模板同时保留旧选项时，只读取并填写可见的题目', t=>{
  const f=fixture();t.after(()=>f.dom.window.close());
  const root=f.doc.getElementById('quizLayer');
  root.insertAdjacentHTML('afterbegin','<div hidden><div class="ti-q-c">旧题</div><div class="ti-alist"><label><input type="radio">旧A</label><label><input type="radio">旧B</label></div></div>');
  const q=f.adapter.quiz();
  assert.equal(q.text,'1+1=?');
  assert.deepEqual(q.options,['1','2']);
  f.adapter.fillQuiz(q,[2]);
  assert.equal(root.querySelectorAll('[hidden] input:checked').length,0);
  assert.equal(root.querySelectorAll('input:checked').length,1);
});

test('手动提交后保留旧题，验证期间等待，通过后续播并切到测验',async t=>{
  let manual, now=0, papers=0;
  const f=playback(t,{canSolveQuiz:()=>false,now:()=>now,
    watchManualAnswer(root,callback){manual=callback;},
    solvePaper:async()=>{papers++;return {submitted:false};}
  });
  manual('submitted');
  f.root.querySelectorAll('input,button').forEach(el=>el.disabled=true);
  f.doc.body.insertAdjacentHTML('beforeend','<div class="captcha"><input type="checkbox">安全验证</div>');
  now+=2000; f.controller.start(); f.controller.tick();
  assert.equal(f.state.paused,true);
  f.doc.querySelector('.captcha').remove(); f.controller.tick();
  assert.equal(f.state.paused,false);
  f.doc.querySelector('.basic').classList.remove('active');
  f.doc.querySelector('.resourcelist').insertAdjacentHTML('beforeend','<div class="basic"><span class="tag-source-name">测验</span></div>');
  const task=f.doc.querySelector('.basic:last-child');
  task.onclick=()=>task.classList.add('active');
  f.doc.querySelector('#videoTask').classList.add('active');
  f.state.ended=f.state.paused=true;
  f.controller.tick(); f.controller.tick();
  f.doc.querySelector('#videoTask').classList.remove('active');
  f.doc.body.insertAdjacentHTML('beforeend','<div class="testPaperShow"><div class="queContainer"><div class="ti-q-c">新题</div><label>第1空</label><textarea></textarea></div></div>');
  now+=3000; f.controller.tick(); await new Promise(setImmediate);
  assert.equal(papers,1,f.logs.join(' '));
});

test('手答后平台已经恢复播放，残留弹层不会干扰同一容器的下一题', t=>{
  const f=playback(t,{canSolveQuiz:()=>false});
  f.state.paused=false;
  f.state.currentTime+=2;
  f.controller.tick(); f.controller.tick();
  assert.equal(f.state.paused,false);
  assert.equal(f.adapter.quizRoot(),null);
  f.root.setAttribute('data-question-id','new');
  f.controller.tick();
  assert.equal(f.state.paused,true);
});

test('残留答题结果的继续按钮只点一次，平台要求重答时继续学习仍等待',t=>{
  let now=0, clicks=0;
  const f=playback(t,{canSolveQuiz:()=>false,now:()=>now});
  f.root.innerHTML='<span>作答错误</span><button>重新答题</button>';
  f.controller.start(); f.controller.tick();
  assert.equal(f.state.paused,true);
  f.root.innerHTML='<span>答题正确</span><a ng-click="resume()">继续 播放视频</a>';
  f.root.querySelector('a').onclick=()=>{clicks++;};
  f.controller.tick(); now+=2000; f.controller.tick(); f.controller.tick();
  assert.equal(clicks,1);
  assert.equal(f.state.paused,false,f.logs.join(' '));
});

test('视频弹题点击回答当前题目会请求模型、提交，并从42秒处续播', async () => {
  const f = fixture(); let now = 0, requests = 0; const logs = [];
  const io = { ...f.adapter, now: () => now, report: (text) => logs.push(text), config: () => ({ enabled: true, autoSubmit: true, key: 'mock', model: 'deepseek-flash' }),
    wait: async (ms) => { now += ms; }, transport: async () => { requests++; return { choices: [{ finish_reason: 'stop', message: { content: '{"answers":[2],"uncertain":false}' } }] }; }
  };
  const solver = createQuizSolver(io);
  const controller = createController({ ...io, solveQuiz: solver.solve, cancelQuiz: solver.cancel, remember() {}, configure() {} });
  controller.answerCurrent();
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
  controller.tick();
  assert.equal(requests, 1); assert.equal(f.state.paused, false); assert.equal(f.state.currentTime, 42);
  assert.equal(f.doc.querySelectorAll('input:checked').length, 1);
  assert.equal(logs.some((text) => text.includes('请先在目录中打开目标测验')), false);
  f.dom.window.close();
});

test('章节测试仍走试卷流程，不被统一按钮当成视频弹题', async () => {
  const f = fixture();
  f.doc.getElementById('videoTask').innerHTML = '<i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span>';
  f.doc.body.insertAdjacentHTML('beforeend', '<div class="testPaperShow"><div class="queContainer"><div class="ti-q-c">当前试卷题目</div><label class="ti-a"><input type="radio" name="paper">A</label><label class="ti-a"><input type="radio" name="paper">B</label></div></div>');
  let papers = 0, popups = 0;
  const controller = createController({ ...f.adapter, now: () => 0, report() {}, remember() {}, configure() {}, solveQuiz: async () => { popups++; }, solvePaper: async () => { papers++; return { submitted: false }; } });
  controller.answerCurrent(); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(papers, 1); assert.equal(popups, 0);
  f.dom.window.close();
});

test('面板按钮接入统一答题入口，不再提示先打开测验', async () => {
  const f = fixture(); let requests = 0;
  f.dom.window.GM_getValue = (key, fallback) => key === 'uooc-local-deepseek-key' ? 'mock-key' : key === 'uooc-local-deepseek-v1' ? { enabled: true, autoSubmit: false, model: 'deepseek-flash' } : fallback;
  f.dom.window.GM_xmlhttpRequest = (options) => {
    requests++;
    options.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"answers":[2],"uncertain":false}' } }] }) });
    return { abort() {} };
  };
  f.dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const shadow = f.doc.getElementById('uooc-local-helper').shadowRoot;
  assert.equal(shadow.getElementById('answer-paper').textContent, '回答 / 重新回答');
  shadow.getElementById('answer-paper').click();
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.match(shadow.getElementById('status').textContent, /答案已填写/);
  f.dom.window.close();
});

test('自动运行途中出现视频弹题，仍自动回答，不需要再次点击按钮', async () => {
  const f = fixture(); let question = null, resolve, calls = 0;
  const controller = createController({ ...f.adapter, quiz: () => question, blocker: () => null, now: () => 0, report() {}, remember() {}, configure() {}, solveQuiz: () => { calls++; return new Promise((done) => { resolve = done; }); } });
  controller.start(); controller.tick(); assert.equal(f.state.paused, false);
  question = { text: '问题' }; controller.tick(); await Promise.resolve();
  assert.equal(calls, 1); assert.equal(f.state.paused, true);
  question = null; resolve({ submitted: true }); await new Promise((done) => setImmediate(done));
  controller.tick(); assert.equal(f.state.paused, false);
  f.dom.window.close();
});
