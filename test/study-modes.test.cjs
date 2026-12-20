const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { createStudyProgress, createDOMAdapter } = require('../uooc-helper.user.js');
const script = fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8');
const row = (id, type, active = '') => '<div class="basic ' + active + '" data-task-id="' + id +
  '"><i class="icon-' + (type === '视频' ? 'video' : 'dingdanguanli') + '"></i><span class="tag-source-name">' + type + id + '</span></div>';
const markup = '<div class="resourcelist">' + row('v1','视频','active') + row('t1','测验') +
  row('t2','测验') + row('v2','视频') + row('t3','测验') + '</div>';
function setup(t, { saved, html = markup, currentTime = 0, course = 'course1', duration = 120, ai } = {}) {
  const { window: w } = new JSDOM('<title>电子技术</title>' + html + '<video></video>', {
    url:'https://www.uooc.net.cn/home/learn/index#/' + course + '/first', runScripts:'outside-only'
  });
  t.after(() => w.close());
  const doc = w.document;
  const v = doc.querySelector('video');
  let time = 1000, tick, calls = 0, onSelect;
  const state = { paused:true, readyState:4, currentSrc:'v1', currentTime, ended:false, duration };
  const clicked = [];
  const item = id => doc.querySelector('[data-task-id="' + id + '"]');
  const select = (target) => {
    doc.querySelectorAll('.active').forEach(el => el.classList.remove('active'));
    target.classList.add('active');
    if (target.querySelector('.icon-video')) Object.assign(state, {currentSrc:target.dataset.taskId, currentTime:0, ended:false});
  };
  doc.addEventListener('click', event => {
    const el = event.target.closest('.basic');
    if (!el) return;
    clicked.push(el.dataset.taskId || el.id);
    if (!onSelect?.(el)) select(el);
  });
  w.Date.now = () => time;
  w.setInterval = fn => { tick = fn; return 1; };
  w.GM_xmlhttpRequest = () => { calls++; };
  if (ai) {
    w.GM_getValue = key => key.endsWith('-key') ? 'mock' : ai;
    w.GM_setValue = (_, config) => Object.assign(ai, config);
    const timer = w.setTimeout.bind(w);
    w.setTimeout = (cb, delay) => timer(cb, delay === 300 || delay === 400 ? 0 : delay);
  }
  for (const key of Object.keys(state)) Object.defineProperty(v, key, {get:()=>state[key], set:value=>{ state[key] = value; }});
  v.play = () => { state.paused = false; return Promise.resolve(); };
  v.pause = () => { state.paused = true; };
  if (saved) for (const [key, value] of Object.entries(saved)) w.sessionStorage.setItem(key,value);
  w.eval(script);
  const get = id => doc.getElementById('uooc-local-helper').shadowRoot.getElementById(id);
  return { w, doc, get, state, clicked, item, select, calls:()=>calls, onSelect: fn => { onSelect = fn; },
    tick(n = 1) { while(n-- > 0) { time += 3000; tick(); } },
    save: () => ({...w.sessionStorage}),
    mode(value = 'video') { get('study-mode').value = value; get('study-mode').onchange(); },
    start() { get('start').click(); },
    end() { state.ended = state.paused = true; this.tick(2); }
  };
}

test('控制栏只有一个下一部分按钮，未配置模型也可手动打开测验', t => {
  const f = setup(t);
  const next = f.get('next-part');
  assert.equal(next.getRootNode().querySelectorAll('#next-part').length, 1);
  assert.ok(f.get('player-tools').contains(next));
  assert.equal(next.getAttribute('aria-label'), '下一部分');
  f.start(); next.click(); f.tick();
  assert.deepEqual(f.clicked,['t1']);
  assert.match(f.get('status').textContent,/手动完成测验/);
  assert.equal(f.calls(),0);
});

test('视频优先的下一部分保留沿途测验，播放下一个视频', t => {
  const f = setup(t);
  f.mode(); f.start(); f.get('next-part').click(); f.tick();
  assert.deepEqual(f.clicked,['v2']);
  assert.equal(f.get('review-list').children.length,2);
  assert.equal(f.state.paused,false);
});

test('初始常规模式保留顺序测验，切换模式不自动开始', t => {
  const f = setup(t);
  assert.equal(f.get('study-mode').value,'normal');
  f.start();
  assert.equal(f.doc.title,'【播放中】电子技术');
  f.end();
  assert.match(f.get('status').textContent,/下一部分是测验/);
  assert.deepEqual(f.clicked,[]);
  f.mode(); f.tick();
  assert.equal(f.state.paused,true);
  assert.ok(f.get('review').hidden);
});

test('连续测验只暂存一次，完成视频后汇总，可手动定位并自动消除已完成项', t => {
  const f = setup(t);
  f.mode(); f.start(); f.end();
  assert.deepEqual(f.clicked,['v2']);
  assert.equal(f.get('review-list').children.length,2);
  f.tick();
  assert.equal(f.state.paused,false);
  f.end();
  assert.equal(f.get('review-list').children.length,3);
  assert.equal(f.doc.title,'【待测验】电子技术');
  f.get('review-list').children[1].click(); f.tick(2);
  assert.deepEqual(f.clicked,['v2','t2']);
  assert.match(f.get('status').textContent,/已定位/);
  assert.equal(f.calls(),0);
  f.item('t2').classList.add('complete'); f.tick();
  assert.equal(f.get('review-list').children.length,2);
  f.start(); f.tick();
  assert.equal(f.get('review-list').children.length,2);
});

