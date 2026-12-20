const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { detectImageMime, createImageAcquirer, captureQuestionImage } = require('../uooc-helper.user.js');
const script = fs.readFileSync(require.resolve('../uooc-helper.user.js'), 'utf8');

const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const arrayBuffer = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const pngDataUrl = 'data:image/png;base64,' + Buffer.from(pngBytes).toString('base64');

test('识别 PNG/JPEG/GIF/WebP 图片魔数，拒绝文本和未知内容', () => {
  assert.equal(detectImageMime(pngBytes), 'image/png');
  assert.equal(detectImageMime(jpegBytes), 'image/jpeg');
  assert.equal(detectImageMime(new Uint8Array(Buffer.from('GIF89a......'))), 'image/gif');
  assert.equal(detectImageMime(new Uint8Array(Buffer.from('RIFF0000WEBP'))), 'image/webp');
  assert.equal(detectImageMime(new Uint8Array(Buffer.from('<html>error</html>'))), '');
  assert.equal(detectImageMime(null), '');
});

test('优先页面 fetch，成功后缓存，避免重复下载', async () => {
  let fetches = 0, gmCalls = 0;
  const acquirer = createImageAcquirer({
    fetchImpl: async () => { fetches++; return { ok: true, status: 200, arrayBuffer: async () => arrayBuffer(pngBytes) }; },
    gmRequest: () => { gmCalls++; return { abort() {} }; }
  });
  const first = await acquirer.acquire('https://www.uooc.net.cn/a.png');
  const second = await acquirer.acquire('https://www.uooc.net.cn/a.png');
  assert.equal(first, pngDataUrl);
  assert.equal(second, first);
  assert.equal(fetches, 1);
  assert.equal(gmCalls, 0);
  assert.equal(acquirer.peek('https://www.uooc.net.cn/a.png'), pngDataUrl);
  assert.equal(acquirer.diagnostics().entries.at(-1).method, 'cache');
});

test('fetch 返回非图片或失败时回退 GM_xmlhttpRequest 跨域读取', async () => {
  let gmRequest = null;
  const acquirer = createImageAcquirer({
    fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => arrayBuffer(new TextEncoder().encode('<html>not an image</html>')) }),
    gmRequest: (request) => {
      gmRequest = request;
      request.onload({ status: 200, response: arrayBuffer(pngBytes) });
      return { abort() {} };
    }
  });
  const url = await acquirer.acquire('https://cdn.example.net/fig.png?token=secret');
  assert.equal(url, pngDataUrl);
  assert.equal(gmRequest.method, 'GET');
  assert.equal(gmRequest.responseType, 'arraybuffer');
  assert.equal(acquirer.diagnostics().entries.at(-1).method, 'gm');
  assert.equal(acquirer.diagnostics().entries.at(-1).url, 'https://cdn.example.net/fig.png');
});

test('图片获取失败后快速失败，不再重复轰击图床', async () => {
  let gmCalls = 0;
  const acquirer = createImageAcquirer({
    fetchImpl: async () => ({ ok: false, status: 404 }),
    gmRequest: (request) => {
      gmCalls++;
      request.onload({ status: 200, response: arrayBuffer(new TextEncoder().encode('<html>bad</html>')) });
      return { abort() {} };
    }
  });
  await assert.rejects(acquirer.acquire('https://cdn.example.net/missing.png'), /不是支持的图片/);
  assert.equal(gmCalls, 1);
  await assert.rejects(acquirer.acquire('https://cdn.example.net/missing.png'), /不是支持的图片/);
  assert.equal(gmCalls, 1);
});

test('支持 data URL 直通、Blob 读取回退、8MB 限制与取消', async () => {
  const passthrough = createImageAcquirer();
  assert.equal(await passthrough.acquire(pngDataUrl), pngDataUrl);

  const blobAcquirer = createImageAcquirer({
    fetchImpl: async () => ({ ok: true, status: 200, blob: async () => ({ type: 'image/png' }) }),
    blobReader: async () => pngDataUrl
  });
  assert.equal(await blobAcquirer.acquire('https://www.uooc.net.cn/blob.png'), pngDataUrl);

  const huge = createImageAcquirer({ maxBytes: 4, fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => arrayBuffer(pngBytes) }) });
  await assert.rejects(huge.acquire('https://www.uooc.net.cn/huge.png'), /8MB/);

  let aborted = false;
  const pending = createImageAcquirer({
    gmRequest: (request) => ({ abort() { aborted = true; } })
  });
  const controller = new AbortController();
  const promise = pending.acquire('https://cdn.example.net/slow.png', controller.signal);
  controller.abort();
  await assert.rejects(promise, /取消/);
  assert.equal(aborted, true);
});

