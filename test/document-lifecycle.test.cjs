const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createDOMAdapter } = require('../uooc-helper.user.js');

function fixture(t, { frame = false, fields = '<label>第1空：</label><textarea></textarea>' } = {}) {
  const dom = new JSDOM(frame ? '<iframe></iframe>' : '', { url: 'https://www.uooc.net.cn/home/learn/index#/current' });
  t.after(() => dom.window.close());
  const document = frame ? dom.window.document.querySelector('iframe').contentDocument : dom.window.document;
  document.body.innerHTML = `<div class="testPaperShow"><div class="queContainer"><div class="queItems-type">填空题</div><div class="ti-q-c">计算输出电压。</div>${fields}</div></div>`;
  return { dom, document, adapter: createDOMAdapter(dom.window) };
}

for (const [tag, fields, answer] of [
  ['TEXTAREA', '<textarea></textarea>', '10'],
  ['INPUT', '<input type="text">', '20'],
  ['SELECT', '<select><option value="">请选择</option><option value="1">大</option><option value="2">小</option></select>', '小']
]) {
  test(`复现${tag}旧控件仍isConnected但defaultView为null，清理跳过且不改写旧文档`, (t) => {
    const f = fixture(t, { fields }); const paper = f.adapter.paper();
    f.adapter.fillPaperQuestion(paper, 0, [answer]);
    const field = f.document.querySelector(tag); const before = field.value;
    const old = f.dom.window.document.implementation.createHTMLDocument('旧题缓存');
    old.body.appendChild(old.adoptNode(field));
    assert.equal(field.isConnected, true); assert.equal(field.ownerDocument.defaultView, null);
    f.dom.window.location.hash = '#/next';
    assert.doesNotThrow(() => f.adapter.clearStaleAnswers());
    assert.equal(field.value, before);
    assert.doesNotThrow(() => f.adapter.clearStaleAnswers());
  });
}

test('移除iframe后不再对旧题执行清理，后续主页面仍可正常作答', (t) => {
  const f = fixture(t, { frame: true }); const paper = f.adapter.paper();
  f.adapter.fillPaperQuestion(paper, 0, ['旧答案']);
  const field = f.document.querySelector('textarea');
  f.dom.window.document.querySelector('iframe').remove();
  f.dom.window.location.hash = '#/next';
  f.dom.window.document.body.innerHTML = '<div class="testPaperShow"><div class="queContainer"><div class="ti-q-c">新题</div><label>第1空：</label><textarea></textarea></div></div>';
  assert.doesNotThrow(() => f.adapter.clearStaleAnswers());
  assert.equal(field.value, '旧答案');
  const next = f.adapter.paper(); f.adapter.fillPaperQuestion(next, 0, ['新答案']); f.adapter.verifyPaper(next, [['新答案']]);
});

test('输入事件使题目文档失效时停止后续填写，给出可读的页面切换提示', (t) => {
  const f = fixture(t, { fields: '<textarea></textarea><textarea></textarea>' }); const paper = f.adapter.paper();
  const first = f.document.querySelector('textarea'); let changes = 0;
  const old = f.dom.window.document.implementation.createHTMLDocument('旧题缓存');
  first.addEventListener('input', () => { old.body.appendChild(old.adoptNode(first)); });
  first.addEventListener('change', () => { changes++; });
  assert.throws(() => f.adapter.fillPaperQuestion(paper, 0, ['10', '20']), /所属页面.*失效/);
  assert.equal(changes, 0);
  assert.equal(f.document.querySelector('textarea').value, '');
});

test('可见性和诊断忽略没有窗口的iframe文档，不访问空defaultView', (t) => {
  const f = fixture(t, { frame: true }); const frame = f.dom.window.document.querySelector('iframe');
  const cached = f.dom.window.document.implementation.createHTMLDocument('缓存试卷');
  cached.body.innerHTML = f.document.body.innerHTML;
  Object.defineProperty(frame, 'contentDocument', { get: () => cached });
  assert.doesNotThrow(() => f.adapter.paper());
  assert.equal(f.adapter.paper(), null);
  assert.doesNotThrow(() => f.adapter.diagnostics());
});

test('当前同源iframe仍能使用其原生setter填写并清理新一题残留', (t) => {
  const f = fixture(t, { frame: true }); const paper = f.adapter.paper();
  const field = f.document.querySelector('textarea'); let events = 0;
  field.addEventListener('change', (event) => { assert.equal(event instanceof f.document.defaultView.Event, true); events++; });
  f.adapter.fillPaperQuestion(paper, 0, ['10']); f.adapter.verifyPaper(paper, [['10']]);
  f.dom.window.location.hash = '#/next'; f.adapter.clearStaleAnswers();
  assert.equal(field.value, ''); assert.equal(events, 2);
});