test('前置提示出现后返回最早未完成的测验，等待人工完成后继续', t => {
  const f = setup(t);
  f.onSelect(el => {
    if (el !== f.item('v2')) return;
    f.doc.body.insertAdjacentHTML('beforeend','<div class="layui-layer">请先完成前面章节的测验，才能进入下一部分</div>');
    return true;
  });
  f.mode(); f.start(); f.end();
  f.doc.querySelector('.layui-layer').remove();
  f.tick(4);
  assert.deepEqual(f.clicked,['v2','t1']);
  assert.equal(f.doc.title,'【待测验】电子技术');
  assert.equal(f.calls(),0);
  f.start(); f.tick(2);
  assert.deepEqual(f.clicked,['v2','t1']);
  f.item('t1').classList.add('complete');
  f.onSelect(null);
  f.start(); f.tick(2);
  assert.deepEqual(f.clicked,['v2','t1','v2']);
  assert.equal(f.get('review-list').children.length,1);
});

test('加载超时或题干内的前置文字不会触发回退', t => {
  const f = setup(t);
  f.doc.body.insertAdjacentHTML('beforeend','<div class="ti-q-c"><div class="tips">请先完成上一章</div></div>');
  f.onSelect(() => true);
  f.mode(); f.start(); f.end(); f.tick(10);
  assert.deepEqual(f.clicked,['v2']);
  assert.match(f.get('status').textContent,/尚未加载/);
});

test('刷新后恢复模式、队列和当前视频，保留播放器已恢复的时间', t => {
  const f = setup(t);
  f.mode(); f.start(); f.end(); f.tick();
  f.state.currentTime = 42; f.tick(2);
  const saved = f.save();
  const sameTask = markup.replace('basic active','basic').replace('basic " data-task-id="v2','basic active" data-task-id="v2');
  const g = setup(t,{ saved, html:sameTask });
  g.tick(2);
  assert.equal(g.get('study-mode').value,'video');
  assert.equal(g.state.currentTime,42);
  assert.equal(g.state.paused,false);
  assert.equal(g.get('review-list').children.length,2);
  const h = setup(t,{ saved, html:sameTask, currentTime:31 });
  h.tick(2);
  assert.equal(h.state.currentTime,31);
  const other = setup(t,{ saved, course:'course2' });
  assert.equal(other.get('study-mode').value,'normal');
  assert.equal(other.get('review-list').children.length,0);
  assert.equal(other.state.paused,true);
  const another = setup(t);
  assert.equal(another.get('study-mode').value,'normal');
  assert.deepEqual(another.clicked,[]);
});

test('刷新时目录慢加载也不点击第一节，手动停止后只恢复待测验和模式', t => {
  const f = setup(t);
  f.mode(); f.start(); f.end();
  const g = setup(t,{saved:f.save(),html:''});
  g.tick(2);
  assert.deepEqual(g.clicked,[]);
  g.doc.body.insertAdjacentHTML('beforeend',markup);
  g.tick(3);
  assert.deepEqual(g.clicked,['v2']);
  assert.equal(g.state.paused,false);
  g.get('stop').click();
  const h = setup(t,{saved:g.save()});
  h.tick(3);
  assert.equal(h.state.paused,true);
  assert.deepEqual(h.clicked,[]);
  assert.equal(h.get('review-list').children.length,2);
});

test('返回测验时重新展开已折叠的章节，忽略目录中已完成的测验', t => {
  const html = '<ul class="rank-1"><li id="chapter"><div id="folder" class="basic">第四章</div>' +
    '<div class="resourcelist">' + row('v1','视频','active') + row('t1','测验','complete') + row('t2','测验') +
    '</div></li><li id="next"><div class="resourcelist">' + row('v2','视频') + '</div></li></ul>';
  const f = setup(t,{html});
  f.mode(); f.start(); f.end(); f.tick(); f.end();
  const list = f.doc.querySelector('#chapter .resourcelist');
  list.hidden = true;
  f.onSelect(el => { if (el.id === 'folder') { list.hidden = false; return true; } });
  assert.equal(f.get('review-list').children.length,1);
  assert.match(f.get('review-list').textContent,/第四章/);
  f.get('review-list').firstChild.click(); f.tick(4);
  assert.deepEqual(f.clicked,['v2','folder','t2']);
});

test('切换课程时停止旧任务并隔离队列，切回后仅恢复原模式和列表', t => {
  const f = setup(t);
  f.mode(); f.start(); f.end(); f.tick();
  f.w.location.hash='#/course2/chapter'; f.tick();
  assert.equal(f.state.paused,true);
  assert.equal(f.get('study-mode').value,'normal');
  assert.ok(f.get('review').hidden);
  f.w.location.hash='#/course1/second'; f.tick();
  assert.equal(f.get('study-mode').value,'video');
  assert.equal(f.get('review-list').children.length,2);
  assert.equal(f.state.paused,true);
});