test('fetch 超时自动结束并允许回退，不无限等待', async () => {
  const acquirer = createImageAcquirer({
    fetchImpl: () => new Promise(() => {}),
    fetchTimeoutMs: 20,
    gmRequest: (request) => {
      request.onload({ status: 200, response: arrayBuffer(pngBytes) });
      return { abort() {} };
    }
  });
  assert.equal(await acquirer.acquire('https://www.uooc.net.cn/slow.png'), pngDataUrl);
  const onlyFetch = createImageAcquirer({ fetchImpl: () => new Promise(() => {}), fetchTimeoutMs: 15 });
  await assert.rejects(onlyFetch.acquire('https://www.uooc.net.cn/slow2.png'), /超时/);
});

function captureFixture(html = '<div class="queContainer" id="q"><div class="ti-q-c">题干<img id="fig" src="https://cdn.example.net/fig.png"></div><div class="ti-alist"><label class="ti-a">甲</label><label class="ti-a">乙</label></div><div class="mpopup-bottom">正确答案:["B"]</div><button id="submit">提交</button><div id="scroller" style="overflow:auto;max-height:40px"><div style="height:200px">长内容</div></div></div>') {
  const dom = new JSDOM('<!doctype html><body>' + html + '</body>', { url: 'https://www.uooc.net.cn/home/learn/index' });
  const root = dom.window.document.getElementById('q') || dom.window.document.querySelector('.smallTest-view');
  return { dom, root, question: { root, paperQuestion: true, fingerprint: 'q1', kind: 'choice', options: ['甲', '乙'] } };
}
function fakeRenderer(onCall) {
  const canvas = { width: 800, height: 600, toDataURL: () => 'data:image/jpeg;base64,AAAA' };
  const calls = [];
  const renderer = async (target, config) => {
    calls.push({ target, config });
    if (onCall) return onCall(target, config, canvas);
    const clone = target.cloneNode(true);
    target.ownerDocument.body.append(clone);
    if (config.onclone) config.onclone(target.ownerDocument, clone);
    config.clone = clone;
    return canvas;
  };
  renderer.calls = calls;
  return renderer;
}

test('缺图时回退局部截图：内联已获取图片、展开滚动容器、排除按钮和答案区', async () => {
  const f = captureFixture();
  const renderer = fakeRenderer();
  const requested = [];
  const result = await captureQuestionImage(f.question, {
    part: 'local', html2canvas: renderer,
    readImage: async (url) => { requested.push(url); return pngDataUrl; }
  });
  assert.equal(result.ok, true);
  assert.equal(result.method, 'screenshot');
  assert.match(result.dataUrl, /^data:image\/jpeg;base64,/);
  assert.deepEqual(requested, ['https://cdn.example.net/fig.png']);
  assert.equal(renderer.calls.length, 1);
  assert.equal(renderer.calls[0].target, f.root);
  const config = renderer.calls[0].config;
  assert.equal(config.ignoreElements(f.dom.window.document.getElementById('submit')), true);
  assert.equal(config.ignoreElements(f.dom.window.document.querySelector('.mpopup-bottom')), true);
  const clone = config.clone;
  const clonedImage = clone.querySelector('img');
  assert.equal(clonedImage.getAttribute('src'), pngDataUrl);
  const scroller = clone.querySelector('#scroller');
  assert.equal(scroller.style.overflowY, 'visible');
  assert.equal(scroller.style.maxHeight, 'none');
  assert.equal(scroller.style.height, 'auto');
  f.dom.window.close();
});

test('截图完整性闸门：任一必需图片读取失败时绝不生成或返回截图', async () => {
  const f = captureFixture();
  let called = 0;
  const result = await captureQuestionImage(f.question, {
    part: 'local', html2canvas: async () => { called++; return { width: 10, height: 10, toDataURL: () => 'data:image/jpeg;base64,AAAA' }; },
    readImage: async () => { throw new Error('跨域失败'); }
  });
  assert.deepEqual(result, { ok: false, reason: 'image-unavailable' });
  assert.equal(called, 0);
  f.dom.window.close();
});

