// 页面预览截图（第一百三十四轮）：模型写完 HTML，自己看一眼渲染出来是什么样。
//
// 为什么不放进沙箱跑 Chrome：macOS 的 Seatbelt 只放 6 个 mach 服务（没有 WindowServer / CoreText /
// cfprefsd / LaunchServices），家目录整个读不到；Linux 的 bwrap 又带 --disable-userns，Chrome 的
// 渲染进程建不了自己的命名空间。放开这些就等于把沙箱拆了（见 docs/notes/code-workspace.md）。
//
// 所以这一层跑在**宿主进程**里：命令行自己起一个只监听 127.0.0.1 的静态服务，再叫宿主机的无头
// Chrome 截图。页面里的脚本是在一个没有任何登录态的临时 profile 里跑的，跑完就删。
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { connectCdp } from './cdp.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
};

const CHROME_PATHS = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Arc.app/Contents/MacOS/Arc'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
};

const WEBKIT_NAME = 'zhiqu-webkit-shot';
const webKitSource = () => fileURLToPath(new URL('./webkit-shot.swift', import.meta.url));

/** 系统 WebKit 截图程序的缓存位置。源码变了（戳对不上）就重新编译。 */
export function webKitHelperPath(homedir = os.homedir) {
  return path.join(homedir(), '.zhiqu', 'preview', WEBKIT_NAME);
}

function webKitStamp(dest) { return `${dest}.stamp`; }

/**
 * 没有 Chrome.app 时，macOS 用系统自带的 WebKit（Safari 那个引擎）。要有 swiftc，第一次编译后缓存。
 * 返回缓存路径；还没编译也返回（真正截图时再编）。swiftc 和缓存都没有则返回 null。
 */
export function findWebKitHelper({ platform = process.platform, exists = fs.existsSync, homedir = os.homedir } = {}) {
  if (platform !== 'darwin') return null;
  const dest = webKitHelperPath(homedir);
  if (exists(dest) || exists('/usr/bin/swiftc')) return dest;
  return null;
}

const PLAYWRIGHT_CACHE = { darwin: 'Library/Caches/ms-playwright', linux: '.cache/ms-playwright', win32: 'AppData/Local/ms-playwright' };
const CACHED_TAILS = {
  headless: ['chrome-headless-shell-mac-arm64/chrome-headless-shell', 'chrome-headless-shell-mac/chrome-headless-shell',
    'chrome-headless-shell-linux/chrome-headless-shell', 'chrome-headless-shell-win64/chrome-headless-shell.exe'],
  full: ['chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-linux/chrome', 'chrome-win/chrome.exe'],
};

/**
 * Playwright 缓存里的 Chromium（别的工具装的）：有就走 Chrome 那条路（能点、能连拍、留着同一个浏览器）。
 * 目录里的版本号会变，所以按目录名里的数字从新到旧找。找不到返回 null。
 */
export function cachedChromium({ platform = process.platform, exists = fs.existsSync, homedir = os.homedir, readdir = fs.readdirSync } = {}) {
  const base = PLAYWRIGHT_CACHE[platform];
  if (!base) return null;
  const root = path.join(homedir(), base);
  let entries;
  try { entries = readdir(root); } catch { return null; }
  const build = (name) => parseInt(String(name).replace(/\D+/g, ''), 10) || 0;
  for (const [re, tails] of [[/^chromium_headless_shell-\d/, CACHED_TAILS.headless], [/^chromium-\d/, CACHED_TAILS.full]]) {
    const dirs = entries.filter((e) => re.test(e)).sort((a, b) => build(b) - build(a));
    for (const dir of dirs) {
      for (const tail of tails) { const p = path.join(root, dir, tail); if (exists(p)) return p; }
    }
  }
  return null;
}

/** 宿主机的浏览器：`ZHIQU_CHROME` 指哪用哪，否则找常见安装位置；再没有就找 Playwright 缓存里的 Chromium；都没有时，macOS 退回系统 WebKit。找不到返回 null。 */
export function findChrome({ env = process.env, platform = process.platform, exists = fs.existsSync, homedir = os.homedir, readdir = fs.readdirSync } = {}) {
  const custom = env.ZHIQU_CHROME;
  if (custom && exists(custom)) return custom;
  for (const p of CHROME_PATHS[platform] || []) if (exists(p)) return p;
  const cached = cachedChromium({ platform, exists, homedir, readdir });
  if (cached) return cached;
  return findWebKitHelper({ platform, exists, homedir });
}

export function isWebKitHelper(chrome) {
  return path.basename(String(chrome || '')) === WEBKIT_NAME;
}

