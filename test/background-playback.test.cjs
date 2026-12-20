const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createController, createBackgroundPlayback } = require('../uooc-helper.user.js');

function setup(t) {
  const { window } = new JSDOM('<div id="player"><video></video></div>');
  t.after(() => window.close());
  const video = window.document.querySelector('video');
  let now = 0, paused = true, plays = 0, block = null, enabled = true, id = 0;
  const timers = new Map();
  window.setTimeout = (fn, ms) => { timers.set(++id, { at:now + ms, fn }); return id; };
  window.clearTimeout = key => timers.delete(key);
  function advance(ms) {
    const until = now + ms;
    while (timers.size) {
      const [key, next] = [...timers].sort((a,b) => a[1].at - b[1].at)[0];
      if (next.at > until) break;
      timers.delete(key);
      now = next.at;
      next.fn();
    }
    now = until;
  }
  const fire = (target, type) => target.dispatchEvent(new window.Event(type));
  Object.defineProperties(video, { paused:{get:()=>paused}, readyState:{value:4} });
  video.play = () => { paused = false; plays++; fire(video, 'play'); return Promise.resolve(); };
  video.pause = () => { paused = true; fire(video, 'pause'); };
  const background = createBackgroundPlayback(window, () => now, () => controller.tick());
  const task = { key:'v', type:'video', title:'视频' };
  const controller = createController({
    now: () => now, video: () => video, currentTask: () => task, rows: () => [task], selected: () => true,
    blocker: () => block, configure: () => background.watch(enabled ? video : null), background,
    context: () => 'course', remember() {}, report() {}
  });
  controller.start(); controller.tick();
  return { window, video, fire, controller, timers, advance, plays: () => plays,
    silentPause: () => { paused = true; }, block: () => { block = '弹题'; },
    disable: () => { enabled = false; background.watch(null); } };
}

test('鼠标移出很久后暂停，持续尝试且重复事件不堆积', t => {
  const f = setup(t);
  f.fire(f.video.parentNode, 'mouseleave');
  f.advance(5000);
  for (let i = 0; i < 120; ++i) {
    f.video.pause(); f.video.pause();
    assert.equal(f.timers.size, 1);
    f.advance(3000);
    assert.equal(f.plays(), i + 2);
  }
  assert.ok(f.controller.isRunning());
});

test('手动暂停也会续播，漏掉 pause 事件时由轮询恢复', t => {
  const f = setup(t);
  f.fire(f.video, 'pointerdown'); f.video.pause();
  f.advance(249); assert.equal(f.plays(), 1);
  f.advance(1); assert.equal(f.plays(), 2);
  f.silentPause(); f.advance(1500); f.controller.tick();
  assert.equal(f.plays(), 3);
});

for (const sync of [false, true]) {
  test('播放受限时退避重试并恢复，抛错方式 ' + (sync ? '同步' : '异步'), async t => {
    const f = setup(t);
    const play = f.video.play;
    let tries = 0;
    f.video.play = () => {
      if (++tries === 7) return play();
      const err = new f.window.DOMException('blocked', 'NotAllowedError');
      if (sync) throw err;
      return Promise.reject(err);
    };
    f.video.pause();
    for (const delay of [250,250,500,1000,2000,3000,3000]) {
      f.advance(delay - 1);
      assert.equal(f.timers.size, 1);
      f.advance(1);
      await Promise.resolve();
    }
    assert.equal(tries, 7);
    assert.equal(f.plays(), 2);
    assert.equal(f.timers.size, 0);
  });
}

for (const reason of ['关闭续播','已恢复','弹题','停止','结束','跳转进度','媒体错误']) {
  test('取消或忽略续播：' + reason, t => {
    const f = setup(t);
    f.video.pause();
    if (reason === '关闭续播') f.disable();
    if (reason === '已恢复') f.video.play();
    if (reason === '弹题') f.block();
    if (reason === '停止') f.controller.stop();
    if (reason === '结束') Object.defineProperty(f.video,'ended',{value:true});
    if (reason === '跳转进度') Object.defineProperty(f.video,'seeking',{value:true});
    if (reason === '媒体错误') Object.defineProperty(f.video,'error',{value:{}});
    const count = f.plays();
    f.advance(5000); f.controller.tick();
    assert.equal(f.plays(), count);
    assert.equal(f.timers.size, 0);
    if (reason === '关闭续播') assert.equal(f.controller.isRunning(),false);
  });
}