test('存储损坏时重置为常规模式，测验列表不写入 localStorage', t => {
  const f = setup(t);
  const adapter = createDOMAdapter(f.w);
  const progress = createStudyProgress(f.w, adapter);
  progress.update({mode:'video'});
  progress.defer(adapter.rows());
  assert.equal(progress.state.pending.length,3);
  assert.equal(f.w.localStorage.length,0);
  f.w.sessionStorage.setItem(Object.keys(f.save())[0], '{bad');
  progress.load();
  assert.equal(progress.state.mode,'normal');
  assert.equal(progress.state.pending.length,0);
});

test('视频优先保留视频弹题，手动答题后从当前视频继续', t => {
  const f = setup(t);
  f.mode(); f.start();
  f.doc.body.insertAdjacentHTML('beforeend','<div id="quizLayer"><div class="ti-q-c">选一个</div><div class="ti-alist"><label>甲</label><label>乙</label></div></div>');
  f.tick();
  assert.ok(f.state.paused);
  assert.equal(f.doc.title,'【待处理】电子技术');
  assert.equal(f.get('review-list').children.length,0);
  f.doc.getElementById('quizLayer').remove();
  f.tick();
  assert.equal(f.state.paused,false);
  assert.equal(f.doc.title,'【播放中】电子技术');
});

test('待补图、播放中及已完成标签保留网站更新的标题，不叠加前缀', t => {
  const f = setup(t,{html:'<div class="resourcelist">' + row('v1','视频','active') + '</div>'});
  f.mode(); f.start();
  f.doc.title = '新课程标题';
  f.tick(2);
  assert.equal(f.doc.title,'【播放中】新课程标题');
  f.end();
  assert.equal(f.doc.title,'【已完成】新课程标题');
  const g = setup(t,{html:'<div class="resourcelist">' + row('t1','测验','active') +
    '</div><div class="testPaperShow"><div class="queContainer"><div class="ti-q-c">增益<img src="formula.png"></div><label>第1空</label><textarea></textarea></div></div>'});
  g.start();
  assert.equal(g.doc.title,'【待补图】电子技术',g.get('status').textContent);
});

test('刷新后资源时长变化不套用上一个视频时间', t => {
  const f = setup(t,{currentTime:45});
  f.mode(); f.start(); f.tick();
  const g = setup(t,{saved:f.save(),duration:180});
  g.tick(2);
  assert.equal(g.state.currentTime,0);
});

test('同页常驻的前置说明不会把下一视频误判为锁定', t => {
  const f = setup(t);
  f.doc.body.insertAdjacentHTML('beforeend','<div class="tips">请先完成上一个视频</div>');
  f.mode(); f.start(); f.end(); f.tick(3);
  assert.deepEqual(f.clicked,['v2']);
  assert.equal(f.state.paused,false);
});

const blank = (stem) => '<div class="queContainer"><div class="ti-q-c">' + stem +
  '</div><label>第1空</label><textarea></textarea></div>';
const picture = '<img src="https://figures.example.net/gain.png">';
const flush = () => new Promise(resolve => setImmediate(resolve));
function batchFixture(t, first, { autoSubmitImage=true, complete=true, papers={}, fromVideo=false, html } = {}) {
  const f = setup(t, { html, ai:{enabled:true,autoFill:true,autoSubmitImage,autoSubmitText:true,model:'deepseek-flash'} });
  const requests = [], submissions = [];
  f.w.GM_xmlhttpRequest = req => {
    const data = JSON.parse(req.data);
    requests.push(data.messages.at(-1).content);
    const content = requests.at(-1);
    const prompt = typeof content === 'string' ? content : content[0].text;
    const answers = prompt.includes('"options":') ? [1] : ['答案' + requests.length];
    req.onload({status:200,responseText: JSON.stringify({choices:[
      {finish_reason:'stop', message:{content:JSON.stringify({answers, uncertain:false})}}
    ]})});
    return {abort(){}};
  };
  const box = f.doc.createElement('main');
  f.doc.body.append(box);
  if (fromVideo) {
    f.mode(); f.start(); f.end(); f.tick(); f.end();
    f.clicked.length = 0;
  }
  f.onSelect(el => {
    const key = el.dataset.taskId;
    if (el.id.startsWith('folder')) {
      for (const list of f.doc.querySelectorAll('.resourcelist')) list.hidden = list !== el.nextElementSibling;
      return true;
    }
    box.innerHTML = '<div class="testPaperShow"><div class="testPaper-Top">练习</div>' +
      (papers[key] ?? (key==='t1' ? first : blank('后续题目' + key))) + '<button>提交试卷</button></div>';
    box.querySelector('button').onclick = () => {
      submissions.push([key,...Array.from(box.querySelectorAll('textarea'), e=>e.value)]);
      box.querySelector('.testPaper-Top').textContent = '提交时间：今天';
      if (complete) el.classList.add('complete');
    };
  });
  const file = () => new f.w.File(['image'],'q.png',{type:'image/png'});
  return Object.assign(f,{requests,submissions,box,
    async step(n=1) { while (n-- > 0) { f.tick(); await flush(); await new Promise(resolve=>setTimeout(resolve,10)); } },
    async startBatch() { f.mode('test'); f.start(); await this.step(2); },
    async waitForImages() {
      for (let i = 0; i < 20 && !f.get('image-question').disabled; i++) await this.step();
      assert.ok(f.get('image-question').disabled, f.get('log').textContent);
    },
    async selectSlot(entryIndex, key, name) {
      const picker = f.get('review-list').children[entryIndex].querySelector('input[data-slot="' + key + '"]');
      assert.ok(picker, f.get('review-list').textContent);
      Object.defineProperty(picker,'files',{configurable:true,value:[new f.w.File([name],name,{type:'image/png'})]});
      await picker.onchange(); await flush();
    },
    async upload() {
      const input = f.get('image-file');
      Object.defineProperty(input, 'files', {configurable:true,value:[file()]});
      await input.onchange();
      await flush();
    },
    async paste() {
      await f.get('chat-input').onpaste({preventDefault(){},clipboardData:{items:[{type:'image/png',getAsFile:file}]}});
      await flush();
    }
  });
}