/** 编译系统 WebKit 截图程序。成功返回路径。 */
export function compileWebKitHelper(dest = webKitHelperPath(), { exists = fs.existsSync, spawnCompiler = spawnSync } = {}) {
  if (!exists('/usr/bin/swiftc')) return null;
  const src = webKitSource();
  if (!exists(src)) return null;
  const hash = crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex');
  const stamp = webKitStamp(dest);
  if (exists(dest) && exists(stamp)) {
    try { if (fs.readFileSync(stamp, 'utf8') === hash) return dest; } catch { /* 重新编译 */ }
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = spawnCompiler('/usr/bin/swiftc', ['-O', '-framework', 'AppKit', '-framework', 'WebKit', '-o', dest, src], { stdio: 'ignore', timeout: 120_000 });
  if (!r || r.status !== 0 || !exists(dest)) return null;
  fs.writeFileSync(stamp, hash);
  return dest;
}

export const previewPath = rel => String(rel || '').split(/[?#]/,1)[0];
const inside = (root, p) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// ── 页面情况的文字版（第一百六十八轮，docs/agent-efficiency-plan.md 第 3 步）──
// 原来 preview_page 只给一张图：报错、白屏只能靠模型看图猜；目标核对员只读文字，图看不到，
// 用户那段会话里模型为了给核对员凑「文字证据」专门写了回传报告的服务器和自检页。
// 现在静态服务给 html 注入一小段探针：收报错、未处理的 Promise 拒绝、console.error、标题、可见文字，
// 加载完回传到同一个服务。用同步请求是保险：截完图浏览器就退；异步的在本机 Chrome 上量过也送得到（第一百六十八轮扰动），慢页面上没量过。像素情况从截图本身算（WebGL 的画布页面里读不到）。
export const PROBE_PATH = '/__zhiqu_probe';
// 整段是一行（.replace 去掉换行）：插在 <head> 那一行里，页面报错的行号和磁盘上的文件对得上（第一百六十八轮真跑时 bad.html 第 2 行报成了第 12 行）
export const PROBE_SCRIPT = `<script data-zhiqu-probe>(function(){var R={errors:[],rejections:[],consoleErrors:[]};
try{window.__zhiquProbe=R;}catch(e){}
function push(a,v){if(a.length<10)a.push(String(v).slice(0,300));}
function gpuName(){try{var c=document.createElement('canvas');var g=c.getContext('webgl2')||c.getContext('webgl');if(!g)return '没有 WebGL';
var e=g.getExtension('WEBGL_debug_renderer_info');var n=String((e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):g.getParameter(g.RENDERER))||'');
var l=g.getExtension('WEBGL_lose_context');if(l)l.loseContext();return n||'WebGL（读不到渲染器名）';}catch(e){return '没有 WebGL';}}
function send(fin){try{R.final=fin;R.title=document.title;var b=document.body;R.text=b?(b.innerText||'').replace(/\\s+/g,' ').trim().slice(0,300):'';
R.elements=document.getElementsByTagName('*').length;R.canvases=document.getElementsByTagName('canvas').length;
R.renderer=R.canvases?gpuName():'';
var x=new XMLHttpRequest();x.open('POST','${PROBE_PATH}',false);x.setRequestHeader('Content-Type','text/plain');x.send(JSON.stringify(R));}catch(e){}
try{window.__zhiquProbeDone=true;}catch(e){}}
window.addEventListener('error',function(e){var t=e.target;if(t&&t!==window&&(t.src||t.href)){push(R.errors,'资源加载失败：'+String(t.src||t.href).replace(location.origin,''));return;}
push(R.errors,String(e.message||e.error)+(e.filename?' ('+String(e.filename).replace(location.origin,'')+':'+e.lineno+')':''));},true);
window.addEventListener('unhandledrejection',function(e){var r=e.reason;push(R.rejections,r&&r.message?r.message:r);});
var ce=console.error;console.error=function(){try{push(R.consoleErrors,Array.prototype.map.call(arguments,String).join(' '));}catch(e){}return ce.apply(console,arguments);};
try{var gp=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(t){var c=gp.apply(this,arguments);if(c&&/webgl/i.test(String(t))&&!c.__zhiqu){c.__zhiqu=1;var cs=c.compileShader.bind(c);c.compileShader=function(sh){cs(sh);try{if(!c.getShaderParameter(sh,c.COMPILE_STATUS))push(R.errors,'着色器编译失败：'+(c.getShaderInfoLog(sh)||''));}catch(e){}};var cl=c.linkProgram.bind(c);c.linkProgram=function(p){cl(p);try{if(!c.getProgramParameter(p,c.LINK_STATUS))push(R.errors,'着色器链接失败：'+(c.getProgramInfoLog(p)||''));}catch(e){}};}return c;};}catch(e){}
window.addEventListener('load',function(){setTimeout(function(){send(true);},1500);});
setTimeout(function(){send(false);},3000);})();</script>`.replace(/\n/g, '');

/** 把探针插进 html：放在 <head> 里最前面；没有 head 放在 doctype 之后（插到 doctype 前面会让页面掉进怪异模式） */
export function injectProbe(html) {
  const s = String(html);
  for (const re of [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype[^>]*>/i]) {
    const m = re.exec(s);
    if (m) return s.slice(0, m.index + m[0].length) + PROBE_SCRIPT + s.slice(m.index + m[0].length);
  }
  return PROBE_SCRIPT + s;
}

/**
 * 截图的像素情况：解 PNG（8 位 RGB / RGBA、不隔行；别的认不了返回 null），抽样数颜色。
 * 返回 { share: 最多的那种颜色占多少, color: '#rrggbb'（按 16 级量化）, luma: 平均亮度 0–255 }。
 */
export function decodePng(buf) {
  try {
    if (!buf || buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
    let off = 8; let w = 0; let h = 0; let depth = 0; let type = 0; let interlace = 0; const idat = [];
    while (off + 8 <= buf.length) {
      const len = buf.readUInt32BE(off); const kind = buf.toString('latin1', off + 4, off + 8);
      const data = buf.subarray(off + 8, off + 8 + len);
      if (kind === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
      else if (kind === 'IDAT') idat.push(data);
      else if (kind === 'IEND') break;
      off += 12 + len;
    }
    const channels = type === 6 ? 4 : type === 2 ? 3 : 0;
    if (!w || !h || depth !== 8 || !channels || interlace) return null;
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = w * channels;
    if (raw.length < h * (stride + 1)) return null;
    const out = Buffer.alloc(h * stride);
    const cur = Buffer.alloc(stride); const prev = Buffer.alloc(stride);
    for (let y = 0; y < h; y++) {
      const f = raw[y * (stride + 1)]; const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
      for (let i = 0; i < stride; i++) {
        const a = i >= channels ? cur[i - channels] : 0; const b = prev[i]; const c = i >= channels ? prev[i - channels] : 0;
        let v = line[i];
        if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
        else if (f === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        cur[i] = v & 255;
      }
      cur.copy(out, y * stride);
      cur.copy(prev);
    }
    return { width: w, height: h, channels, data: out };
  } catch { return null; }
}

export function analyzePng(buf) {
  try {
    const img = decodePng(buf);
    if (!img) return null;
    const { width: w, height: h, channels: bpp, data } = img;
    const counts = new Map(); let lumaSum = 0; let n = 0;
    const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 40_000)));
    const gridN = 8;
    const gridSum = Array.from({ length: gridN }, () => Array(gridN).fill(0));
    const gridCount = Array.from({ length: gridN }, () => Array(gridN).fill(0));
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const o = (y * w + x) * bpp;
        const r = data[o]; const g = data[o + 1]; const bl = data[o + 2];
        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (bl >> 4);
        counts.set(key, (counts.get(key) || 0) + 1);
        lumaSum += 0.299 * r + 0.587 * g + 0.114 * bl; n++;
        const gy = Math.min(gridN - 1, Math.floor(y * gridN / h));
        const gx = Math.min(gridN - 1, Math.floor(x * gridN / w));
        gridSum[gy][gx] += 0.299 * r + 0.587 * g + 0.114 * bl;
        gridCount[gy][gx] += 1;
      }
    }
    let top = 0; let topKey = 0;
    for (const [k, v] of counts) if (v > top) { top = v; topKey = k; }
    const grid = gridSum.map((row, y) => row.map((sum, x) => (gridCount[y][x] ? Math.round(sum / gridCount[y][x] / 28.3) : 0)).join(''));
    const hex = (q) => (q * 17).toString(16).padStart(2, '0');
    return { share: n ? top / n : 0, color: `#${hex(topKey >> 8)}${hex((topKey >> 4) & 15)}${hex(topKey & 15)}`, luma: n ? Math.round(lumaSum / n) : 0, grid };
  } catch { return null; }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** 把像素写成 PNG（8 位 RGB / RGBA、不隔行、每行不过滤）。data 的长度要正好是 width*height*channels。 */
export function encodePng({ width, height, channels = 4, data }) {
  const stride = width * channels;
  if (!width || !height || (channels !== 3 && channels !== 4) || !data || data.length !== stride * height) throw new Error('像素和尺寸对不上');
  const px = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.length);
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) px.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

/**
 * 从 PNG 里裁一块（像素坐标），整数倍放大（最近邻）。裁剪框超出图外的部分按图边收。
 * scale 不给就自动放大到长边约 900 像素（最多 4 倍）。认不了的格式返回 null。
 */
/** 从一张像素里裁一块（像素坐标），整数倍放大（最近邻）。裁剪框超出图外的部分按图边收。 */
export function cropImage(img, { x = 0, y = 0, w, h, scale = 1 } = {}) {
  const x0 = Math.max(0, Math.min(img.width - 1, Math.round(Number(x) || 0)));
  const y0 = Math.max(0, Math.min(img.height - 1, Math.round(Number(y) || 0)));
  const cw = Math.max(1, Math.min(img.width - x0, Math.round(w == null ? img.width - x0 : Number(w) || 0)));
  const ch = Math.max(1, Math.min(img.height - y0, Math.round(h == null ? img.height - y0 : Number(h) || 0)));
  const s = Math.max(1, Math.min(8, Math.round(Number(scale) || 1)));
  const ow = cw * s; const oh = ch * s;
  const out = Buffer.alloc(ow * oh * img.channels);
  for (let oy = 0; oy < oh; oy++) {
    const row = (y0 + Math.floor(oy / s)) * img.width;
    for (let ox = 0; ox < ow; ox++) {
      const so = (row + x0 + Math.floor(ox / s)) * img.channels; const oo = (oy * ow + ox) * img.channels;
      for (let c = 0; c < img.channels; c++) out[oo + c] = img.data[so + c];
    }
  }
  return { width: ow, height: oh, channels: img.channels, data: out, scale: s, source: { x: x0, y: y0, w: cw, h: ch } };
}

export function cropPng(buf, opts = {}) {
  const img = decodePng(buf);
  if (!img) return null;
  const probe = cropImage(img, { ...opts, scale: 1 });
  const scale = opts.scale == null ? Math.max(1, Math.min(4, Math.ceil(900 / Math.max(probe.source.w, probe.source.h)))) : Math.max(1, Math.min(8, Math.round(Number(opts.scale) || 1)));
  const part = scale === 1 ? probe : cropImage(img, { ...opts, scale });
  return { png: encodePng({ width: part.width, height: part.height, channels: part.channels, data: part.data }), width: part.width, height: part.height, scale: part.scale, source: part.source };
}

// ── 像素统计（宿主进程这头算；页面里的 zq 通过检查通道来问）──
function lumaOf(img) {
  const { data, channels } = img; const n = Math.floor(data.length / channels); const out = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += channels) out[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  return out;
}

/** 平均亮度（0–255）。 */
export function pixelLuma(img) {
  const l = lumaOf(img); let sum = 0;
  for (let i = 0; i < l.length; i++) sum += l[i];
  return { w: img.width, h: img.height, mean: l.length ? sum / l.length : 0 };
}

/** 两张画面逐像素的亮度差：超过阈值的有多少个像素、平均差、最大差。 */
export function pixelDiff(a, b, threshold = 4) {
  if (a.width !== b.width || a.height !== b.height) throw new Error('两张图尺寸不一样，没法比');
  const x = lumaOf(a); const y = lumaOf(b); const t = threshold == null ? 4 : threshold;
  let changed = 0; let sum = 0; let max = 0;
  for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - y[i]); sum += d; if (d > max) max = d; if (d > t) changed++; }
  return { changed, share: x.length ? changed / x.length : 0, mean: x.length ? sum / x.length : 0, max };
}

