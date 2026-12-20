const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createController, createDOMAdapter } = require('../uooc-helper.user.js');

function fixture() {
  let now = 0;
  let block = null;
  let context = 'course-a';
  let selected = 'a';
  const reports = [];
  const clicks = [];
  const rows = [
    { key: 'a', type: 'video', complete: false, title: '第一节' },
    { key: 'b', type: 'video', complete: false, title: '第二节' }
  ];
  const video = { readyState: 4, currentSrc: 'video-a', paused: true, ended: false, currentTime: 0,
    play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; } };
  const controller = createController({
    now: () => now, context: () => context, blocker: () => block, rows: () => rows,
    video: () => video, selected: (key) => selected === key,
    click: (key) => { clicks.push(key); selected = key; },
    configure() {}, report: (text) => reports.push(text), remember() {}
  });
  return { controller, rows, video, reports, clicks,
    advance(ms = 3000) { now += ms; controller.tick(); },
    block(value) { block = value; }, context(value) { context = value; },
    begin() { controller.start(); controller.tick(); now += 3000; controller.tick(); }
  };
}

test('视频实际结束后点击下一节，不等待可能延迟的目录完成标记', () => {
  const f = fixture(); f.begin();
  assert.equal(f.video.paused, false);
  f.video.ended = true;
  f.advance(); f.advance();
  assert.deepEqual(f.clicks, ['a', 'b']);
  assert.equal(f.rows[0].complete, false);
});

test('下一视频未加载时不会把旧播放器的ended当成新视频结束', () => {
  const f = fixture(); f.begin(); f.video.ended = true;
  f.advance(); f.advance(); f.advance(21000);
  assert.equal(f.controller.isRunning(), false);
  assert.match(f.reports.at(-1), /下一视频尚未加载/);
  assert.deepEqual(f.clicks, ['a', 'b']);
});

test('题目出现时立即暂停，题目消失后须手动恢复', () => {
  const f = fixture(); f.begin();
  f.block('检测到题目'); f.advance();
  assert.equal(f.video.paused, true);
  assert.equal(f.controller.isRunning(), false);
  f.block(null); f.advance();
  assert.equal(f.video.paused, true);
});

test('停止会取消尚未完成的章节跳转', () => {
  const f = fixture(); f.controller.start(); f.controller.tick(); f.controller.stop(); f.advance();
  assert.equal(f.video.paused, true);
  assert.deepEqual(f.clicks, ['a']);
});

test('浏览器拒绝播放时停止并提示', async () => {
  const f = fixture();
  f.video.play = () => Promise.reject(new Error('NotAllowedError'));
  f.begin(); await Promise.resolve();
  assert.equal(f.controller.isRunning(), false);
  assert.match(f.reports.at(-1), /浏览器阻止/);
});

test('手动暂停与课程路径变化都会停止任务', () => {
  const f = fixture(); f.begin(); f.video.paused = true; f.advance();
  assert.equal(f.controller.isRunning(), false);
  f.begin(); f.context('course-b'); f.advance();
  assert.equal(f.controller.isRunning(), false);
  assert.match(f.reports.at(-1), /页面已切换/);
});

test('折叠目录未展开时按间隔重试，不会快速连续点击，重试失败后停止', () => {
  const f = fixture(); f.rows.splice(0, 2, { key: 'folder', type: 'folder', complete: false, title: '章节' });
  f.controller.start(); f.controller.tick(); f.advance(500);
  assert.deepEqual(f.clicks, ['folder']);
  f.advance(3000); f.advance(3000);
  assert.deepEqual(f.clicks, ['folder']);
  f.advance(16000);
  assert.deepEqual(f.clicks, ['folder', 'folder']);
  assert.equal(f.controller.isRunning(), true);
  f.advance(11000);
  assert.deepEqual(f.clicks, ['folder', 'folder', 'folder']);
  f.advance(11000);
  assert.equal(f.controller.isRunning(), false);
  assert.match(f.reports.at(-1), /多次重试仍未加载子任务/);
});

test('目录适配：识别视频/测验/完成标记，排除隐藏目录', () => {
  const dom = new JSDOM(`<ul class="rank-1"><li class="catalogItem">
    <div class="basic chapter"><div class="oneline">第一章</div></div>
    <ul class="rank-2"><li><div class="basic"><div class="oneline">第一节</div></div>
      <div class="resourcelist">
        <div class="basic active complete"><i class="icon-video"></i><span class="tag-source-name taskpoint">视频 A</span></div>
        <div class="basic"><i class="icon-dingdanguanli"></i><span class="tag-source-name taskpoint">测验</span></div>
        <div hidden class="basic"><i class="icon-video"></i><span class="tag-source-name">隐藏视频</span></div>
      </div></li></ul></li></ul>`, { url: 'https://www.uooc.net.cn/home/learn/index' });
  const adapter = createDOMAdapter(dom.window);
  const rows = adapter.rows();
  assert.deepEqual(rows.map((row) => row.type), ['folder', 'folder', 'video', 'test']);
  assert.equal(rows[2].complete, true);
  assert.equal(adapter.selected(rows[2].key), true);
  dom.window.close();
});

test('隐藏答题层不阻挡播放，可见答题层会被检测', () => {
  const dom = new JSDOM('<div id="quizLayer" style="display:none">题目</div>');
  const adapter = createDOMAdapter(dom.window);
  assert.equal(adapter.blocker(), null);
  dom.window.document.getElementById('quizLayer').style.display = 'block';
  assert.match(adapter.blocker(), /题目/);
  dom.window.close();
});

test('旧版 Angular 视频资源类型被正确识别', () => {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic ng-scope"><span ng-if="source.type == 10">视频</span></div></div>`);
  assert.equal(createDOMAdapter(dom.window).rows()[0].type, 'video');
  dom.window.close();
});

test('用户脚本能创建控制面板并恢复合法设置', () => {
  const fs = require('node:fs');
  const dom = new JSDOM('<body></body>', { url: 'https://www.uooc.net.cn/home/learn/index', runScripts: 'outside-only' });
  dom.window.localStorage.setItem('uooc-local-playback-v1', JSON.stringify({ rate: 2, muted: true }));
  dom.window.eval(fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8'));
  const panel = dom.window.document.getElementById('uooc-local-helper').shadowRoot;
  assert.equal(panel.getElementById('rate').value, '2');
  assert.equal(panel.getElementById('muted').checked, true);
  panel.getElementById('collapse').click();
  assert.equal(panel.getElementById('body').hidden, true);
  dom.window.close();
});