const testAI = () => ({enabled:true,autoFill:true,autoSubmitImage:true,autoSubmitText:true,model:'deepseek-flash'});

test('已保存密钥与未勾选自动答题分开提示，其他标签页保存后点击继续会重新读取', t=>{
  const f = setup(t);
  const store = new Map();
  f.w.GM_getValue=(key,fallback)=>store.get(key)??fallback;
  f.w.GM_setValue=(key,value)=>store.set(key,value);
  f.mode('test');
  f.get('ai-key').value='test-only';
  f.get('ai-save').click(); f.start();
  assert.match(f.get('status').textContent,/勾选.*自动答题/);
  assert.doesNotMatch(f.get('status').textContent,/保存 API Key/);
  assert.deepEqual(f.clicked,[]);
  store.set('uooc-local-deepseek-v1',testAI());
  f.start();
  assert.equal(f.get('ai-enabled').checked,true);
  assert.deepEqual(f.clicked,['t1']);
  assert.doesNotMatch(f.get('log').textContent,/test-only/);
});

test('直接选测试模式从中途回到第一份测验，不依赖视频记录，停止后刷新保留模式', async t => {
  const f = batchFixture(t,blank('第一题'));
  assert.deepEqual(Array.from(f.get('study-mode').options,o=>o.text),['常规模式','视频模式','测试模式']);
  assert.equal(f.get('batch-start'),null);
  f.select(f.item('v2'));
  f.mode('test'); f.tick();
  assert.deepEqual(f.clicked,[]);
  assert.ok(f.get('review').hidden);
  f.start();
  assert.deepEqual(f.clicked,['t1']);
  assert.equal(f.get('review-list').children.length,3);
  f.get('stop').click();
  const g = setup(t,{saved:f.save(),ai:testAI()});
  assert.equal(g.get('study-mode').value,'test');
  g.tick(2);
  assert.deepEqual(g.clicked,[]);
  g.item('t1').classList.add('complete');
  g.start();
  assert.deepEqual(g.clicked,['t2']);
});

test('测试模式刷新后等待目录加载，只查未完成的测验', t => {
  const f = setup(t,{ai:testAI()});
  f.mode('test'); f.start();
  const g = setup(t,{saved:f.save(),ai:testAI(),html:''});
  g.tick(2);
  g.doc.body.insertAdjacentHTML('beforeend',markup);
  g.item('t1').classList.add('complete');
  g.tick(2);
  assert.deepEqual(g.clicked,['t2']);
  assert.equal(g.get('review-list').children.length,2);
});

test('测试模式遇到前置限制，定位到前面最早未完成的视频并停下，保留后续测验', t => {
  const f = setup(t,{ai:testAI()});
  f.item('v1').classList.add('complete');
  f.item('t1').classList.add('complete');
  f.item('t2').classList.add('complete');
  f.item('v2').insertAdjacentHTML('beforebegin',row('early','视频'));
  f.onSelect(el=>{
    if (el !== f.item('t3')) return;
    f.doc.body.insertAdjacentHTML('beforeend','<div class="toast">前面有未完成内容，无法进入这一部分</div>');
    return true;
  });
  f.mode('test'); f.start();
  f.doc.querySelector('.toast').remove();
  f.tick(5);
  assert.deepEqual(f.clicked,['t3','early']);
  assert.equal(f.doc.title,'【待视频】电子技术');
  assert.equal(f.state.paused,true);
  assert.equal(f.calls(),0);
  assert.equal(f.get('review-list').children.length,1);
  f.onSelect(null); f.item('early').classList.add('complete'); f.start();
  assert.equal(f.clicked.at(-1),'t3');
});