/** 一串画面里亮度方向来回变 ≥ 3 次的像素（闪烁 / 深度冲突的典型表现）。 */
export function pixelShimmer(imgs, threshold = 4) {
  const t = threshold == null ? 4 : threshold;
  if (!imgs || !imgs.length) return { frames: 0, pixels: 0, flipped: 0, flipped3: 0, share: 0 };
  let prev = lumaOf(imgs[0]);
  const n = prev.length; const lastSign = new Int8Array(n); const flips = new Uint8Array(n);
  for (let k = 1; k < imgs.length; k++) {
    const l = lumaOf(imgs[k]);
    for (let i = 0; i < n; i++) {
      const d = l[i] - prev[i]; const s = d > t ? 1 : (d < -t ? -1 : 0);
      if (s !== 0) { if (lastSign[i] !== 0 && s !== lastSign[i] && flips[i] < 255) flips[i]++; lastSign[i] = s; }
    }
    prev = l;
  }
  let once = 0; let thrice = 0;
  for (let i = 0; i < n; i++) { if (flips[i] >= 1) once++; if (flips[i] >= 3) thrice++; }
  return { frames: imgs.length, pixels: n, flipped: once, flipped3: thrice, share: n ? thrice / n : 0 };
}
/** 一种颜色占到这么多算「几乎是单色」：3D 场景没画出来、白屏多半是这样 */
export const FLAT_SHARE = 0.97;

/** 页面里读到的渲染器名字 → 给模型看的一句话。探针读到的比启动参数准（参数写着 metal，实际可能退回软件）。 */
export function rendererLabelOf(name) {
  const s = String(name || '').trim();
  if (!s) return '';
  if (s === '没有 WebGL') return '没有 WebGL（页面里有画布，但拿不到 WebGL 上下文）';
  if (/swiftshader|llvmpipe|softpipe|software|basic render/i.test(s)) return `软件渲染（${s}），不是这台机器的 GPU`;
  return `硬件渲染（${s}）`;
}

/** 缺探针或回传不完整时，不能把未知当成没有报错。 */
export function pageErrorCount(probe) {
  const lists = [probe?.errors, probe?.rejections, probe?.consoleErrors ?? probe?.console];
  return lists.every(Array.isArray) ? lists.reduce((n, list) => n + list.length, 0) : null;
}

export function describePage(probe, pixels, { renderer = '' } = {}) {
  const lines = ['页面情况（页面里的探针回传 + 截图像素）：'];
  const real = rendererLabelOf(probe && probe.renderer);
  if (real || renderer) lines.push(`- 渲染：${real || renderer}`);
  if (!probe) {
    lines.push('- 没收到页面的回传：页面可能在加载完之前就卡住 / 出错，或者内联脚本被 CSP 挡了。报错情况不知道，只能看图。');
  } else {
    const list = (xs) => xs.map((x) => `「${x}」`).join('；');
    const errs = Array.isArray(probe.errors) ? probe.errors : [];
    const rej = Array.isArray(probe.rejections) ? probe.rejections : [];
    const ce = Array.isArray(probe.consoleErrors) ? probe.consoleErrors : [];
    lines.push(errs.length ? `- 报错 ${errs.length} 条${errs.length >= 10 ? '（只记前 10 条）' : ''}：${list(errs)}` : '- 报错：没有');
    if (rej.length) lines.push(`- 未处理的 Promise 拒绝 ${rej.length} 条：${list(rej)}`);
    if (ce.length) lines.push(`- console.error ${ce.length} 条：${list(ce)}`);
    const text = String(probe.text || '');
    lines.push(`- 标题「${String(probe.title || '').slice(0, 100)}」；可见文字${text ? `（开头）「${text.slice(0, 200)}」` : '：没有'}；元素 ${Number(probe.elements) || 0} 个，canvas ${Number(probe.canvases) || 0} 个`);
    if (!probe.final) lines.push('- 回传的是加载过程中的情况（页面没在时限里加载完）');
  }
  if (!pixels) lines.push('- 画面：截图的格式认不了，没算');
  else if (pixels.share >= FLAT_SHARE) lines.push(`- 画面：${Math.round(pixels.share * 100)}% 是同一种颜色 ${pixels.color}，几乎是单色 —— 可能是白屏 / 黑屏，或者 3D 场景没画出来`);
  else lines.push(`- 画面：有内容（占比最多的颜色 ${pixels.color} 占 ${Math.round(pixels.share * 100)}%，平均亮度 ${pixels.luma}/255）`);
  if (pixels && pixels.grid) lines.push(`- 亮度格（8×8，0 黑到 9 白，从左上到右下）：\n${pixels.grid.join('\n')}`);
  return lines.join('\n');
}

/**
 * 只读的静态服务，只监听 127.0.0.1。用来给浏览器取页面和它引用的 css / js / 图片。
 * probe：html 里注入探针，收它 POST 回来的报告（reports 里，最后一份在最后）；只认 PROBE_PATH、最多 64KB。
 */
export async function serveDir(root, { probe = false } = {}) {
  // 惰性加载：node:http 在 ESM 里会顺带把 tls 拉进来（reliability 那条判据盯着「加载 cli 不许加载 tls」）
  const http = (await import('node:http')).default;
  const realRoot = fs.realpathSync(root);
  const reports = [];
  const server = http.createServer((req, res) => {
    if (probe && req.method === 'POST' && req.url === PROBE_PATH) {
      let body = '';
      let over = false;
      req.on('data', (c) => { body += c; if (body.length > 65_536) { over = true; req.destroy(); } });
      req.on('end', () => {
        if (!over) { try { const r = JSON.parse(body); if (r && typeof r === 'object') reports.push(r); } catch { /* 坏的不收 */ } }
        res.writeHead(204); res.end();
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); } catch { res.writeHead(400); res.end(); return; }
    const target = path.resolve(realRoot, '.' + rel);
    if (!inside(realRoot, target)) { res.writeHead(403); res.end(); return; }
    fs.stat(target, (err, st) => {
      const file = !err && st.isDirectory() ? path.join(target, 'index.html') : target;
      // 词法前缀不够：工作区里可以有软链（恶意仓库提交，或模型用 shell 建的）。
      // 真正读之前把最终路径 realpath 一遍，再判一次在工作区里（第三百零一轮 F57）。
      fs.realpath(file, (re, real) => {
        if (re || !inside(realRoot, real)) {
          const code = re ? 404 : 403;
          res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(re ? '找不到这个文件' : '只能读工作区里的文件');
          return;
        }
        fs.readFile(real, (e, buf) => {
          if (e) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('找不到这个文件'); return; }
          const isHtml = /\.html?$/i.test(file);
          const out = probe && isHtml ? Buffer.from(injectProbe(buf.toString('utf8')), 'utf8') : buf;
          res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
          res.end(req.method === 'HEAD' ? undefined : out);
        });
      });
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      reports,
      close: () => new Promise((r) => server.close(() => r())),
    }));
  });
}

/**
 * 默认给多少时间渲染。软件渲染的 3D 页面本来就慢（SwiftShader 是 CPU 在画），
 * 45 秒在复杂场景上不够 —— 用户 2026-11-12：「45s 可以继续放宽一点」。
 * 模型也能用 preview_page 的 timeout_seconds 单独申请更长（上限 300 秒）。
 */
export const DEFAULT_TIMEOUT_MS = 90_000;
/** 截图字节上限。图按固定 token 估，不按 base64 字数；1.5MB 会把正常的一屏拒掉（用户 2026-11-13）。 */
export const MAX_PREVIEW_BYTES = 8_000_000;