test('截图组件缺失、超时、空白图都会安全失败', async () => {
  const f = captureFixture('<div class="queContainer" id="q"><div class="ti-q-c">无外部图片的公式 <svg><text>U=IR</text></svg></div></div>');
  const noRenderer = await captureQuestionImage(f.question, { part: 'local', readImage: async () => pngDataUrl });
  assert.deepEqual(noRenderer, { ok: false, reason: 'missing-html2canvas' });
  const timeout = await captureQuestionImage(f.question, { part: 'local', html2canvas: () => new Promise(() => {}), readImage: async () => pngDataUrl, timeoutMs: 15 });
  assert.deepEqual(timeout, { ok: false, reason: 'timeout' });
  const blankCanvas = {
    width: 100, height: 100,
    getContext: () => ({ getImageData: () => ({ data: [255, 255, 255, 255] }) }),
    toDataURL: () => 'data:image/jpeg;base64,AAAA'
  };
  const blank = await captureQuestionImage(f.question, { part: 'local', html2canvas: async () => blankCanvas, readImage: async () => pngDataUrl });
  assert.deepEqual(blank, { ok: false, reason: 'blank' });
  f.dom.window.close();
});

test('面板集成：SVG 公式题自动截图后随视觉请求发送，不再等待人工补图', async (t) => {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active" id="testA"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">练习</div><div class="queContainer"><div class="queItems-type">填空题</div>
    <div class="ti-q-c">运放公式 <svg><text>U=IR</text></svg></div><label>第1空</label><textarea></textarea></div><button>提交试卷</button></div>`,
    { url: 'https://www.uooc.net.cn/home/learn/index#/course/auto-capture', runScripts: 'outside-only' });
  const { window } = dom; t.after(() => window.close());
  const doc = window.document;
  window.setInterval = () => 1;
  const nativeTimer = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms) => nativeTimer(fn, ms <= 500 ? 0 : ms);
  window.localStorage.setItem('uooc-local-playback-v1', JSON.stringify({ inputMode: 'image' }));
  const config = { enabled: true, autoFill: true, autoSubmit: false, autoSubmitImage: false, autoSubmitText: false, autoCapture: true, model: 'deepseek-flash' };
  window.GM_getValue = (key) => key.endsWith('-key') ? 'mock' : config;
  window.GM_setValue = () => {};
  const modelRequests = [];
  window.GM_xmlhttpRequest = (request) => {
    modelRequests.push(request);
    const body = JSON.parse(request.data);
    const content = body.messages.at(-1).content;
    assert.equal(Array.isArray(content), true);
    assert.equal(content[1].type, 'image_url');
    request.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"answers":["10"],"uncertain":false}' } }] }) });
    return { abort() {} };
  };
  let captured = null;
  const fakeCanvas = { width: 640, height: 320, toDataURL: () => 'data:image/jpeg;base64,QUFBQQ==' };
  window.html2canvas = async (target, options) => {
    captured = { target, options };
    const clone = target.cloneNode(true); doc.body.append(clone);
    options.onclone?.(doc, clone);
    return fakeCanvas;
  };
  window.eval(script);
  const panel = doc.getElementById('uooc-local-helper').shadowRoot;
  panel.getElementById('start').click();
  for (let i = 0; i < 30 && !doc.querySelector('textarea').value; i++) await new Promise((resolve) => nativeTimer(resolve, 5));
  assert.equal(doc.querySelector('textarea').value, '10', panel.getElementById('status').textContent + ' ' + panel.getElementById('log').textContent);
  assert.equal(modelRequests.length, 1);
  assert.equal(captured.target.classList.contains('queContainer'), true);
  assert.match(panel.getElementById('log').textContent, /已自动生成题目截图/);
  panel.getElementById('stop').click();
});

test('“同上图”引用题：第二题自动复用第一题题图作为上下文发送给模型', async (t) => {
  const dom = new JSDOM(`<div class="resourcelist"><div class="basic active" id="testA"><i class="icon-dingdanguanli"></i><span class="tag-source-name">测验</span></div></div>
    <div class="testPaperShow"><div class="testPaper-Top">练习</div>
      <div class="queContainer"><div class="queItems-type">填空题</div><div class="ti-q-c">已知电路及参数如图 <img src="https://cdn.example.net/circuit.png"></div>
        ${Array.from({ length: 7 }, () => '<label>空</label><textarea></textarea>').join('')}</div>
      <div class="queContainer"><div class="queItems-type">填空题</div><div class="ti-q-c">电路及参数同上图，求转移电导和电压放大倍数</div>
        ${Array.from({ length: 3 }, () => '<label>空</label><textarea></textarea>').join('')}</div>
      <button>提交试卷</button></div>`,
    { url: 'https://www.uooc.net.cn/home/learn/index#/course/reference-image', runScripts: 'outside-only' });
  const { window } = dom; t.after(() => window.close());
  const doc = window.document;
  window.setInterval = () => 1;
  const nativeTimer = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms) => nativeTimer(fn, ms <= 500 ? 0 : ms);
  window.localStorage.setItem('uooc-local-playback-v1', JSON.stringify({ inputMode: 'image' }));
  const config = { enabled: true, autoFill: true, autoSubmit: false, autoSubmitImage: false, autoSubmitText: false, autoCapture: true, model: 'deepseek-flash' };
  window.GM_getValue = (key) => key.endsWith('-key') ? 'mock' : config;
  window.GM_setValue = () => {};
  const modelRequests = [];
  window.GM_xmlhttpRequest = (request) => {
    if (request.method === 'GET' && /circuit\.png$/.test(request.url || '')) {
      const bytes = new window.Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
      request.onload({ status: 200, response: bytes.buffer });
      return { abort() {} };
    }
    modelRequests.push(request);
    const body = JSON.parse(request.data);
    const content = body.messages.at(-1).content;
    assert.equal(Array.isArray(content), true);
    assert.equal(content[1].type, 'image_url');
    const answers = modelRequests.length === 1 ? ['1', '2', '3', '4', '5', '6', '7'] : ['8', '9', '10'];
    request.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answers, uncertain: false }) } }] }) });
    return { abort() {} };
  };
  window.eval(script);
  const panel = doc.getElementById('uooc-local-helper').shadowRoot;
  panel.getElementById('start').click();
  const fields = Array.from(doc.querySelectorAll('textarea'));
  for (let i = 0; i < 50 && fields.some((field) => !field.value); i++) await new Promise((resolve) => nativeTimer(resolve, 5));
  assert.equal(modelRequests.length, 2, panel.getElementById('status').textContent + ' ' + panel.getElementById('log').textContent);
  assert.deepEqual(fields.map((field) => field.value), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  assert.equal(JSON.parse(modelRequests[1].data).messages.at(-1).content[1].image_url.url, pngDataUrl);
  assert.match(panel.getElementById('log').textContent, /当前题引用了上一题题图，复用 1 张图片作为上下文/);
  panel.getElementById('stop').click();
});

test('截图目标只取当前题目区域：视频弹题取问题视图，共用题图取共用容器', async () => {
  const dom = new JSDOM('<!doctype html><body><div id="quizLayer" class="mpopup"><div class="smallTest-view"><div class="ti-q-c">弹题 <svg></svg></div></div><button>确定</button></div><div class="queContainer" id="group"><div class="ti-q-c">共用题干</div></div></body>', { url: 'https://www.uooc.net.cn/home/learn/index' });
  const doc = dom.window.document;
  const canvas = { width: 100, height: 80, toDataURL: () => 'data:image/jpeg;base64,AAAA' };
  let seen = null;
  const renderer = async (target) => { seen = target; return canvas; };
  const quizQuestion = { root: doc.getElementById('quizLayer'), fingerprint: 'quiz1' };
  assert.equal((await captureQuestionImage(quizQuestion, { html2canvas: renderer, readImage: async () => pngDataUrl })).ok, true);
  assert.equal(seen.className, 'smallTest-view');
  const shared = { root: doc.querySelector('.queContainer'), paperQuestion: true, sharedContext: { root: doc.getElementById('group') }, fingerprint: 'paper1' };
  assert.equal((await captureQuestionImage(shared, { part: 'shared', html2canvas: renderer, readImage: async () => pngDataUrl })).ok, true);
  assert.equal(seen, doc.getElementById('group'));
  dom.window.close();
});