test('互斥折叠目录先处理第一章，确认完成后才展开第二章', t => {
  const chapter = (n) => '<li id="section'+n+'"><div class="basic" id="folder'+n+'">第'+n+'节</div>'+
    '<div class="resourcelist" hidden>'+row('v'+n,'视频')+row('t'+n,'测验')+'</div></li>';
  const f = setup(t,{ai:testAI(),html:'<ul class="rank-1">'+chapter(1)+chapter(2)+'</ul>'});
  f.onSelect(el=>{
    if (!el.id.startsWith('folder')) return;
    for (const list of f.doc.querySelectorAll('.resourcelist')) list.hidden = list !== el.nextElementSibling;
    return true;
  });
  f.mode('test'); f.start(); f.tick(6);
  assert.deepEqual(f.clicked,['folder1','t1'],f.get('log').textContent);
  assert.equal(f.get('review-list').children.length,1);
  assert.match(f.get('review-list').firstChild.textContent,/第1节/);
  f.item('t1').classList.add('complete'); f.tick(4);
  assert.deepEqual(f.clicked,['folder1','t1','folder2','t2']);
});

test('展开后续章节时提示前置限制，也会回到视频并保留已扫描的测验', t => {
  const html = '<ul class="rank-1"><li><div class="resourcelist">'+row('v1','视频')+
    row('t1','测验')+'</div></li><li id="locked"><div class="basic" id="restricted">第二章</div></li></ul>';
  const f = setup(t,{ai:testAI(),html});
  f.onSelect(el=>{
    if (el.id !== 'restricted') return;
    f.doc.body.insertAdjacentHTML('beforeend','<div class="toast">请先完成前面的视频</div>');
    return true;
  });
  f.mode('test'); f.start(); f.tick();
  assert.deepEqual(f.clicked,['t1']);
  f.item('t1').classList.add('complete'); f.tick(2);
  f.doc.querySelector('.toast').remove(); f.tick(4);
  assert.deepEqual(f.clicked,['t1','restricted','v1']);
  assert.equal(f.get('review-list').children.length,0);
  assert.equal(f.doc.title,'【待视频】电子技术');
});

test('测试模式启动后切回常规模式，取消未完成的目录扫描', t => {
  const html = '<ul class="rank-1"><li id="section"><div class="basic" id="folder">第一章</div></li></ul>';
  const f = setup(t,{ai:testAI(),html});
  f.mode('test'); f.start();
  f.mode('normal');
  f.doc.getElementById('section').insertAdjacentHTML('beforeend',markup);
  f.tick(4);
  assert.deepEqual(f.clicked,['folder']);
  assert.equal(f.calls(),0);
  assert.ok(f.get('review').hidden);
});

test('手动下一部分只展开当前位置之后的目标章节，不扫描前后无关章节', t=>{
  const section = (n,open=false)=>'<li id="s'+n+'"><div class="basic" id="folder'+n+'">章'+n+'</div>'+
    '<div class="resourcelist" '+(open?'':'hidden')+'>'+row('t'+n,'测验',open?'active':'')+'</div></li>';
  const f=setup(t,{html:'<ul class="rank-1">'+section(1)+section(2,true)+section(3)+section(4)+'</ul>'});
  f.onSelect(el=>{
    if(!el.id.startsWith('folder')) return;
    for(const list of f.doc.querySelectorAll('.resourcelist')) list.hidden=list!==el.nextElementSibling;
    return true;
  });
  f.mode('test'); f.get('next-part').click(); f.tick(5);
  assert.deepEqual(f.clicked,['folder3','t3'],f.get('log').textContent);
  assert.equal(f.calls(),0);
});

test('密钥缺失时单独提示，勾选自动答题后保存密钥立即允许启动', t=>{
  const f=setup(t);
  const store=new Map();
  f.w.GM_getValue=(key,fallback)=>store.get(key)??fallback;
  f.w.GM_setValue=(key,value)=>store.set(key,value);
  f.mode('test'); f.get('ai-enabled').click(); f.start();
  assert.match(f.get('status').textContent,/保存 API Key/);
  f.get('ai-key').value='mock-test-key'; f.get('ai-save').click();
  assert.match(f.get('status').textContent,/已就绪/);
  f.start();
  assert.deepEqual(f.clicked,['t1']);
});

test('测试模式手动下一部分跳过视频，只定位下一份测验', t => {
  const f = setup(t);
  f.select(f.item('t2')); f.mode('test'); f.get('next-part').click(); f.tick(3);
  assert.deepEqual(f.clicked,['t3']);
  assert.equal(f.calls(),0);
});

test('测试模式按待测验顺序提交，忽略已通过的项目，不回到视频流程', async t => {
  const f = batchFixture(t,blank('题一'));
  f.item('t2').classList.add('complete');
  await f.startBatch();
  await f.step(10);
  assert.deepEqual(f.clicked,['t1','t3'],f.get('log').textContent);
  assert.deepEqual(f.submissions,[['t1','答案1'],['t3','答案2']]);
  assert.ok(f.get('review').hidden);
  assert.equal(f.doc.title,'【已完成】电子技术');
});