/** 无头 Chrome 的参数。port 给了才开调试端口（常驻会话）。一次截一张的那条不带虚拟时间。 */
export function chromeArgs({ profile, crashes, width, height, gl = 'swiftshader', port = null, screenshot = '', url = '' } = {}) {
  const args = [
    '--headless=new',
    // 不要 --disable-gpu：它会把 GPU 进程整个关掉，headless 里就等于没有 WebGL。
    // 软件渲染必须显式 --enable-unsafe-swiftshader（Chrome 129 起默认不给）。
    '--enable-unsafe-swiftshader', '--use-gl=angle', `--use-angle=${gl}`,
    '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check',
    // HOME 换成临时目录后，Chrome 会去找钥匙串。用内存里的假钥匙串，不弹系统对话框。
    '--use-mock-keychain', '--password-store=basic',
    '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update',
    '--disable-breakpad', '--disable-crash-reporter', `--crash-dumps-dir=${crashes}`, '--disable-background-mode', '--no-pings',
    '--disable-logging', '--log-level=3',
    '--run-all-compositor-stages-before-draw',
    `--user-data-dir=${profile}`, `--window-size=${width},${height}`,
  ];
  if (port != null) args.push(`--remote-debugging-port=${port}`, '--remote-allow-origins=*');
  if (screenshot) args.push(`--screenshot=${screenshot}`);
  if (url) args.push(url);
  return args;
}

/**
 * 跑一次无头 Chrome 截图。返回 { ok } 或 { error }。
 * WebKit 助手仍是这一次一开一关。Chrome 的常驻会话不走这里。
 *
 * 两个坑（用户 2026-11-12 报「浏览器退出码 null」）：
 * Chrome 会拉起更新器 / 崩溃上报这类子进程，它们继承着我们的 stderr 管道。只看 close
 * 的话，主进程早退出了、管道还开着，事件永远不来 —— 只能等超时把它杀掉，于是 code 是 null。
 * 所以认 exit（主进程一退就到），并立刻把管道拆掉。超时被杀要照实说「渲染超时」。
 */
export function shoot({ chrome, url, out, width, height, timeoutMs = DEFAULT_TIMEOUT_MS, actions = [], frames = 1 }) {
  return new Promise((resolve) => {
    if (isWebKitHelper(chrome) && path.resolve(chrome) === path.resolve(webKitHelperPath())) {
      const built = compileWebKitHelper(chrome);
      if (!built) {
        resolve({ error: '这台机器没有 Chrome，系统 WebKit 也编译不了（需要 Xcode 命令行工具里的 swiftc，或者设置 ZHIQU_CHROME）' });
        return;
      }
      chrome = built;
    }
    const webkit = isWebKitHelper(chrome);
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-shot-'));
    // 崩溃上报不听 --disable-crash-reporter：目录不可写时 Chrome / Chromium 直接起不来
    // （用户 2026-11-13）。指到这次自己的临时目录，HOME 也换过去，免得去写真实家目录。
    const crashes = path.join(profile, 'crashes');
    fs.mkdirSync(crashes, { recursive: true });
    const args = webkit
      ? [url, out, String(width), String(height), String(Math.ceil(timeoutMs / 1000)), JSON.stringify(actions || []), String(frames || 1)]
      : chromeArgs({ profile, crashes, width, height, gl: process.env.ZHIQU_PREVIEW_GL || 'swiftshader', screenshot: out, url });
    let stderr = '';
    let settled = false;
    let timedOut = false;
    const child = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'], env: {
      PATH: process.env.PATH || '/usr/bin:/bin',
      HOME: profile, TMPDIR: profile, XDG_CONFIG_HOME: profile, XDG_CACHE_HOME: profile,
    } });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { child.stderr.destroy(); } catch { /* 已经关了 */ }
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* 删不掉留着也没关系 */ }
      resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* 已经退了 */ }
      // 杀完再给一小会儿：文件可能已经写好了，只是进程没退干净
      setTimeout(() => finish(judge(null, null)), 300);
    }, timeoutMs);
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.on('error', (e) => { clearTimeout(timer); finish({ error: `起不来 ${chrome}：${e.message}` }); });

    function judge(code, signal) {
      if (fs.existsSync(out)) return { ok: true };
      if (timedOut) {
        return { error: `渲染超时（${Math.round(timeoutMs / 1000)} 秒）已经停下。页面可能一直有动画或没完的请求；`
          + '把 width / height 调小、或者先让页面在加载完后停下来，再试。' };
      }
      const tail = stderr.split('\n').filter(Boolean).slice(-2).join(' ');
      const how = signal ? `被信号 ${signal} 结束` : `退出码 ${code}`;
      return { error: `浏览器${how}${tail ? `：${tail}` : ''}` };
    }

    // exit 而不是 close：更新器子进程可能还攥着管道
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      // 给它 150ms 把截图文件落盘，再判
      setTimeout(() => finish(judge(code, signal)), 150);
    });
  });
}

/** 进上下文的图多大算「不用压」。 */
export const CONTEXT_IMAGE_BYTES = 400_000;
/** 压不了（没有转换工具）时，原图不超过这么大照样给；再大就让模型把窗口调小。 */
export const UNSHRUNK_MAX_BYTES = 1_500_000;
const SHRINK_STEPS = [[1280, 80], [1280, 60], [1024, 55], [800, 50]];

/** 用系统自带的工具把图缩小、转成 JPEG：macOS 是 sips，别处找 ImageMagick。没有就返回 null。 */
export function shrinkImage(input, output, edge, quality, { platform = process.platform, run = spawnSync } = {}) {
  const tries = platform === 'darwin'
    ? [['/usr/bin/sips', ['-Z', String(edge), '-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), input, '--out', output]]]
    : [['magick', [input, '-resize', `${edge}x${edge}>`, '-quality', String(quality), output]],
      ['convert', [input, '-resize', `${edge}x${edge}>`, '-quality', String(quality), output]]];
  for (const [bin, args] of tries) {
    try {
      const r = run(bin, args, { stdio: 'ignore', timeout: 30_000 });
      if (r && r.status === 0 && fs.existsSync(output) && fs.statSync(output).size > 0) return output;
    } catch { /* 下一个 */ }
  }
  return null;
}

/**
 * 截出来的图进上下文之前压小（第一百三十七轮，用户 2026-11-15 定的：压成 JPEG）。
 * 截图上限放宽到 8MB 以后，一张 6.8MB 的 PNG 每次请求都要整张再传一遍；模型看排版、看明暗用不着这么大。
 * 小图原样给；大图缩到长边 1280、转 JPEG，还大就再降一档；这台机器压不了的，1.5MB 以内原样给，再大照实说。
 * 返回 { mediaType, base64, bytes, width, height, originalBytes } 或 { error }。
 */
export function forContext(shot, { shrink = shrinkImage, maxBytes = CONTEXT_IMAGE_BYTES } = {}) {
  if (!shot || shot.error || shot.bytes <= maxBytes) return shot;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-shrink-'));
  try {
    const input = path.join(work, 'in.png');
    fs.writeFileSync(input, Buffer.from(shot.base64, 'base64'));
    let best = null;
    for (const [edge, quality] of SHRINK_STEPS) {
      const out = shrink(input, path.join(work, `out-${edge}-${quality}.jpg`), edge, quality);
      if (!out) break;
      best = fs.readFileSync(out);
      if (best.length <= maxBytes) break;
    }
    if (best && best.length < shot.bytes) {
      return { ...shot, mediaType: 'image/jpeg', base64: best.toString('base64'), bytes: best.length, originalBytes: shot.bytes };
    }
    if (shot.bytes <= UNSHRUNK_MAX_BYTES) return shot;
    return { error: `截图 ${Math.round(shot.bytes / 1024)}KB，这台机器上没有能把它压小的工具（macOS 的 sips 或 ImageMagick）；把 width / height 调小再试` };
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* 留着也没关系 */ }
  }
}

const NAMED_KEYS = new Set(['Enter', 'Escape', 'Tab', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space']);
function keyParams(name) {
  if (NAMED_KEYS.has(name)) return { key: name === 'Space' ? ' ' : name, code: name };
  if (/^[a-z]$/i.test(name)) return { key: name, code: 'Key' + name.toUpperCase() };
  if (/^[0-9]$/.test(name)) return { key: name, code: 'Digit' + name };
  return { key: name };
}


/** 先试这台机器的 GPU，失败再退回 SwiftShader。用户用 ZHIQU_PREVIEW_GL 指定时只试那一个。 */
export function glCandidates({ env = process.env, platform = process.platform } = {}) {
  if (env.ZHIQU_PREVIEW_GL) return [String(env.ZHIQU_PREVIEW_GL)];
  return [platform === 'linux' ? 'gl' : 'metal', 'swiftshader'];
}

export function rendererLabel(gl) {
  return gl === 'swiftshader' ? '软件渲染（SwiftShader），不是这台机器的 GPU' : `硬件渲染（${gl}）`;
}

/** 连续几张亮度格的平均差（0–9）。不到两张就没有帧差。 */
export function meanGridDelta(grids) {
  const rows = (grids || []).filter((g) => Array.isArray(g) && g.length === 8 && g.every((r) => /^[0-9]{8}$/.test(r)));
  if (rows.length < 2) return null;
  let sum = 0;
  let n = 0;
  for (let i = 1; i < rows.length; i++) {
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        sum += Math.abs(Number(rows[i][y][x]) - Number(rows[i - 1][y][x]));
        n += 1;
      }
    }
  }
  return n ? Math.round((sum / n) * 100) / 100 : null;
}

/** lsof 的 LISTEN 行里取出端口。 */
export function parseListenPorts(text) {
  const ports = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.includes('LISTEN')) continue;
    const m = /:(\d+)\s+\(LISTEN\)/.exec(line);
    if (m) ports.push(Number(m[1]));
  }
  return [...new Set(ports)];
}

