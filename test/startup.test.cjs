const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const script = fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8');

test('交付脚本不含令编辑器卡顿的超长行', () => {
  const longest = script.split(/\r?\n/).reduce((max, line) => Math.max(max, line.length), 0);
  assert.ok(longest <= 4096, `最长行 ${longest} 字符`);
});

function fixture(t) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://www.uooc.net.cn/home/learn/index', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  return dom.window;
}

test('页面含 module.exports 时，油猴面板仍然启动', (t) => {
  const window = fixture(t);
  const original = {};
  window.module = { exports: original };
  window.setInterval = () => 0;
  window.eval(script);
  const header = script.slice(0, script.indexOf('// ==/UserScript=='));
  assert.match(header, /^\/\/ @require\s+https:\/\/cdn\.jsdelivr\.net\/npm\/html2canvas@1\.4\.1\/dist\/html2canvas\.min\.js$/m);
  assert.match(header, /^\/\/ @connect\s+\*$/m);
  assert.equal(window.module.exports, original);
  assert.match(window.document.querySelector('#uooc-local-helper').shadowRoot.querySelector('header').textContent, /UOOC 助手 v/);
});

test('脚本从 body 尚未创建时启动，会等 DOM 就绪后挂载一次', (t) => {
  const window = fixture(t);
  const { document } = window;
  document.body.remove();
  window.setInterval = () => 0;
  window.eval(script);
  assert.equal(document.querySelector('#uooc-local-helper'), null);
  document.documentElement.append(document.createElement('body'));
  document.dispatchEvent(new window.Event('DOMContentLoaded'));
  document.dispatchEvent(new window.Event('DOMContentLoaded'));
  assert.equal(document.querySelectorAll('#uooc-local-helper').length, 1);
});

test('UOOC 重建 body 后重新挂载原面板，保留已初始化的按钮', (t) => {
  const window = fixture(t);
  const { document } = window;
  let tick;
  window.setInterval = (callback) => { tick = callback; return 1; };
  window.eval(script);
  const original = document.querySelector('#uooc-local-helper');
  document.body.replaceWith(document.createElement('body'));
  assert.equal(document.querySelector('#uooc-local-helper'), null);
  tick();
  assert.equal(document.querySelector('#uooc-local-helper'), original);
  const collapse = original.shadowRoot.getElementById('collapse');
  collapse.click();
  assert.equal(collapse.getAttribute('aria-expanded'), 'false');
});

test('面板初始化失败时在页面显示具体错误', (t) => {
  const window = fixture(t);
  const { document } = window;
  window.console.error = () => {};
  window.HTMLElement.prototype.attachShadow = () => { throw new Error('测试初始化失败'); };
  assert.doesNotThrow(() => window.eval(script));
  assert.match(document.querySelector('#uooc-local-helper').textContent, /初始化失败：测试初始化失败/);
});