test('先完成后续两卷，回到缺图卷复用首题答案，文件和粘贴均能续答', async t => {
  const f = batchFixture(t,blank('题一')+blank('题二'+picture)+blank('题三'+picture));
  await f.startBatch();
  assert.equal(f.box.querySelector('textarea').value,'');
  await f.waitForImages();
  assert.deepEqual(f.clicked,['t1','t2','t3','t1']);
  assert.equal(f.requests.length,3,f.get('log').textContent);
  assert.equal(f.get('image-question').value,'2');
  assert.equal(f.doc.title,'【待补图】电子技术');
  assert.deepEqual(f.submissions,[['t2','答案2'],['t3','答案3']]);
  assert.equal(f.get('review-list').querySelectorAll('.review-slot').length,2);
  await f.upload();
  assert.equal(f.requests.length,4,f.get('log').textContent);
  assert.equal(f.get('image-question').value,'3');
  assert.equal(f.requests[3][1].type,'image_url');
  await f.paste();
  await f.step(14);
  assert.deepEqual(f.clicked,['t1','t2','t3','t1'],f.get('log').textContent);
  assert.deepEqual(f.submissions,[['t2','答案2'],['t3','答案3'],['t1','答案1','答案4','答案5']]);
  assert.equal(f.requests.length,5);
  assert.equal(typeof f.requests[1],'string');
  assert.equal(f.get('input-mode').value,'text');
});

test('点击停止后，补图不会重启已取消的批量任务',async t=>{
  const f = batchFixture(t,blank('题图'+picture));
  await f.startBatch(); await f.waitForImages();
  assert.ok(f.get('image-question').disabled);
  f.get('stop').click();
  await f.paste();
  await f.step(3);
  assert.equal(f.requests.length,2);
  assert.equal(f.get('review-list').children.length,1);
  assert.equal(f.get('image-question').disabled,false);
});

test('第一章缺图，第二章交卷等待确认，完成后回到折叠的第一章补图',async t=>{
  const section = n => '<li id="s'+n+'"><div class="basic" id="folder'+n+'">章节'+n+'</div>'+
    '<div class="resourcelist" hidden>'+row('t'+n,'测验')+'</div></li>';
  const html = '<ul class="rank-1">'+section(1)+section(2)+'</ul>';
  const f = batchFixture(t,blank('见图').replace('<label>','<figure>'+picture+'</figure><label>'),{html,complete:false});
  await f.startBatch();
  assert.deepEqual(f.clicked,['folder1','t1']);
  await f.step(9);
  assert.deepEqual(f.clicked,['folder1','t1','folder2','t2']);
  assert.deepEqual(f.submissions,[['t2','答案1']]);
  assert.equal(f.get('image-question').disabled,false);
  f.item('t2').classList.add('complete');
  await f.waitForImages();
  assert.deepEqual(f.clicked.slice(-2),['folder1','t1']);
  await f.upload(); await f.step(4);
  assert.deepEqual(f.submissions,[['t2','答案1'],['t1','答案2']]);
  assert.equal(f.get('review-list').children.length,1);
  f.item('t1').classList.add('complete'); await f.step(2);
  assert.equal(f.doc.title,'【已完成】电子技术');
});

test('空回复重试后独立待核对，后续测验和缺图回访正常进行',async t=>{
  const f = batchFixture(t,blank('电路图'+picture));
  const normal = f.w.GM_xmlhttpRequest;
  f.w.GM_xmlhttpRequest = req => {
    if (f.item('t2').classList.contains('active')) {
      req.onload({status:200,responseText:JSON.stringify({choices:[{finish_reason:'stop',message:{content:''}}]})});
    } else return normal(req);
  };
  await f.startBatch(); await f.waitForImages();
  assert.deepEqual(f.clicked,['t1','t2','t3','t1']);
  assert.match(f.get('review-list').textContent,/模型回复为空/);
  assert.equal(f.get('review-list').querySelectorAll('.review-slot').length,1);
  await f.upload(); await f.step(4);
  assert.deepEqual(f.submissions.map(s=>s[0]),['t3','t1']);
  assert.equal(f.doc.title,'【待核对】电子技术');
});

test('扫描中手动继续跳过未确认试卷，保留待核对，不重复提交',async t=>{
  const f = batchFixture(t,blank('题一'),{complete:false});
  await f.startBatch(); await f.step(3);
  f.start(); await f.step(4);
  assert.deepEqual(f.clicked,['t1','t2'],f.get('log').textContent);
  assert.deepEqual(f.submissions.map(s=>s[0]),['t1','t2']);
  assert.match(f.get('review-list').textContent,/提交未确认/);
});

test('扫描提交超时后刷新再继续，不重新展开已经扫描的章节',async t=>{
  const section = n => '<li id="s'+n+'"><div class="basic" id="folder'+n+'">章节'+n+'</div>'+
    '<div class="resourcelist" hidden>'+row('t'+n,'测验')+'</div></li>';
  const html = '<ul class="rank-1">'+section(1)+section(2)+section(3)+'</ul>';
  const f = batchFixture(t,blank('题一'),{html,complete:false});
  await f.startBatch(); await f.step(4);
  f.item('t1').classList.add('complete'); await f.step(30);
  assert.deepEqual(f.clicked,['folder1','t1','folder2','t2']);
  assert.match(f.get('status').textContent,/平台未确认/);
  const g = setup(t,{html,saved:f.save(),ai:testAI()});
  g.onSelect(el=>{
    if(el.id.startsWith('folder')){ el.nextElementSibling.hidden=false; return true; }
  });
  g.start(); g.tick(3);
  assert.deepEqual(g.clicked,['folder3','t3'],g.get('log').textContent);
  assert.match(g.get('review-list').textContent,/提交未确认/);
});