/** 命令文本里写明要听的端口。不把 curl 的地址算进去。 */
export function commandPorts(command) {
  const ports = [];
  const s = String(command || '');
  for (const m of s.matchAll(/--port(?:=|\s+)(\d{2,5})\b/g)) ports.push(Number(m[1]));
  for (const m of s.matchAll(/\bhttp\.server\s+(\d{2,5})\b/g)) ports.push(Number(m[1]));
  return [...new Set(ports)];
}

/** 这一轮后台任务正在听的端口。lsofTextForPid 拿不到就只认命令里写明的。 */
export function portsFromJobs(jobs, lsofTextForPid = () => '') {
  const ports = new Set();
  for (const job of jobs || []) {
    for (const p of commandPorts(job.command)) ports.add(p);
    const text = job.child && job.child.pid ? lsofTextForPid(job.child.pid) : '';
    for (const p of parseListenPorts(text)) ports.add(p);
  }
  return ports;
}

/**
 * 是网址就只认 127.0.0.1 / localhost，而且端口必须是这一轮后台命令拉起的。
 * 不是网址返回 null，调用方按工作区里的 html 处理。
 */
export function previewAddress(input, ports) {
  const text = String(input || '').trim();
  if (!/^https?:\/\//i.test(text)) return null;
  let url;
  try { url = new URL(text); } catch { return { error: '这个地址不是合法的 URL' }; }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    return { error: '只能预览工作区里的 html，或这一轮后台命令拉起的 127.0.0.1 / localhost。不打开别的网址。' };
  }
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const allowed = ports instanceof Set ? ports : new Set(ports || []);
  if (!allowed.has(port)) return { error: `端口 ${port} 不是这一轮后台命令拉起的，不能打开。` };
  return { url: url.href };
}

export function normalizeActions(actions) {
  if (actions == null) return [];
  if (!Array.isArray(actions)) return { error: 'actions 要是数组' };
  if (actions.length > 8) return { error: '一次最多 8 个动作' };
  const out = [];
  const coord = (n) => Number.isFinite(n) && n >= 0 && n <= 2000;
  for (const a of actions) {
    if (!a || typeof a !== 'object') return { error: '动作要是对象' };
    if (a.type === 'wait') {
      const ms = Number(a.ms);
      if (!Number.isFinite(ms) || ms < 0 || ms > 5000) return { error: '等待要在 0 到 5000 毫秒' };
      out.push({ type: 'wait', ms });
    } else if (a.type === 'click') {
      const x = Number(a.x); const y = Number(a.y);
      if (!coord(x) || !coord(y)) return { error: '点击坐标要在 0 到 2000' };
      out.push({ type: 'click', x, y });
    } else if (a.type === 'drag') {
      const x = Number(a.x); const y = Number(a.y); const x2 = Number(a.x2); const y2 = Number(a.y2);
      if (![x, y, x2, y2].every(coord)) return { error: '拖动坐标要在 0 到 2000' };
      out.push({ type: 'drag', x, y, x2, y2 });
    } else if (a.type === 'hold') {
      if (!Array.isArray(a.keys) || a.keys.length < 1 || a.keys.length > 4
          || a.keys.some(k => typeof k !== 'string' || !(NAMED_KEYS.has(k) || /^[a-z0-9]$/i.test(k)))) {
        return { error: 'hold 要指定 keys（1–4 个字母、数字或 Space、ArrowLeft 这样的按键名）' };
      }
      const keys = a.keys.map(k => k.length === 1 ? k.toLowerCase() : k);
      if (new Set(keys).size !== keys.length) return { error: 'hold 不接受重复按键' };
      if (!Number.isInteger(a.ms) || a.ms < 1 || a.ms > 5000) return { error: 'hold 的 ms 要是 1 到 5000 的整数' };
      out.push({ type: 'hold', keys, ms: a.ms });
    } else if (a.type === 'key') {
      const key = String(a.text || '');
      if (!key || key.length > 32) return { error: '按键最多 32 个字符' };
      out.push({ type: 'key', text: key });
    } else return { error: `不认识的动作 ${a.type}` };
  }
  return out;
}

async function readDebugPort(profile, timeoutMs) {
  const file = path.join(profile, 'DevToolsActivePort');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const port = Number(String(fs.readFileSync(file, 'utf8')).split('\n')[0]);
      if (port) return port;
    } catch { /* 还没写出来 */ }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('浏览器没有打开调试端口');
}

