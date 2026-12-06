// 没有 Chrome 的机器上，预览走系统 WebKit 助手（第二百六十六轮）。
// 这一层原来只剩「一张静态图」：rAF 不触发（窗口在屏幕外）、探针回包到不了、渲染器标签写死成软件渲染、不能点也不能连拍。
// 判据盯的是这几件事：探针带真实渲染器、页面情况照实写、动作与连拍张数传给助手、多帧算帧差、助手源码里那几处、缓存里的 Chromium。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { findChrome, cachedChromium, screenshotPage, describePage, rendererLabelOf, PROBE_SCRIPT, PROBE_PATH, webKitHelperPath } from '../src/tools/preview.js';
import { LocalTools } from '../src/tools/local.js';
import { tmpdir, write } from './helpers.js';

// ── 一张 8×8 的纯色 PNG（8 位 RGB、不隔行）：analyzePng 认得，亮度格的 64 格每格正好一个像素 ──
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(r, g, b) {
  const w = 8; const h = 8;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) { raw[o + 1 + x * 3] = r; raw[o + 2 + x * 3] = g; raw[o + 3 + x * 3] = b; }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const BLACK = png(0, 0, 0);      // 亮度格 0
const WHITE = png(255, 255, 255); // 亮度格 9
const GRAY = png(128, 128, 128);  // 亮度格 5

// ── 在假 DOM 里真跑一遍探针，拿到它回传的那份 ──
function runProbe({ canvases = 1, renderer = 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3)', webgl = true } = {}) {
  const posted = [];
  const timers = [];
  const listeners = {};
  const gl = {
    getExtension: (n) => (n === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 0x9246 } : n === 'WEBGL_lose_context' ? { loseContext() {} } : null),
    getParameter: (p) => (p === 0x9246 ? renderer : ''),
  };
  const getContext = (type) => (webgl && /webgl/i.test(type) ? gl : null);
  class FakeXHR { open(m, u) { this.url = u; } setRequestHeader() {} send(body) { posted.push({ url: this.url, body }); } }
  const sandbox = {
    window: { addEventListener: (t, f) => { (listeners[t] ||= []).push(f); } },
    document: { title: 'T', body: { innerText: 'hi' }, getElementsByTagName: (t) => ({ length: t === 'canvas' ? canvases : 3 }), createElement: () => ({ getContext }) },
    HTMLCanvasElement: function () {},
    XMLHttpRequest: FakeXHR,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    console: { error: (...a) => { posted.push({ consoleError: a.join(' ') }); } },
  };
  sandbox.HTMLCanvasElement.prototype = { getContext };
  sandbox.window.document = sandbox.document;
  vm.runInNewContext(PROBE_SCRIPT.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''), sandbox);
  for (const f of listeners.load || []) f();
  for (const t of timers.filter((x) => x.ms === 1500)) t.fn();
  const report = posted.filter((p) => p.url === PROBE_PATH).map((p) => JSON.parse(p.body)).pop() || null;
  return { report, window: sandbox.window };
}