test('恢复时只重开未扫完的父章节，不重开已处理的小节',async t=>{
  const section = n => '<li id="s'+n+'"><div class="basic" id="folder'+n+'">节'+n+'</div>'+
    '<div class="resourcelist" hidden>'+row('t'+n,'测验')+'</div></li>';
  const html = '<ul class="rank-1"><li id="a"><div class="basic" id="parent">章</div><ul>'+
    section(1)+section(2)+'</ul></li></ul>';
  const f = batchFixture(t,blank('题一'),{html,complete:false});
  await f.startBatch(); await f.step(26);
  assert.match(f.get('status').textContent,/平台未确认/);
  const g = setup(t,{html:html.replace('<ul>','<ul hidden>'),saved:f.save(),ai:testAI()});
  g.onSelect(el=>{
    if(el.id){ el.nextElementSibling.hidden=false; return true; }
  });
  g.start(); g.tick(4);
  assert.deepEqual(g.clicked,['parent','folder2','t2'],g.get('log').textContent);
});

test('顺序模式在首卷原地等图，补齐提交后继续，模式随刷新保留',async t=>{
  const f = batchFixture(t,blank('图'+picture));
  assert.ok(f.get('test-order').hidden);
  f.mode('test'); f.get('test-order').click(); f.start();
  await f.waitForImages(); f.start(); await f.step(4);
  assert.deepEqual(f.clicked,['t1']);
  assert.equal(f.requests.length,0);
  await f.upload(); await f.step(12);
  assert.deepEqual(f.submissions.map(s=>s[0]),['t1','t2','t3'],f.get('log').textContent);
  const g = setup(t,{saved:f.save()});
  assert.match(g.get('test-order').textContent,/顺序模式/);
  g.get('test-order').click();
  assert.match(g.get('test-order').textContent,/扫描模式/);
});

test('平台没有确认通过时保留原任务，不会重复提交或提前切卷',async t=>{
  const f = batchFixture(t,blank('题一'),{complete:false});
  await f.startBatch(); await f.step(5);
  assert.equal(f.submissions.length,1);
  assert.deepEqual(f.clicked,['t1']);
  assert.equal(f.get('review-list').children.length,3);
  f.item('t1').classList.add('complete');
  await f.step(2);
  assert.deepEqual(f.clicked,['t1','t2']);
});

test('图文自动提交未启用时，补图后等勾选再继续',async t=>{
  const f = batchFixture(t,blank('题图'+picture),{autoSubmitImage:false});
  await f.startBatch(); await f.waitForImages(); await f.upload(); await f.step();
  assert.equal(f.requests.length,2);
  assert.equal(f.get('ai-submit').checked,false);
  f.get('ai-submit').click();
  await f.step(3);
  assert.equal(f.submissions.length,3,f.get('log').textContent);
});

test('图文模式跨域读取失败后定位共用图，两小问复用一张，缺少的局部公式单独等待',async t=>{
  const options = '<div class="ti-alist"><label class="ti-a"><input type="radio" name="q">甲</label><label class="ti-a"><input type="radio" name="q">乙</label></div>';
  const f = batchFixture(t,'<div class="queContainer"><div class="ti-q-c">共用电路'+picture+'</div>' +
    '<div class="smallTest-view"><div class="ti-q-c">求增益</div><label>第1空</label><textarea></textarea></div>' +
    '<div class="smallTest-view"><div class="ti-q-c">根据公式'+picture+'选择</div>'+options+'</div></div>');
  f.w.fetch = async () => { throw new Error('CORS'); };
  f.get('input-mode').value='image'; f.get('input-mode').onchange();
  await f.startBatch(); await f.waitForImages();
  assert.equal(f.get('image-question').value,'group:1',f.get('log').textContent);
  await f.upload();
  assert.equal(f.requests.length,3,f.get('log').textContent);
  assert.equal(f.get('image-question').value,'2');
  await f.paste(); await f.step(2);
  assert.equal(f.requests[3].length,3);
  assert.equal(f.submissions.length,3,f.get('log').textContent);
});

test('待补图时网页换题，旧等待失效，禁止把补图带给下一题',async t=>{
  const f = batchFixture(t,blank('旧题'+picture));
  await f.startBatch(); await f.waitForImages();
  f.box.querySelector('.ti-q-c').textContent='新题';
  f.tick();
  assert.equal(f.get('start').disabled,false);
  assert.equal(f.get('image-question').disabled,false);
  await f.upload(); await f.step();
  assert.equal(f.requests.length,2);
  assert.equal(f.submissions.length,2);
});

test('切卷时上一份结果页仍可见，既不答旧题也不误删新测验',async t=>{
  const f = batchFixture(t,blank('旧题'));
  await f.startBatch();
  f.onSelect(()=>false);
  await f.step(5);
  assert.deepEqual(f.clicked,['t1','t2']);
  assert.equal(f.get('review-list').children.length,2);
  assert.equal(f.requests.length,1);
  assert.match(f.get('status').textContent,/等待上一份/);
});

