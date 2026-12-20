const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createController, createDOMAdapter } = require('../uooc-helper.user.js');

test('真实目录层级：测验结束→下一小节懒加载→下一章懒加载，不被残留交卷窗挡住', () => {
  const dom = new JSDOM(`<ul class="rank-1">
    <li id="1301732602"><div class="basic chapter">5. 集成运算放大器</div><ul class="rank-2">
      <li id="574911967"><div class="basic">5.1 集成运放基本功能</div><ul><li id="3213872"><div class="basic">认识集成运放</div><div class="resourcelist"><div class="basic active complete" id="oldTest"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div></li></ul></li>
      <li id="2070325644"><div id="nextSection" class="basic"><span class="oneline">5.2 用运放组成放大电路</span></div></li></ul></li>
    <li id="1947664970"><div id="nextChapter" class="basic chapter"><span class="oneline">7. 二极管及其电路</span></div></li></ul>
    <div id="oldPaper" class="testPaperShow"><div class="testPaper-Top">提交时间：今天 得分：100</div></div>
    <div id="commitConfirmDialog" class="mpopup">测验已提交</div><video></video>`, { url: 'https://www.uooc.net.cn/home/learn/index' });
  const doc = dom.window.document, adapter = createDOMAdapter(dom.window);
  let now = 0, paused = true, ended = false, src = 'old';
  const video = doc.querySelector('video');
  for (const [name, getter] of Object.entries({ readyState: () => 4, paused: () => paused, ended: () => ended, currentSrc: () => src, currentTime: () => 0 })) Object.defineProperty(video, name, { get: getter });
  video.pause = () => { paused = true; }; video.play = () => { paused = false; return Promise.resolve(); };
  const clicks = [];
  function select(el) { doc.querySelectorAll('.basic.active').forEach((node) => node.classList.remove('active')); el.classList.add('active'); }
  doc.getElementById('nextSection').onclick = () => { clicks.push('section'); select(doc.getElementById('nextSection')); };
  doc.getElementById('nextChapter').onclick = () => { clicks.push('chapter'); select(doc.getElementById('nextChapter')); };
  const controller = createController({ ...adapter, now: () => now, report() {}, remember() {}, configure() {}, solveQuiz: async () => { throw new Error('不能读取旧弹题'); } });
  const tick = () => { now += 3000; controller.tick(); };
  controller.start(); tick(); tick();
  assert.deepEqual(clicks, ['section']);
  tick(); assert.equal(controller.isRunning(), true); // 子目录尚未加载，等待而不是跳过。
  doc.getElementById('2070325644').insertAdjacentHTML('beforeend', '<ul><li id="1713283861"><div class="basic" id="subsection"><span class="oneline">运放的基本电路特征</span></div></li></ul>');
  doc.getElementById('subsection').onclick = () => { clicks.push('subsection'); select(doc.getElementById('subsection')); };
  tick(); assert.deepEqual(clicks, ['section', 'subsection']);
  doc.getElementById('1713283861').insertAdjacentHTML('beforeend', '<div class="resourcelist"><div class="basic" id="newVideo"><i class="icon-video"></i><span class="tag-source-name">视频</span></div></div>');
  doc.getElementById('newVideo').onclick = () => {
    clicks.push('video'); select(doc.getElementById('newVideo')); src = 'new'; ended = false;
    doc.getElementById('oldPaper').hidden = true; doc.getElementById('commitConfirmDialog').hidden = true;
  };
  tick(); tick(); assert.equal(paused, false); assert.deepEqual(clicks, ['section', 'subsection', 'video']);
  ended = true; paused = true; tick(); tick(); assert.equal(clicks.at(-1), 'chapter');
  const chapterKey = adapter.rows().find((row) => row.title.includes('7.')).key;
  doc.getElementById('1301732602').remove(); // 收起/重建上一章导致兄弟序号变化。
  assert.equal(adapter.rows().find((row) => row.title.includes('7.')).key, chapterKey);
  doc.getElementById('1947664970').insertAdjacentHTML('beforeend', '<ul><li id="chapterSevenLesson"><div class="basic" id="chapterSevenTitle">二极管原理</div><div class="resourcelist"><div class="basic" id="thirdVideo"><i class="icon-video"></i><span class="tag-source-name">下一章视频</span></div></div></li></ul>');
  doc.getElementById('thirdVideo').onclick = () => { clicks.push('chapterVideo'); select(doc.getElementById('thirdVideo')); src = 'third'; ended = false; };
  tick(); tick(); assert.equal(clicks.at(-1), 'chapterVideo'); assert.equal(paused, false); assert.equal(controller.isRunning(), true);
  dom.window.close();
});

test('导航阶段跳过残留测验提示，但仍拦截登录和未完成安全验证', () => {
  const dom = new JSDOM('<div id="quizLayer">旧题</div><div id="commitConfirmDialog">旧提交窗</div>', { url: 'https://www.uooc.net.cn/home/learn/index' });
  const adapter = createDOMAdapter(dom.window);
  assert.equal(adapter.blocker(false, false, true), null);
  dom.window.document.body.insertAdjacentHTML('beforeend', '<div role="dialog">请先登录</div>');
  assert.match(adapter.blocker(false, false, true), /提示/);
  dom.window.close();
});
