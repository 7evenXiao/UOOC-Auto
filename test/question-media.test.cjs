const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { createDOMAdapter } = require('../uooc-helper.user.js');

function setup(extra = '') {
  const dom = new JSDOM(`<div class="testPaperShow"><div class="queContainer"><div class="queItems-type">填空题</div><div class="ti-q-c">1+1等于（ ）</div><label>第1空：</label><textarea class="ue-container1"></textarea>${extra}</div></div>`, { url: 'https://www.uooc.net.cn/home/learn/index' });
  return { dom, adapter: createDOMAdapter(dom.window) };
}

test('纯文字填空题的编辑器工具栏、图片图标、iframe和额外编辑容器不误判为题干媒体', () => {
  const f = setup('<div role="toolbar"><img alt="工具图标"><svg></svg></div><iframe hidden></iframe><div contenteditable="true" hidden></div>');
  const paper = f.adapter.paper();
  assert.equal(paper.error, undefined); assert.equal(paper.questions[0].blankCount, 1);
  f.adapter.fillPaperQuestion(paper, 0, ['2']); f.adapter.verifyPaper(paper, [['2']]);
  assert.equal(f.dom.window.document.querySelector('textarea').value, '2');
  f.dom.window.close();
});

test('答题区可见svg和iframe不使已识别原生文本框被拒绝', () => {
  const f = setup('<svg aria-label="编辑图标"></svg><iframe title="编辑器附加区"></iframe>');
  assert.equal(f.adapter.paper().questions[0].kind, 'blank');
  const nodes = f.adapter.diagnostics().candidates[0].mediaNodes;
  assert.ok(nodes.every((node) => node.inQuestion === false));
  f.dom.window.close();
});

test('隐藏题干图片不影响文字提取，可见题干图片才会明确提示IMG', () => {
  const f = setup(); const doc = f.dom.window.document;
  doc.querySelector('.ti-q-c').insertAdjacentHTML('beforeend', '<img hidden id="formula">');
  assert.equal(f.adapter.paper().questions[0].kind, 'blank');
  doc.getElementById('formula').hidden = false;
  assert.match(f.adapter.paper().error, /题干内.*IMG/);
  f.dom.window.close();
});

test('文本中的数学运算符和上下标不被当成图片', () => {
  const f = setup();
  f.dom.window.document.querySelector('.ti-q-c').innerHTML = '若 I=U/R，U=10mV，R=100Ω，I<sub>in</sub>=（ ）mA。';
  assert.equal(f.adapter.paper().questions[0].kind, 'blank');
  f.dom.window.close();
});

test('题干公式图片有alt或LaTeX时恢复关键参数，五个输入框仍独立识别', () => {
  const f = setup(); const doc = f.dom.window.document;
  doc.querySelector('.ti-q-c').innerHTML = '运放采用±12V供电，且<img alt="V_{OL}=-10V, V_{OH}=10V">，开环增益<img data-latex="10^{5}">。在下面五个空中填写输出电压。';
  doc.querySelector('.queContainer').insertAdjacentHTML('beforeend', '<label>第2空：</label><textarea></textarea><label>第3空：</label><textarea></textarea><label>第4空：</label><textarea></textarea><label>第5空：</label><textarea></textarea>');
  const paper = f.adapter.paper();
  assert.equal(paper.error, undefined); assert.equal(paper.questions[0].blankCount, 5);
  assert.match(paper.questions[0].text, /V_\{OL\}=-10V/); assert.match(paper.questions[0].text, /V_\{OH\}=10V/); assert.match(paper.questions[0].text, /10\^\{5\}/);
  f.adapter.fillPaperQuestion(paper, 0, ['-5', '8', '9', '10', '10']);
  f.adapter.verifyPaper(paper, [['-5', '8', '9', '10', '10']]);
  f.dom.window.close();
});

test('HTML上标下标保留数学结构，不把10的5次方变成105', () => {
  const f = setup(); f.dom.window.document.querySelector('.ti-q-c').innerHTML = 'V<sub>OL</sub>=-10V，增益10<sup>5</sup>。';
  const text = f.adapter.paper().questions[0].text;
  assert.match(text, /V_\(OL\)=-10V/); assert.match(text, /10\^\(5\)/);
  f.dom.window.close();
});

test('公式图没有可用文字时仍阻止作答，不把图片文件名当公式', () => {
  for (const alt of ['', '公式', 'image.png', '电路图1']) {
    const f = setup(); const img = f.dom.window.document.createElement('img'); img.alt = alt;
    f.dom.window.document.querySelector('.ti-q-c').append(img);
    assert.match(f.adapter.paper().error, /IMG/);
    f.dom.window.close();
  }
});
