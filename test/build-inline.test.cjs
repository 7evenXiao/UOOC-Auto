const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const primary = fs.readFileSync(path.join(root, 'uooc-helper.user.js'), 'utf8');
const buildScript = path.join(root, 'scripts', 'build-inline.cjs');
const inlinePath = path.join(root, 'dist', 'uooc-helper-inline.user.js');

test('主版本使用固定版本 html2canvas @require 并允许跨域题图请求', () => {
  const header = primary.slice(0, primary.indexOf('// ==/UserScript=='));
  assert.match(header, /^\/\/ @require\s+https:\/\/cdn\.jsdelivr\.net\/npm\/html2canvas@1\.4\.1\/dist\/html2canvas\.min\.js$/m);
  assert.match(header, /^\/\/ @connect\s+\*$/m);
  assert.match(primary, /function createImageAcquirer\(/);
  assert.match(primary, /async function captureQuestionImage\(/);
});

test('内联版本去掉 html2canvas @require，内嵌同一份业务代码与 MIT 许可头', () => {
  execFileSync(process.execPath, [buildScript], { cwd: root, stdio: 'pipe' });
  const inline = fs.readFileSync(inlinePath, 'utf8');
  const header = inline.slice(0, inline.indexOf('// ==/UserScript=='));
  assert.doesNotMatch(header, /^\/\/ @require\s+.*html2canvas/m);
  assert.match(inline, /html2canvas 1\.4\.1 \(MIT License\) - 内联版本/);
  assert.match(inline, /Copyright \(c\) 2022 Niklas von Hertzen/);
  assert.match(inline, /function createImageAcquirer\(/);
  assert.match(inline, /async function captureQuestionImage\(/);
  const marker = '// ==/UserScript==';
  const primaryAfter = primary.slice(primary.indexOf(marker) + marker.length);
  assert.equal(inline.endsWith(primaryAfter), true, '内联版本的业务代码应与主版本一致');
  assert.notEqual(primary.length, inline.length);
});
