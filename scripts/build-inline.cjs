const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'uooc-helper.user.js');
const packagePath = path.join(root, 'node_modules', 'html2canvas', 'package.json');
const libraryPath = path.join(root, 'node_modules', 'html2canvas', 'dist', 'html2canvas.min.js');
const outputDir = path.join(root, 'dist');
const outputPath = path.join(outputDir, 'uooc-helper-inline.user.js');

if (!fs.existsSync(libraryPath) || !fs.existsSync(packagePath)) {
  throw new Error('未找到 html2canvas@1.4.1，请先执行 npm install');
}
const libraryVersion = JSON.parse(fs.readFileSync(packagePath, 'utf8')).version;
if (libraryVersion !== '1.4.1') throw new Error('html2canvas 版本必须固定为 1.4.1，当前为 ' + libraryVersion);

const library = fs.readFileSync(libraryPath, 'utf8');
if (!/html2canvas 1\.4\.1/.test(library.slice(0, 300))) throw new Error('html2canvas 压缩文件版本标记不匹配');
let source = fs.readFileSync(sourcePath, 'utf8');
const requireLine = /^\/\/ @require\s+https:\/\/cdn\.jsdelivr\.net\/npm\/html2canvas@1\.4\.1\/dist\/html2canvas\.min\.js\s*\r?\n/m;
if (!requireLine.test(source)) throw new Error('主脚本缺少固定版本的 html2canvas @require 声明');
source = source.replace(requireLine, '');
const marker = '// ==/UserScript==';
const index = source.indexOf(marker);
if (index < 0) throw new Error('主脚本缺少 UserScript 元数据结尾');
const insertAt = index + marker.length;
const inline = source.slice(0, insertAt) + '\n\n/* html2canvas 1.4.1 (MIT License) - 内联版本，离线可用 */\n' +
  library.trimEnd() + '\n' + source.slice(insertAt);
if (/^\/\/ @require\s+.*html2canvas/m.test(inline)) throw new Error('内联版本仍包含 html2canvas @require');
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(outputPath, inline, 'utf8');
execFileSync(process.execPath, ['--check', outputPath], { stdio: 'inherit' });
console.log('已生成内联版本：' + path.relative(root, outputPath) + '（' + Math.round(inline.length / 1024) + ' KB）');
