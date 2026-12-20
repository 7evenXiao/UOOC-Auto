const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { createDOMAdapter, createController } = require('../uooc-helper.user.js');

const question = (text) => `<div class="queContainer"><div class="ti-q-c">${text}</div><label class="ti-a"><input type="radio" name="${text}"><span class="ti-a-c">A. 选项一</span></label><label class="ti-a"><input type="radio" name="${text}"><span class="ti-a-c">B. 选项二</span></label></div>`;
function fixture() {
  return new JSDOM(`<div class="resourcelist"><div class="basic active"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div id="quizLayer"><div class="ti-q-c">旧的视频弹题</div><div class="ti-alist"><label>A. 旧选项</label><label>B. 旧选项二</label></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">练习</div>${question('当前第一题：输出电压不受负载影响')}${question('当前第二题：电流放大器输出电阻')}</div>`, { url: 'https://www.uooc.net.cn/home/learn/index', runScripts: 'outside-only' });
}

test('截图回归：旧视频弹题保留在页面时，提取当前试卷两题而不是旧题', () => {
  const dom = fixture(); const adapter = createDOMAdapter(dom.window);
  assert.equal(adapter.quiz(), null);
  assert.equal(adapter.blocker(true, true), null);
  const paper = adapter.currentQuestions();
  assert.equal(paper.questions.length, 2);
  assert.match(paper.questions[0].text, /当前第一题/);
  assert.match(paper.questions[1].text, /当前第二题/);
  assert.equal(paper.questions[0].options[0], '选项一');
  dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const shadow = dom.window.document.getElementById('uooc-local-helper').shadowRoot;
  shadow.getElementById('extract-paper').click();
  const text = shadow.getElementById('extracted-text').value;
  assert.match(text, /当前第一题/); assert.match(text, /当前第二题/); assert.equal(text.includes('旧的视频弹题'), false);
  dom.window.close();
});

test('隐藏旧试卷的aria-hidden、opacity及零尺寸iframe不会进入提取范围', () => {
  for (const style of ['aria-hidden="true"', 'style="opacity:0"', 'inert']) {
    const dom = fixture();
    dom.window.document.body.insertAdjacentHTML('afterbegin', `<div ${style}><div class="testPaperShow">${question('旧隐藏试卷')}</div></div>`);
    const adapter = createDOMAdapter(dom.window);
    assert.match(adapter.currentQuestions().questions[0].text, /当前第一题/);
    const frame = dom.window.document.createElement('iframe'); frame.setAttribute('width', '0'); dom.window.document.body.prepend(frame);
    frame.contentDocument.body.innerHTML = '<div class="testPaperShow">' + question('旧隐藏iframe试卷') + '</div>';
    assert.equal(adapter.currentQuestions().questions.length, 2);
    dom.window.close();
  }
});

test('多份真正可见试卷无法判定时停止，避免拿错题继续自动提交', () => {
  const dom = fixture(); dom.window.document.body.insertAdjacentHTML('beforeend', '<div class="testPaperShow">' + question('另一试卷') + '</div>');
  assert.match(createDOMAdapter(dom.window).currentQuestions().error, /多份可见试卷/);
  dom.window.close();
});

test('下一部分按钮及视频ended均调用侧栏实际文本节点，点击按父节点冒泡', () => {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active" id="v"><i class="icon-video"></i><span class="tag-source-name">视频</span></div><div class="basic" id="q"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div><video></video>`, { url: 'https://www.uooc.net.cn/home/learn/index' });
  const doc = dom.window.document, adapter = createDOMAdapter(dom.window);
  const media = { currentSrc: 'v', readyState: 4, ended: true, paused: true, currentTime: 100, duration: 100, pause() {}, play() {} };
  let clicks = 0, clickedNode = '', now = 0;
  doc.getElementById('q').onclick = (event) => { clicks++; clickedNode = event.target.className; doc.getElementById('v').classList.remove('active'); doc.getElementById('q').classList.add('active'); };
  const controller = createController({ ...adapter, video: () => media, now: () => now, report() {}, remember() {}, configure() {} });
  controller.start(); controller.tick(); now += 1500; controller.tick();
  assert.equal(clicks, 1); assert.equal(clickedNode, 'tag-source-name');
  assert.equal(doc.getElementById('v').classList.contains('complete'), false);
  controller.stop();
  doc.getElementById('q').classList.remove('active'); doc.getElementById('v').classList.add('active');
  controller.nextPart(); assert.equal(clicks, 2);
  dom.window.close();
});

test('侧栏点击遇到已失效目标时明确返回失败', () => {
  const dom = fixture(); const adapter = createDOMAdapter(dom.window);
  assert.equal(adapter.click('不存在的目录项'), false); dom.window.close();
});

test('题目切换后旧提取预览立即失效，不继续展示上一题', () => {
  const dom = fixture(); let tick;
  dom.window.setInterval = (callback) => { tick = callback; return 1; };
  dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const shadow = dom.window.document.getElementById('uooc-local-helper').shadowRoot;
  shadow.getElementById('extract-paper').click();
  assert.match(shadow.getElementById('extracted-text').value, /当前第一题/);
  dom.window.document.querySelector('.testPaperShow .ti-q-c').textContent = '新打开的试卷题目';
  tick();
  assert.match(shadow.getElementById('extracted-text').value, /题目已切换/);
  assert.equal(shadow.getElementById('extracted-text').value.includes('当前第一题'), false);
  dom.window.close();
});