async function fetchJson(url, { method = 'GET' } = {}) {
  const http = (await import('node:http')).default;
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * 这一轮留一个 Chrome。WebKit 不走这里。
 * startBrowser / connect / fetchJson / sleep 可以换掉，测试不必真开浏览器。
 */
// ── 可编程检查（第二百六十七轮）：check_page 注入页面里的 zq ──
// 脚本在页面里跑（和页面自己的脚本同一个环境），没有 require / process。合成事件的 isTrusted 为 false。
export const ZQ_SCRIPT = `(function () {
  if (window.zq) return;
  var raf = function () { return new Promise(function (r) { requestAnimationFrame(function () { r(); }); }); };
  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, Math.max(0, Number(ms) || 0)); }); };
  var fire = function (el, type, x, y, buttons) {
    var init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y,
      button: 0, buttons: buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: buttons ? 0.5 : 0 };
    var ev;
    try { ev = (type.indexOf('pointer') === 0 && window.PointerEvent) ? new PointerEvent(type, init) : new MouseEvent(type, init); }
    catch (e) { ev = new MouseEvent(type, init); }
    el.dispatchEvent(ev);
  };
  try { Element.prototype.setPointerCapture = function () {}; Element.prototype.releasePointerCapture = function () {}; } catch (e) {}
  var at = function (sel) { var el = typeof sel === 'string' ? document.querySelector(sel) : sel; if (!el) throw new Error('找不到元素：' + sel); return el; };
  var hit = function (x, y) { return document.elementFromPoint(x, y) || document.body || document.documentElement; };
  // 读像素走检查通道：页面里喊一声（window.__zqCall），宿主进程截一张当前画面、算好再回话（window.__zqDone）。
  // 不在页面里直接读画布：WebGL 画布合成之后缓冲就空了，页面不是每帧都重绘的话读出来是全黑（第二百六十七轮真跑照出来的）。
  var pending = new Map(); var pid = 0;
  var call = function (op, args) {
    return new Promise(function (resolve, reject) {
      var id = ++pid; pending.set(id, { resolve: resolve, reject: reject });
      window.__zqCall(JSON.stringify({ id: id, op: op, args: args || {} }));
    });
  };
  window.__zqDone = function (id, text) {
    var p = pending.get(id); if (!p) return; pending.delete(id);
    var out; try { out = JSON.parse(text); } catch (e) { p.reject(new Error('检查通道的回包读不了')); return; }
    if (out.error) p.reject(new Error(out.error)); else p.resolve(out.value);
  };
  var handle = function (v) {
    return { kind: 'pixels', id: v.id, w: v.w, h: v.h,
      toJSON: function () { return { kind: 'pixels', w: v.w, h: v.h, note: '像素留在宿主进程里，不随返回值带走；用 zq.luma / zq.diff(甲, 乙, 阈值) / zq.shimmer(...)' }; } };
  };
  window.zq = {
    raf: raf,
    wait: wait,
    waitFor: async function (fn, timeoutMs, stepMs) {
      var limit = timeoutMs == null ? 10000 : timeoutMs;
      var end = Date.now() + limit;
      for (;;) {
        var v = false;
        try { v = await fn(); } catch (e) { v = false; }
        if (v) return v;
        if (Date.now() >= end) throw new Error('waitFor 超时（' + limit + ' 毫秒）');
        await wait(stepMs == null ? 50 : stepMs);
      }
    },
    click: function (sel) {
      var el = at(sel), r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      fire(el, 'pointerdown', x, y, 1); fire(el, 'mousedown', x, y, 1);
      fire(el, 'pointerup', x, y, 0); fire(el, 'mouseup', x, y, 0);
      fire(el, 'click', x, y, 0);
      return true;
    },
    drag: async function (x1, y1, x2, y2, steps) {
      var n = Math.max(1, Math.min(64, steps == null ? 8 : steps));
      var el = hit(x1, y1);
      fire(el, 'pointerdown', x1, y1, 1); fire(el, 'mousedown', x1, y1, 1);
      for (var i = 1; i <= n; i++) {
        await raf();
        var x = x1 + (x2 - x1) * i / n, y = y1 + (y2 - y1) * i / n, t = hit(x, y);
        fire(t, 'pointermove', x, y, 1); fire(t, 'mousemove', x, y, 1);
      }
      await raf();
      var e2 = hit(x2, y2);
      fire(e2, 'pointerup', x2, y2, 0); fire(e2, 'mouseup', x2, y2, 0);
      return true;
    },
    rect: function (sel) { var r = at(sel).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; },
    text: function (sel) { return at(sel).innerText; },
    errors: function () { var p = window.__zhiquProbe || {}; return { errors: (p.errors || []).slice(), rejections: (p.rejections || []).slice(), console: (p.consoleErrors || []).slice() }; },
    // 截当前画面这一块的像素（宿主进程截图，不依赖页面这一帧有没有重绘）。返回句柄，用 luma / diff / shimmer 看。
    grab: async function (sel) {
      var box = null;
      if (sel) { var b = at(sel).getBoundingClientRect(); box = { x: b.left, y: b.top, w: b.width, h: b.height }; }
      return handle(await call('grab', box || {}));
    },
    luma: function (h) { return call('luma', { id: h.id }); },
    diff: function (a, b, threshold) { return call('diff', { a: a.id, b: b.id, threshold: threshold }); },
    // 慢速变化下的「反复跳变」：每一步先让页面变一点（step），等一帧，截一张；宿主进程数亮度方向来回变 ≥ 3 次的像素
    shimmer: async function (opts) {
      opts = opts || {};
      var n = Math.max(2, Math.min(64, opts.frames == null ? 12 : opts.frames)), ids = [];
      for (var i = 0; i < n; i++) {
        if (typeof opts.step === 'function') await opts.step(i);
        await raf();
        ids.push((await window.zq.grab(opts.canvas)).id);
      }
      return call('shimmer', { ids: ids, threshold: opts.threshold });
    }
  };
})();`;

/** 把模型给的函数体包成一段能丢给 Runtime.evaluate 的表达式：跑完在页面里就 JSON.stringify 并限长（CDP 单帧 12MB，超了连接会断）。 */
export function checkExpression(script) {
  return `(async () => {
  let v;
  try { v = await (async () => { ${script}
  })(); }
  catch (e) { return JSON.stringify({ __zqError: String((e && e.stack) || e).slice(0, 1500) }); }
  if (v === undefined) return JSON.stringify({ __zqUndefined: true });
  let text;
  try { text = JSON.stringify(v); } catch (e) { return JSON.stringify({ __zqError: 'return 的值不能写成 JSON：' + String((e && e.message) || e) }); }
  if (typeof text !== 'string') return JSON.stringify({ __zqUndefined: true });
  if (text.length > 200000) text = text.slice(0, 200000) + '…（共 ' + text.length + ' 字，只给前面这些）';
  return JSON.stringify({ __zqValue: text });
})()`;
}

const PAGE_ERRORS_EXPR = "JSON.stringify((function(){var p=window.__zhiquProbe;return p && {errors:p.errors,rejections:p.rejections,console:p.consoleErrors};})())";
export class PreviewSession {
  constructor({ chrome, root, startBrowser, connect = connectCdp, fetchJson: fetchImpl = fetchJson, sleep = (ms, signal) => delay(ms, undefined, { signal }), glOrder } = {}) {
    this.chrome = chrome;
    this.root = root;
    this.startBrowser = startBrowser || null;
    this.connect = connect;
    this.fetchJson = fetchImpl;
    this.sleep = sleep;
    this.glOrder = glOrder || glCandidates();
    this.child = null;
    this.cdp = null;
    this.site = null;
    this.profile = null;
    this.renderer = '';
    this.gl = null;
    this.opened = false;
    this.viewport = null;        // 当前视口尺寸（第二百六十七轮：同一个会话里换尺寸原来不生效）
    this.frames = new Map();    // check_page 期间截下的画面，页面里的 zq 拿句柄来比
    this.frameSeq = 0;
    this.deadline = 0;
  }

  async ensure(width, height) {
    if (this.cdp) { await this.applyViewport(width, height); return; }
    let last = null;
    for (const gl of this.glOrder) {
      try {
        await this.launch(gl, width, height);
        const ok = await this.webglOk();
        if (ok || gl === 'swiftshader' || this.glOrder.length === 1) {
          this.gl = gl;
          this.renderer = rendererLabel(gl);
          await this.applyViewport(width, height);
          return;
        }
        await this.killBrowser();
      } catch (e) {
        last = e;
        await this.killBrowser();
      }
    }
    throw last || new Error('浏览器起不来');
  }

  async createTarget(port) {
    const createdRaw = await this.fetchJson(`http://127.0.0.1:${port}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' });
    const created = Array.isArray(createdRaw) ? createdRaw[0] : createdRaw;
    if (!created || !created.webSocketDebuggerUrl) throw new Error('浏览器没有给出调试连接');
    return created;
  }

  async launch(gl, width, height) {
    if (this.startBrowser) {
      const started = await this.startBrowser(gl, { width, height });
      this.child = { kill: () => started.kill && started.kill() };
      this.cdp = await this.connect(started.ws);
      return;
    }
    this.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-preview-browser-'));
    const crashes = path.join(this.profile, 'crashes');
    fs.mkdirSync(crashes, { recursive: true });
    const args = chromeArgs({ profile: this.profile, crashes, width, height, gl, port: 0 });
    const child = spawn(this.chrome, args, {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: this.profile, TMPDIR: this.profile, XDG_CONFIG_HOME: this.profile, XDG_CACHE_HOME: this.profile },
    });
    child.unref();
    if (child.stderr) child.stderr.unref();
    this.child = child;
    const port = await readDebugPort(this.profile, 8000);
    const created = await this.createTarget(port);
    this.cdp = await this.connect(created.webSocketDebuggerUrl);
    await this.cdp.call('Page.enable');
    await this.cdp.call('Runtime.enable');
  }

  async webglOk() {
    const r = await this.cdp.call('Runtime.evaluate', {
      expression: "(() => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl') || c.getContext('webgl2')); } catch (e) { return false; } })()",
      returnByValue: true,
    });
    return Boolean(r && r.result && r.result.value);
  }

  async killBrowser() {
    if (this.cdp) { try { this.cdp.close(); } catch { /* 已经断了 */ } this.cdp = null; }
    if (this.child) {
      try {
        if (this.child.pid && process.platform !== 'win32') process.kill(-this.child.pid, 'SIGKILL');
      } catch { /* 进程组不在了 */ }
      try { if (typeof this.child.kill === 'function') this.child.kill('SIGKILL'); } catch { /* 同上 */ }
      this.child = null;
    }
    if (this.profile) { try { fs.rmSync(this.profile, { recursive: true, force: true }); } catch { /* 留着也没关系 */ } this.profile = null; }
    this.opened = false;
    this.viewport = null;
    this.frames.clear();
  }

  async pageUrl(rel) {
    const realRoot = fs.realpathSync(this.root);
    const file = path.resolve(realRoot, previewPath(rel) || '.');
    if (!inside(realRoot, file)) return { error: '只能预览工作区里的文件' };
    const page = fs.existsSync(file) && fs.statSync(file).isDirectory() ? path.join(file, 'index.html') : file;
    if (!fs.existsSync(page)) return { error: `找不到要预览的文件：${rel}` };
    if (!/\.html?$/i.test(page)) return { error: '只支持预览 .html 文件（目录的话里面要有 index.html）' };
    if (!this.site) this.site = await serveDir(realRoot, { probe: true });
    const relUrl = path.relative(realRoot, page).split(path.sep).map(encodeURIComponent).join('/');
    return { url: `http://127.0.0.1:${this.site.port}/${relUrl}${(rel || '').slice(previewPath(rel).length)}`, reports: this.site.reports };
  }

  // 相邻的 hold 是连续的阶段。只改变增减的键，避免每个阶段都松一次油门。
  async act(actions, { signal, deadline = Infinity, afterHold } = {}) {
    const held = new Map();
    const release = async (keep) => {
      let error;
      for (const [name, params] of [...held].reverse()) {
        if (keep.includes(name)) continue;
        try {
          await this.cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', ...params }, 1000);
          held.delete(name);
        } catch (e) { error ??= e; }  // 一个松不开时，其余的也要放掉
      }
      if (error) throw error;
    };
    try {
      for (const a of actions) {
        signal?.throwIfAborted();
        const keys = a.type === 'hold' ? a.keys : [];
        await release(keys);
        if (a.type === 'hold' || a.type === 'wait') {
          if (Date.now() + a.ms > deadline) throw new Error('输入动作超时');
          for (const name of keys) {
            if (held.has(name)) continue;
            const params = keyParams(name);
            held.set(name, params);
            await this.cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', ...params });
          }
          await this.sleep(a.ms, signal);
          signal?.throwIfAborted();
          if (a.type === 'hold' && afterHold) await afterHold(a);
        } else await this.actOnce(a);
      }
    } finally {
      try { await release([]); }
      catch (e) { await this.killBrowser(); throw e; }
    }
  }

  async actOnce(a) {
    if (a.type === 'click') {
      await this.cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
      await this.cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: a.x, y: a.y, button: 'left', clickCount: 1 });
    } else if (a.type === 'drag') {
      await this.cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
      await this.cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x2, y: a.y2, button: 'left' });
      await this.cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: a.x2, y: a.y2, button: 'left', clickCount: 1 });
    } else if (a.type === 'key') {
      for (const name of NAMED_KEYS.has(a.text) ? [a.text] : [...a.text]) {
        const params = keyParams(name);
        // 非文字键不能把名字（例如 ArrowLeft）写进输入框。
        const text = name === 'Enter' ? '\r' : (params.key.length === 1 ? params.key : undefined);
        await this.cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', text, ...params });
        await this.cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
      }
    }
  }

  async show(opts) {
    try { return await this.showIn(opts); }
    catch (e) {
      if (await this.recover()) return { error: '和浏览器的连接断了（回包太大或浏览器崩了），这一次没有结果；下一次会重新起浏览器。' };
      throw e;
    }
  }

  async showIn({ path: rel, url, actions = [], signal, frames = 1, width = 1200, height = 900, timeoutMs = 15_000 }) {
    const deadline = Date.now() + timeoutMs;
    const w = Math.min(2000, Math.max(320, Number(width) || 1200));
    const h = Math.min(2000, Math.max(240, Number(height) || 900));
    await this.ensure(w, h);
    let target = url;
    let reports = null;
    if (!target) {
      const page = await this.pageUrl(rel);
      if (page.error) return page;
      target = page.url;
      reports = page.reports;
    }
    if (reports) reports.length = 0;  // 同一个静态服务可预览多页，不能复用上次的回传
    const loaded = this.cdp.once('Page.loadEventFired', Math.min(timeoutMs, 15_000));
    await this.cdp.call('Page.navigate', { url: target });
    await loaded;
    this.opened = true;
    await this.act(actions, { signal, deadline });
    if (reports) {
      const start = Date.now();
      while (reports.length === 0 && Date.now() - start < 1600) await this.sleep(50);
    }
    const n = Math.min(4, Math.max(1, Number(frames) || 1));
    const pngs = [];
    for (let i = 0; i < n; i++) {
      if (i) await this.sleep(200);
      const shot = await this.cdp.call('Page.captureScreenshot', { format: 'png' });
      const buf = Buffer.from(String(shot.data || ''), 'base64');
      if (!buf.length) return { error: '截图是空的' };
      pngs.push(buf);
    }
    const last = pngs[pngs.length - 1];
    if (last.length > MAX_PREVIEW_BYTES) return { error: `截图 ${Math.round(last.length / 1024)}KB，太大（上限 ${Math.round(MAX_PREVIEW_BYTES / 1_000_000)}MB）；把 width / height 调小再试` };
    const grids = pngs.map((buf) => analyzePng(buf)).map((p) => p && p.grid);
    const delta = meanGridDelta(grids);
    // 探针的自动回传只覆盖开场。长按或点击之后重新取当前页面的错误。
    const initial = reports?.findLast(r => r.final) || reports?.at(-1);
    const live = reports ? await this.pageErrors(2000) : null;
    const probeReport = live ? { ...initial, errors: live.errors, rejections: live.rejections, consoleErrors: live.console } : null;
    const pixels = analyzePng(last);
    const page = describePage(probeReport, pixels, { renderer: this.renderer });
    const motion = delta == null ? '' : `\n帧差 ${delta}（${n} 张，间隔 200ms，真实时间）。图只附最后一张。`;
    return {
      mediaType: 'image/png', base64: last.toString('base64'), bytes: last.length, width: w, height: h,
      page: `${page}${motion}`, errorCount: pageErrorCount(probeReport), delta, frames: n, renderer: this.renderer,
    };
  }

  async pageErrors(timeout) {
    const raw = await this.cdp.call('Runtime.evaluate', { expression: PAGE_ERRORS_EXPR, returnByValue: true }, timeout);
    try {
      const data = JSON.parse(raw.result?.value);
      return pageErrorCount(data) === null ? null : data;
    } catch { return null; }
  }

  /** CDP 调用出错后：连接已经断了（回包太大、套接字出错）就把浏览器整个收掉，下次 ensure 重新起。返回是不是断了。 */
  async recover() {
    if (this.cdp && this.cdp.dead) { await this.killBrowser(); return true; }
    return false;
  }

  /** 视口尺寸变了就告诉浏览器。同一个会话里换宽 / 窄窗口原来是不生效的（尺寸一直停在第一次那一档）。 */
  async applyViewport(width, height) {
    if (this.viewport && this.viewport.w === width && this.viewport.h === height) return;
    await this.cdp.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    this.viewport = { w: width, h: height };
  }

  /** 页面里的 zq 喊话（读像素）：截当前画面、算好，回话。 */
  async onZqCall(payload) {
    let req;
    try { req = JSON.parse(payload); } catch { return; }
    let out;
    try { out = { value: await this.zqOp(req.op, req.args || {}) }; }
    catch (e) { out = { error: String((e && e.message) || e) }; }
    try { await this.cdp.call('Runtime.evaluate', { expression: `window.__zqDone(${Number(req.id) || 0}, ${JSON.stringify(JSON.stringify(out))})` }, 5000); }
    catch { /* 页面已经跳走，或者脚本超时被停了 */ }
  }

  async zqOp(op, args) {
    const left = () => Math.max(1000, this.deadline - Date.now());
    if (op === 'grab') {
      const shot = await this.cdp.call('Page.captureScreenshot', { format: 'png' }, left());
      const img = decodePng(Buffer.from(String(shot.data || ''), 'base64'));
      if (!img) throw new Error('截图认不了（只认 8 位 RGB / RGBA、不隔行的 PNG）');
      const box = args && [args.x, args.y, args.w, args.h].every((n) => Number.isFinite(Number(n))) ? { x: Number(args.x), y: Number(args.y), w: Number(args.w), h: Number(args.h) } : null;
      const part = box ? cropImage(img, box) : img;
      const id = ++this.frameSeq;
      this.frames.set(id, part);
      if (this.frames.size > 96) this.frames.delete(this.frames.keys().next().value);
      return { id, w: part.width, h: part.height };
    }
    const frame = (id) => { const img = this.frames.get(Number(id)); if (!img) throw new Error('这个像素句柄已经不在了（每次 check_page 重新取）'); return img; };
    if (op === 'luma') return pixelLuma(frame(args.id));
    if (op === 'diff') return pixelDiff(frame(args.a), frame(args.b), args.threshold);
    if (op === 'shimmer') return pixelShimmer((args.ids || []).map(frame), args.threshold);
    throw new Error(`不认识的检查操作 ${op}`);
  }

  /**
   * 在页面里跑一段检查脚本（第二百六十七轮）。返回 { value, errors, renderer, width, height, shot } 或 { error }。
   * 脚本在页面里跑（不是 Node 里）；返回值在页面里就序列化并限长，再带回来。
   */
  async check({ path: rel, url, script, actions = [], signal, width = 1200, height = 900, timeoutMs = 90_000, screenshot = true }) {
    const body = String(script ?? '').trim();
    if (!body) return { error: '没有给检查脚本（script）' };
    const w = Math.min(2000, Math.max(320, Number(width) || 1200));
    const h = Math.min(2000, Math.max(240, Number(height) || 900));
    const deadline = Date.now() + timeoutMs;
    const left = () => Math.max(1000, deadline - Date.now());
    let off = () => {};
    try {
      await this.ensure(w, h);
      let target = url;
      if (!target) {
        const page = await this.pageUrl(rel);
        if (page.error) return page;
        target = page.url;
      }
      const loaded = this.cdp.once('Page.loadEventFired', Math.min(timeoutMs, 15_000));
      await this.cdp.call('Page.navigate', { url: target });
      await loaded;
      this.opened = true;
      // 等页面启动完（探针在加载完 1.5 秒后回传）：脚本一上来就点按钮，页面还没接上事件就白点了
      const bootEnd = Date.now() + Math.min(3000, timeoutMs);
      for (;;) {
        const done = await this.cdp.call('Runtime.evaluate', { expression: 'window.__zhiquProbeDone === true', returnByValue: true }, 2000).catch(() => null);
        if (!done || (done.result && done.result.value === true) || Date.now() >= bootEnd) break;
        await this.sleep(100);
      }
      await this.act(actions, { signal, deadline });
      // 读像素的检查通道：页面里喊一声（__zqCall），这边截当前画面算好回话（__zqDone）
      this.frames = new Map(); this.frameSeq = 0; this.deadline = deadline;
      await this.cdp.call('Runtime.addBinding', { name: '__zqCall' });
      off = this.cdp.on('Runtime.bindingCalled', (p) => { if (p && p.name === '__zqCall') this.onZqCall(p.payload); });
      try {
        return await this.runScript(body, w, h, screenshot, left);
      } finally {
        // 脚本跑完、出错、没 return、超时，订阅和截下的画面都要收掉（顾问照出来的：原来只有成功和抛异常两条路收了）
        off(); this.frames.clear();
      }
    } catch (e) {
      if (await this.recover()) return { error: '和浏览器的连接断了（回包太大或浏览器崩了），这一次没有结果；下一次会重新起浏览器。' };
      const msg = String((e && e.message) || e);
      if (/超时/.test(msg)) {
        try { await this.cdp.call('Runtime.terminateExecution', {}, 3000); } catch { /* 已经停了或连接断了 */ }
        return { error: `检查脚本超时（${Math.round(timeoutMs / 1000)} 秒）已经停下。脚本里可能有死循环或等不到的条件；这个页面已经作废，下一次会重新加载。` };
      }
      return { error: `检查没做成：${msg}` };
    }
  }

  /** 注入 zq、跑脚本、照实说各种情况、带页面报错和可选的截图。订阅与截下画面的收尾在 check 的 finally 里。 */
  async runScript(body, w, h, screenshot, left) {
    await this.cdp.call('Runtime.evaluate', { expression: ZQ_SCRIPT }, left());
      const r = await this.cdp.call('Runtime.evaluate', { expression: checkExpression(body), awaitPromise: true, returnByValue: true }, left());
      if (r.exceptionDetails) {
        const d = r.exceptionDetails;
        return { error: `检查脚本没跑起来：${String((d.exception && d.exception.description) || d.text || '未知错误').slice(0, 600)}` };
      }
      const text = r.result && r.result.value;
      if (typeof text !== 'string') return { error: '检查脚本没有返回结果（页面可能已经跳走）' };
      const out = JSON.parse(text);
      if (out.__zqError) return { error: `检查脚本出错：${out.__zqError}` };
      if (out.__zqUndefined) return { error: '检查脚本没有 return 任何值（要 return 一个能写成 JSON 的值）' };
      const value = JSON.parse(out.__zqValue);
      const errors = await this.pageErrors(left());
      let shot = null;
      if (screenshot) {
        const png = await this.cdp.call('Page.captureScreenshot', { format: 'png' }, left());
        const buf = Buffer.from(String(png.data || ''), 'base64');
        if (!buf.length) return { error: '截图是空的' };
        if (buf.length > MAX_PREVIEW_BYTES) return { error: `截图 ${Math.round(buf.length / 1024)}KB，太大（上限 ${Math.round(MAX_PREVIEW_BYTES / 1_000_000)}MB）；把 width / height 调小再试` };
        shot = { mediaType: 'image/png', base64: buf.toString('base64'), bytes: buf.length, width: w, height: h };
      }
      return { value, errors, renderer: this.renderer, width: w, height: h, shot };
  }
  async close() {
    await this.killBrowser();
    if (this.site) { await this.site.close().catch(() => {}); this.site = null; }
  }
}