// ── 假的 WebKit 助手：取一次页面（确认探针注入进去了）、按参数连拍写图、把参数记下来 ──
function fakeHelper(dir, { frames = [BLACK], report = null } = {}) {
  const file = path.join(dir, 'zhiqu-webkit-shot');
  const argvFile = path.join(dir, 'argv.json');
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from 'node:fs';
const a = process.argv.slice(2);
const [url, out] = a;
fs.writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(a));
(async () => {
  const res = await fetch(url);
  const html = await res.text();
  if (!/data-zhiqu-probe/.test(html)) { process.stderr.write('页面里没有探针\\n'); process.exit(4); }
  ${report ? `await fetch(new URL(${JSON.stringify(PROBE_PATH)}, url), { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(${JSON.stringify(report)}) });` : ''}
  const pngs = ${JSON.stringify(frames.map((b) => b.toString('base64')))};
  const n = Number(a[6] || 1);
  for (let i = 1; i < n; i++) fs.writeFileSync(out + '.' + i, Buffer.from(pngs[i - 1], 'base64'));
  fs.writeFileSync(out, Buffer.from(pngs[n - 1], 'base64'));
})().catch((e) => { process.stderr.write(String(e) + '\\n'); process.exit(9); });
`);
  fs.chmodSync(file, 0o755);
  return { file, argvFile };
}

const REPORT = { final: true, errors: [], rejections: [], consoleErrors: [], title: 'T', text: '', elements: 3, canvases: 1, renderer: 'Apple GPU' };

test('探针：回包里带页面里真实读到的渲染器，回传完在页面上留一个标记', () => {
  const hw = runProbe();
  assert.equal(hw.report.renderer, 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3)');
  assert.equal(hw.report.final, true);
  assert.equal(hw.window.__zhiquProbeDone, true, '没有留完成标记：WebKit 助手不知道探针回传完了');
  assert.equal(typeof hw.window.__zhiquProbe, 'object', '没有留探针标记：助手分不清「没有探针」和「探针还没回」');
  const sw = runProbe({ renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)' });
  assert.match(sw.report.renderer, /SwiftShader/);
  assert.equal(runProbe({ canvases: 0 }).report.renderer, '', '页面里没有画布就不该去建 WebGL 上下文');
  assert.equal(runProbe({ webgl: false }).report.renderer, '没有 WebGL');
});

test('页面情况：渲染器照页面里读到的写 —— 硬件就写硬件，软件才写软件', () => {
  const pixels = { share: 0.3, color: '#334455', luma: 80, grid: Array(8).fill('33333333') };
  const base = { errors: [], rejections: [], consoleErrors: [], title: 'T', text: '', elements: 3, canvases: 1, final: true };
  const hw = describePage({ ...base, renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3)' }, pixels, { renderer: '软件渲染（SwiftShader），不是这台机器的 GPU' });
  assert.match(hw, /- 渲染：硬件渲染（ANGLE \(Apple, ANGLE Metal Renderer: Apple M3\)）/);
  assert.doesNotMatch(hw, /软件渲染/, '页面里明明是硬件，却照着启动参数写成软件渲染');
  const sw = describePage({ ...base, renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)' }, pixels, { renderer: '硬件渲染（metal）' });
  assert.match(sw, /- 渲染：软件渲染（.*SwiftShader.*），不是这台机器的 GPU/);
  assert.doesNotMatch(sw, /硬件渲染/);
  // 探针没读到（没回包）才用启动参数那一句；两边都没有就不写这一行
  assert.match(describePage(base, pixels, { renderer: '硬件渲染（metal）' }), /- 渲染：硬件渲染（metal）/);
  assert.doesNotMatch(describePage(base, pixels, {}), /- 渲染：/);
  assert.equal(rendererLabelOf(''), '');
  assert.match(rendererLabelOf('没有 WebGL'), /^没有 WebGL/);
});

test('一次性路径：探针回包到了就照实写渲染器；动作和连拍张数传给助手；多帧算帧差、图只给最后一张', async () => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const { file, argvFile } = fakeHelper(tmpdir(), { frames: [BLACK, WHITE, GRAY], report: REPORT });
  const actions = [{ type: 'click', x: 10, y: 20 }, { type: 'wait', ms: 5 }];
  const shot = await screenshotPage({ root, rel: 'p.html', chrome: file, timeoutMs: 10_000, actions, frames: 3 });
  assert.ok(shot.base64, JSON.stringify(shot));
  assert.equal(shot.frames, 3);
  assert.equal(shot.delta, 6.5, '黑 0 → 白 9 → 灰 5：两对帧差 (9 + 4) / 2');
  assert.equal(shot.base64, GRAY.toString('base64'), '图只给最后一张');
  assert.equal(shot.renderer, '硬件渲染（Apple GPU）');
  assert.match(shot.page, /- 渲染：硬件渲染（Apple GPU）/);
  assert.doesNotMatch(shot.page, /软件渲染/, '又写死成软件渲染了');
  assert.match(shot.page, /- 报错：没有/);
  assert.match(shot.page, /帧差 6\.5（3 张，间隔 200ms，真实时间）。图只附最后一张。/);
  const argv = JSON.parse(fs.readFileSync(argvFile, 'utf8'));
  assert.deepEqual(JSON.parse(argv[5]), actions, '动作没有传给助手');
  assert.equal(argv[6], '3', '连拍张数没有传给助手');

  // 探针没回包：照实说没收到，不编渲染器；只拍一张就没有帧差
  const quiet = fakeHelper(tmpdir(), { frames: [WHITE] });
  const one = await screenshotPage({ root, rel: 'p.html', chrome: quiet.file, timeoutMs: 10_000 });
  assert.equal(one.frames, 1);
  assert.equal(one.delta, null);
  assert.match(one.page, /没收到页面的回传/);
  assert.doesNotMatch(one.page, /- 渲染：/);
  assert.doesNotMatch(one.page, /帧差/);
});

test('WebKit 助手源码：窗口在屏幕内且透明、加载后等探针回包、能连拍、能做动作', () => {
  const file = fileURLToPath(new URL('../src/tools/webkit-shot.swift', import.meta.url));
  const raw = fs.readFileSync(file, 'utf8');
  const code = raw.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');   // 注释里的字不算
  assert.ok(code.length > 3000, `去掉注释只剩 ${code.length} 字，扫描可能落空`);
  assert.doesNotMatch(code, /-32000/, '窗口还在屏幕外：WebKit 当它不可见，rAF 一次都不触发');
  assert.match(code, /setFrameOrigin\(NSPoint\(x: 0, y: 0\)\)/, '窗口没有放到屏幕内');
  assert.equal((code.match(/alphaValue = 0/g) || []).length, 1, '窗口没有设成透明（或设了两遍）：用户会看到它闪一下');
  assert.match(code, /__zhiquProbeDone/, '没有等探针回包就截图：模型拿不到页面的报错');
  assert.match(code, /takeSnapshot/, '没有截图');
  assert.match(code, /frames - remaining \+ 1/, '连拍的前几张没有按 out.N 写出来');
  // 最后一张（remaining == 1）才写 out：写成 remaining == frames 会把第一张就写进 out，Node 那头读到的就不是最后一张
  assert.match(code, /remaining == 1 \? out/, '最后一张没有写进 out（真跑时 3 张只拿到 2 张）');
  assert.match(code, /pointerdown/, '没有合成指针事件：点不动');
  // 页面脚本里要真的定义了这三步（只看调用处会被骗：扰动删掉定义时调用还在）
  assert.match(code, /dragStart: function/, '页面脚本里没有拖动的起点');
  assert.match(code, /dragMove: function/, '页面脚本里没有拖动的中间步');
  assert.match(code, /dragEnd: function/, '页面脚本里没有拖动的终点');
  assert.match(code, /KeyboardEvent\('keydown'/, '没有按下键');
  assert.match(code, /KeyboardEvent\('keyup'/, '没有松开键');
  assert.match(code, /JSONSerialization/, '动作 JSON 没有解析');
});

test('找浏览器：装过的优先，其次 Playwright 缓存里的 Chromium（新的优先），最后才退回系统 WebKit', () => {
  const home = tmpdir();
  const cache = path.join(home, 'Library/Caches/ms-playwright');
  const shell = (n) => path.join(cache, `chromium_headless_shell-${n}`, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell');
  for (const n of [1200, 1255]) { fs.mkdirSync(path.dirname(shell(n)), { recursive: true }); fs.writeFileSync(shell(n), ''); }
  assert.equal(findChrome({ env: {}, platform: 'darwin', homedir: () => home }), shell(1255), '缓存里有更新的却用了旧的，或者根本没去找');
  const installed = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  assert.equal(findChrome({ env: {}, platform: 'darwin', homedir: () => home, exists: (p) => p === installed || fs.existsSync(p) }), installed, '装过 Chrome 却去用缓存里的');
  const full = path.join(cache, 'chromium-1300', 'chrome-mac-arm64', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
  fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, '');
  assert.equal(cachedChromium({ platform: 'darwin', homedir: () => home }), shell(1255), 'headless shell 先于完整版');
  fs.rmSync(path.join(cache, 'chromium_headless_shell-1255'), { recursive: true, force: true });
  assert.equal(cachedChromium({ platform: 'darwin', homedir: () => home }), shell(1200));
  fs.rmSync(path.join(cache, 'chromium_headless_shell-1200'), { recursive: true, force: true });
  assert.equal(cachedChromium({ platform: 'darwin', homedir: () => home }), full, '只剩完整版（Chrome for Testing）时也认');
  // 缓存里什么都没有：退回系统 WebKit（和这一轮之前一样）
  const empty = tmpdir();
  assert.equal(findChrome({ env: {}, platform: 'darwin', homedir: () => empty, exists: (p) => p === '/usr/bin/swiftc' }), webKitHelperPath(() => empty));
  // Linux 的缓存位置不一样
  const linux = tmpdir();
  const lchrome = path.join(linux, '.cache/ms-playwright/chromium-1300/chrome-linux/chrome');
  fs.mkdirSync(path.dirname(lchrome), { recursive: true }); fs.writeFileSync(lchrome, '');
  assert.equal(cachedChromium({ platform: 'linux', homedir: () => linux }), lchrome);
  assert.equal(cachedChromium({ platform: 'win32', homedir: () => tmpdir() }), null);
});

test('本地工具：一次性路径（系统 WebKit）也能连拍和点，帧差和截图都带回来', async () => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const { file, argvFile } = fakeHelper(tmpdir(), { frames: [BLACK, WHITE] });
  const local = new LocalTools({ root });
  local.chrome = file;
  const r = await local.previewPage({ path: 'p.html', frames: 2, actions: [{ type: 'click', x: 1, y: 2 }] });
  assert.ok(!r.error, JSON.stringify(r));
  assert.match(r.content, /帧差 9（2 张/);
  assert.deepEqual(r.observed, { grid: true, frames: 2 });
  assert.ok(local.takePendingImage(), '截图没有挂上');
  const argv = JSON.parse(fs.readFileSync(argvFile, 'utf8'));
  assert.deepEqual(JSON.parse(argv[5]), [{ type: 'click', x: 1, y: 2 }]);
});