test('模型明确提示缺图时等待补图，普通不确定回复单列为待核对',async t=>{
  for (const [reason, wait] of [['缺少电路图',true],['电阻值不明确',false]]) {
    const f = batchFixture(t,blank('见下图'));
    f.item('t2').classList.add('complete'); f.item('t3').classList.add('complete');
    const normal = f.w.GM_xmlhttpRequest;
    f.w.GM_xmlhttpRequest = req => {
      const result = {answers:[], uncertain:true, reason};
      req.onload({status:200,responseText:JSON.stringify({choices:[
        {finish_reason:'stop',message:{content:JSON.stringify(result)}}
      ]})});
    };
    await f.startBatch();
    if (wait) await f.waitForImages();
    assert.equal(f.get('image-question').disabled,wait);
    if (!wait) assert.match(f.get('review-list').textContent,/模型无法确定答案/);
    assert.deepEqual(f.submissions,[]);
    if (wait) {
      f.w.GM_xmlhttpRequest = normal;
      await f.upload(); await f.step(2);
      assert.equal(f.requests[0][1].type,'image_url');
      assert.equal(f.submissions.length,1);
    }
  }
});

test('未开启提交时拒绝批量运行，原有单项定位仍然可用',async t=>{
  const f = batchFixture(t,blank('第一题'),{fromVideo:true});
  f.get('ai-submit').click();
  await f.startBatch();
  assert.deepEqual(f.clicked,[]);
  assert.match(f.get('status').textContent,/请先勾选/);
  f.get('review-list').firstChild.click(); await f.step(3);
  assert.deepEqual(f.clicked,['t1']);
  assert.equal(f.requests.length,0);
});

test('两份试卷缺图时先交完整卷，再倒序选图，各卷只收到各自的文件', async t => {
  const f = batchFixture(t,blank('电路A'+picture),{papers:{t3:blank('电路B'+picture)}});
  await f.startBatch(); await f.waitForImages();
  assert.deepEqual(f.clicked,['t1','t2','t3','t1']);
  assert.deepEqual(f.submissions,[['t2','答案1']]);
  assert.match(f.get('review-count').textContent,/待补图.*2/);
  assert.ok(f.get('review').open);
  await f.selectSlot(1,'1','b.png');
  assert.equal(f.requests.length,1);
  assert.match(f.get('review-list').textContent,/已选/);
  assert.doesNotMatch(JSON.stringify(f.save()),/电路A|答案1|b\.png|base64/);
  await f.selectSlot(0,'1','a.png');
  await f.step(12);
  assert.deepEqual(f.submissions,[['t2','答案1'],['t1','答案2'],['t3','答案3']],f.get('log').textContent);
  assert.deepEqual(f.requests.slice(1).map(msg=>f.w.atob(msg[1].image_url.url.split(',')[1])),['a.png','b.png']);
  assert.ok(f.get('review').hidden);
  assert.equal(f.doc.title,'【已完成】电子技术');
});

test('后续试卷重开时题干已换，不发送已暂存的旧图，不套用旧答案', async t => {
  const papers = {t2:blank('条件A')+blank('原图'+picture)};
  const f = batchFixture(t,blank('电路'+picture),{papers});
  await f.startBatch(); await f.waitForImages();
  await f.selectSlot(1,'2','stale.png');
  papers.t2 = blank('条件B')+blank('新图'+picture);
  await f.upload(); await f.step(8);
  assert.ok(f.get('image-question').disabled,f.get('log').textContent);
  assert.equal(f.get('image-question').value,'2');
  assert.equal(f.submissions.length,2);
  assert.match(f.requests.at(-1),/条件B/);
  assert.ok(!JSON.stringify(f.requests).includes(f.w.btoa('stale.png')));
  await f.paste(); await f.step(3);
  assert.deepEqual(f.submissions.at(-1),['t2','答案4','答案5']);
});

test('全部试卷缺图时只扫描一轮，保持等待且刷新保存缺图编号', async t => {
  const f = batchFixture(t,blank('图A'+picture),{papers:{t2:blank('图B'+picture),t3:blank('图C'+picture)}});
  await f.startBatch(); await f.waitForImages(); await f.step(5);
  assert.deepEqual(f.clicked,['t1','t2','t3','t1']);
  assert.equal(f.requests.length,0);
  assert.equal(f.get('review-list').querySelectorAll('.review-slot').length,3);
  f.get('stop').click();
  const g = setup(t,{saved:f.save()});
  assert.match(g.get('review-count').textContent,/待补图.*3/);
  assert.equal(g.get('review-list').querySelectorAll('.review-slot').length,3);
  assert.deepEqual(g.clicked,[]);
});

test('平台要求先完成前一测验时，回到缺图卷补图，完成后再打开被锁任务', async t => {
  const f = batchFixture(t,blank('前置题'+picture));
  await f.startBatch();
  f.onSelect(el => {
    if (el !== f.item('t2')) return;
    f.doc.body.insertAdjacentHTML('beforeend','<div class="toast">请先完成上一节测验</div>');
    return true;
  });
  await f.step();
  f.doc.querySelector('.toast').remove();
  await f.waitForImages();
  assert.deepEqual(f.clicked,['t1','t2']);
  assert.deepEqual(f.submissions,[]);
  await f.upload(); await f.step(2);
  assert.equal(f.submissions[0][0],'t1');
  assert.equal(f.clicked.at(-1),'t2');
});