/**
 * 截一张页面。rel 相对工作区，可以是 .html 文件，也可以是带 index.html 的目录。
 * 返回 { mediaType, base64, bytes, width, height } 或 { error }。
 * 系统 WebKit 走这一次一开一关。Chrome 的预览由 PreviewSession 留到回合结束。
 */
export async function screenshotPage({ root, rel, width = 1200, height = 900, chrome, timeoutMs, actions = [], frames = 1 }) {
  const realRoot = fs.realpathSync(root);
  const file = path.resolve(realRoot, previewPath(rel) || '.');
  if (!inside(realRoot, file)) return { error: '只能预览工作区里的文件' };
  const page = fs.existsSync(file) && fs.statSync(file).isDirectory() ? path.join(file, 'index.html') : file;
  if (!fs.existsSync(page)) return { error: `找不到要预览的文件：${rel}` };
  if (!/\.html?$/i.test(page)) return { error: '只支持预览 .html 文件（目录的话里面要有 index.html）' };
  const w = Math.min(2000, Math.max(320, Number(width) || 1200));
  const h = Math.min(2000, Math.max(240, Number(height) || 900));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-preview-'));
  const out = path.join(work, 'shot.png');
  const n = Math.min(4, Math.max(1, Math.round(Number(frames) || 1)));
  const site = await serveDir(realRoot, { probe: true });
  try {
    const relUrl = path.relative(realRoot, page).split(path.sep).map(encodeURIComponent).join('/');
    const shot = await shoot({ chrome, url: `http://127.0.0.1:${site.port}/${relUrl}${(rel || '').slice(previewPath(rel).length)}`, out, width: w, height: h, timeoutMs, actions, frames: n });
    if (shot.error) return { error: shot.error };
    const buf = fs.readFileSync(out);
    if (!buf.length) return { error: '截图是空的' };
    // 图按固定 token 估，不按 base64 字数。上限只挡异常的大图，正常一屏要过得去
    if (buf.length > MAX_PREVIEW_BYTES) return { error: `截图 ${Math.round(buf.length / 1024)}KB，太大（上限 ${Math.round(MAX_PREVIEW_BYTES / 1_000_000)}MB）；把 width / height 调小再试` };
    // 连拍：前面的几张在 out.1 … out.N-1（助手按这个名字写）。帧差用亮度格算，图只给最后一张
    const all = [];
    for (let i = 1; i < n; i++) { const f = `${out}.${i}`; if (fs.existsSync(f)) all.push(fs.readFileSync(f)); }
    all.push(buf);
    const delta = meanGridDelta(all.map((b) => analyzePng(b)).map((p) => p && p.grid));
    // 最后一份完整的（加载完那份）优先；没有就用加载中的那份
    const reports = site.reports;
    const probeReport = [...reports].reverse().find((r) => r.final) || reports[reports.length - 1] || null;
    // 渲染器照页面里读到的写（第二百六十六轮：原来这里写死「软件渲染」，系统 WebKit 实际是硬件）
    const renderer = rendererLabelOf(probeReport && probeReport.renderer);
    const motion = delta == null ? '' : `\n帧差 ${delta}（${all.length} 张，间隔 200ms，真实时间）。图只附最后一张。`;
    return { mediaType: 'image/png', base64: buf.toString('base64'), bytes: buf.length, width: w, height: h,
      page: `${describePage(probeReport, analyzePng(buf), { renderer })}${motion}`, errorCount: probeReport?.final ? pageErrorCount(probeReport) : null, delta, frames: all.length, renderer };
  } finally {
    await site.close().catch(() => {});
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* 同上 */ }
  }
}
