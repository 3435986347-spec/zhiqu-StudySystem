// 页面预览截图（第一百三十四轮）：模型写完 HTML 自己看一眼渲染结果。
// 用一个假的「浏览器」脚本代替真 Chrome（真 Chrome 在 CI / 别的机器上不一定有），
// 盯的是：静态服务只给工作区里的文件、路径跳不出去、截图真的生成、太大的图会被拒。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findChrome, screenshotPage, serveDir, DEFAULT_TIMEOUT_MS, MAX_PREVIEW_BYTES, webKitHelperPath } from '../src/tools/preview.js';
import { tmpdir, write } from './helpers.js';

// 1x1 的透明 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** 假浏览器：把 --screenshot= 指的文件写出来，参数不对就非 0 退出。 */
function fakeChrome(dir, { bytes = PNG, fail = false } = {}) {
  const file = path.join(dir, 'fake-chrome.mjs');
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
const out = (args.find((a) => a.startsWith('--screenshot=')) || '').slice('--screenshot='.length);
const url = args.find((a) => a.startsWith('http://127.0.0.1:'));
${fail ? "process.stderr.write('boom\\n'); process.exit(7);" : `
if (!out || !url) { process.stderr.write('参数不对\\n'); process.exit(2); }
// 真的去取一次：证明静态服务在跑、页面取得到
const res = await fetch(url);
if (!res.ok) { process.stderr.write('取不到页面 ' + res.status + '\\n'); process.exit(3); }
fs.writeFileSync(out, Buffer.from('${bytes.toString('base64')}', 'base64'));`}
`);
  fs.chmodSync(file, 0o755);
  return file;
}

/** 写出指定字节数的「截图」，用来卡上限，不必把整张图嵌进脚本。 */
function sizedChrome(dir, size) {
  const file = path.join(dir, `sized-${size}.mjs`);
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from 'node:fs';
const out = (process.argv.slice(2).find((a) => a.startsWith('--screenshot=')) || '').slice(13);
fs.writeFileSync(out, Buffer.alloc(${size}, 7));
`);
  fs.chmodSync(file, 0o755);
  return file;
}

test('找浏览器：ZHIQU_CHROME 优先，找不到就是 null（这个工具不下发）', () => {
  assert.equal(findChrome({ env: { ZHIQU_CHROME: '/x/chrome' }, platform: 'darwin', exists: (p) => p === '/x/chrome' }), '/x/chrome');
  assert.equal(findChrome({ env: {}, platform: 'darwin', exists: () => false }), null);
  const home = tmpdir();
  const helper = findChrome({ env: {}, platform: 'darwin', homedir: () => home, exists: (p) => p === '/usr/bin/swiftc' });
  assert.equal(helper, webKitHelperPath(() => home), '没有 Chrome.app 时应退回系统 WebKit');
  assert.equal(findChrome({ env: {}, platform: 'linux', exists: (p) => p === '/usr/bin/chromium' }), '/usr/bin/chromium');
});

test('静态服务：只给工作区里的文件，跳出工作区的一律 403', async (t) => {
  const root = tmpdir();
  write(root, 'index.html', '<h1>hi</h1>');
  // 工作区里的软链指到工作区外：词法前缀还在工作区里，真正读之前必须 realpath 再判（第三百零一轮 F57）。
  const outside = tmpdir();
  write(outside, 'secret.txt', 'TOP-SECRET-TOKEN\n');
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'));
    fs.symlinkSync(outside, path.join(root, 'leakdir'));
  } catch {
    return t.skip('这台机器不能建软链，跳过后面的软链判据');
  }
  const site = await serveDir(root);
  try {
    const ok = await fetch(`http://127.0.0.1:${site.port}/index.html`);
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /hi/);
    const missing = await fetch(`http://127.0.0.1:${site.port}/nope.html`);
    assert.equal(missing.status, 404);
    // 编码过的 ../ 也要挡住：URL 会先把 %2e 归一成 .，两种结果都不能是 200
    const escape = await fetch(`http://127.0.0.1:${site.port}/%2e%2e/%2e%2e/etc/passwd`);
    assert.notEqual(escape.status, 200, '路径跳出了工作区');
    assert.doesNotMatch(await escape.text(), /root:/);
    const leaked = await fetch(`http://127.0.0.1:${site.port}/leak.txt`);
    assert.notEqual(leaked.status, 200, '软链指到工作区外，静态服务却给了 200');
    assert.doesNotMatch(await leaked.text(), /TOP-SECRET/);
    const leakedDir = await fetch(`http://127.0.0.1:${site.port}/leakdir/secret.txt`);
    assert.notEqual(leakedDir.status, 200, '目录软链指到工作区外，静态服务却给了 200');
    assert.doesNotMatch(await leakedDir.text(), /TOP-SECRET/);
  } finally { await site.close(); }
});

test('截图：真跑一遍「浏览器」把图写出来；不是 html、找不到、太大会照实说', async () => {
  const root = tmpdir();
  write(root, 'page.html', '<h1>页面</h1><script>document.title="x"</script>');
  write(root, 'notes.txt', 'not a page');
  const chrome = fakeChrome(tmpdir());

  const shot = await screenshotPage({ root, rel: 'page.html', chrome });
  assert.ok(shot.base64 && shot.mediaType === 'image/png', JSON.stringify(shot));
  assert.equal(shot.bytes, PNG.length);
  assert.equal(shot.width, 1200);

  const notHtml = await screenshotPage({ root, rel: 'notes.txt', chrome });
  assert.match(notHtml.error, /只支持预览 \.html/);

  const missing = await screenshotPage({ root, rel: 'nope.html', chrome });
  assert.match(missing.error, /找不到/);

  const escape = await screenshotPage({ root, rel: '../etc/passwd', chrome });
  assert.match(escape.error, /只能预览工作区里的文件/);

  const broken = await screenshotPage({ root, rel: 'page.html', chrome: fakeChrome(tmpdir(), { fail: true }) });
  assert.match(broken.error, /退出码 7|boom/);

  const okBig = await screenshotPage({ root, rel: 'page.html', chrome: sizedChrome(tmpdir(), 2_000_000) });
  assert.equal(okBig.bytes, 2_000_000, '比 1.5MB 大的正常截图不该被拒');
  const tooBig = await screenshotPage({ root, rel: 'page.html', chrome: sizedChrome(tmpdir(), MAX_PREVIEW_BYTES + 1) });
  assert.match(tooBig.error, /太大/, tooBig.error);
});

test('目录：里面有 index.html 就截它', async () => {
  const root = tmpdir();
  write(root, 'site/index.html', '<h1>首页</h1>');
  const shot = await screenshotPage({ root, rel: 'site', chrome: fakeChrome(tmpdir()) });
  assert.ok(shot.base64, JSON.stringify(shot));
});

test('浏览器进程没退干净：更新器子进程攥着 stderr 也不能把我们拖到超时', async () => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const dir = tmpdir();
  const pidFile = path.join(dir, 'orphan.pid');
  const chrome = path.join(dir, 'orphan-chrome.mjs');
  // 写图 → 起一个继承 stderr 的孤儿 → 自己退出。老代码等 close，会被这个孤儿拖死
  fs.writeFileSync(chrome, `#!/usr/bin/env node
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const a = process.argv.slice(2);
const out = (a.find((x) => x.startsWith('--screenshot=')) || '').slice(13);
fs.writeFileSync(out, Buffer.from('${PNG.toString('base64')}', 'base64'));
const kid = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)'], { stdio: ['ignore', 'ignore', 'inherit'] });
kid.unref();   // 不 unref 的话父进程自己也不会退，测的就不是「管道没关」这件事了
fs.writeFileSync(${JSON.stringify(pidFile)}, String(kid.pid));
`);
  fs.chmodSync(chrome, 0o755);
  const started = Date.now();
  try {
    const shot = await screenshotPage({ root, rel: 'p.html', chrome, timeoutMs: 20_000 });
    assert.ok(shot.base64, JSON.stringify(shot));
    assert.ok(Date.now() - started < 5_000, `等了 ${Date.now() - started}ms —— 还在等那个攥着管道的子进程`);
  } finally {
    try { process.kill(Number(fs.readFileSync(pidFile, 'utf8'))); } catch { /* 已经没了 */ }
  }
});

test('截图写完但进程被信号杀掉：文件在就算成功，不报「退出码 null」', async () => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const dir = tmpdir();
  const chrome = path.join(dir, 'kill-chrome.mjs');
  fs.writeFileSync(chrome, `#!/usr/bin/env node
import fs from 'node:fs';
const a = process.argv.slice(2);
const out = (a.find((x) => x.startsWith('--screenshot=')) || '').slice(13);
fs.writeFileSync(out, Buffer.from('${PNG.toString('base64')}', 'base64'));
process.kill(process.pid, 'SIGKILL');
`);
  fs.chmodSync(chrome, 0o755);
  const shot = await screenshotPage({ root, rel: 'p.html', chrome, timeoutMs: 10_000 });
  assert.ok(shot.base64, JSON.stringify(shot));
});

test('页面一直不结束：到点说「渲染超时」，不说退出码', async () => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const dir = tmpdir();
  const chrome = path.join(dir, 'hang-chrome.mjs');
  fs.writeFileSync(chrome, '#!/usr/bin/env node\nsetTimeout(() => {}, 60000);\n');
  fs.chmodSync(chrome, 0o755);
  const shot = await screenshotPage({ root, rel: 'p.html', chrome, timeoutMs: 800 });
  assert.match(shot.error, /渲染超时/, shot.error);
  assert.doesNotMatch(shot.error, /退出码 null/, shot.error);
});

test('默认给的时间：至少 90 秒（软件渲染的 3D 慢），模型还能自己申请更长', () => {
  assert.ok(DEFAULT_TIMEOUT_MS >= 90_000, `默认只有 ${DEFAULT_TIMEOUT_MS}ms —— 复杂 3D 页面会被当成超时`);
});

test('浏览器参数：不能带 --disable-gpu（会关掉 WebGL），软件渲染要显式允许', async () => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const dir = tmpdir();
  // 假浏览器把收到的参数写下来
  const chrome = path.join(dir, 'argv-chrome.mjs');
  fs.writeFileSync(chrome, `#!/usr/bin/env node
import fs from 'node:fs';
const a = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(path.join(dir, 'argv.json'))}, JSON.stringify(a));
const out = (a.find((x) => x.startsWith('--screenshot=')) || '').slice(13);
fs.writeFileSync(out, Buffer.from('${PNG.toString('base64')}', 'base64'));
`);
  fs.chmodSync(chrome, 0o755);
  await screenshotPage({ root, rel: 'p.html', chrome });
  const argv = JSON.parse(fs.readFileSync(path.join(dir, 'argv.json'), 'utf8'));
  assert.ok(!argv.includes('--disable-gpu'), '又带上了 --disable-gpu：GPU 进程被关掉，WebGL 页面会截成空白');
  assert.ok(argv.includes('--enable-unsafe-swiftshader'), '没有允许软件渲染：Chrome 129+ 会直接不给 WebGL 上下文');
  assert.ok(argv.some((a) => a.startsWith('--use-angle=swiftshader')), '没有指定 ANGLE 的软件后端');
  assert.ok(argv.some((a) => a.startsWith('--crash-dumps-dir=') && a.slice('--crash-dumps-dir='.length).length > 0),
    '崩溃上报目录没指到可写的临时目录：目录不可写时 Chrome 直接起不来');
  assert.ok(!argv.some((a) => a.startsWith('--virtual-time-budget=')), '还写着虚拟时间：timeout_seconds 不会多画出动画');
  // 用户 2026-11-13：「发起 preview_page 的时候提示找不到用于存储 chrome 的钥匙串」。
  // 我们把 HOME 换成了临时目录，Chrome 找不到 ~/Library/Keychains 就会去要 Chrome Safe Storage。
  assert.ok(argv.includes('--use-mock-keychain'), '没带 --use-mock-keychain：HOME 是临时目录，Chrome 会去找系统钥匙串并提示「找不到」');
  assert.ok(argv.includes('--password-store=basic'), '没带 --password-store=basic：还是会去读系统钥匙串');
});

test('没有 Chrome 时用系统 WebKit：参数是网址和输出文件，不去编译一个假路径', async () => {
  const root = tmpdir();
  write(root, 'p.html', '<h1>x</h1>');
  const dir = tmpdir();
  const chrome = path.join(dir, 'zhiqu-webkit-shot');
  fs.writeFileSync(chrome, `#!/usr/bin/env node
import fs from 'node:fs';
const [url, out] = process.argv.slice(2);
if (!url.startsWith('http://127.0.0.1:') || !out.endsWith('.png')) { process.stderr.write('参数不对\\n'); process.exit(2); }
fs.writeFileSync(out, Buffer.from('${PNG.toString('base64')}', 'base64'));
`);
  fs.chmodSync(chrome, 0o755);
  const shot = await screenshotPage({ root, rel: 'p.html', chrome, timeoutMs: 10_000 });
  assert.ok(shot.base64, JSON.stringify(shot));
});

test('预览分开处理本地 HTML 路径与查询、片段，仍拒绝工作区外文件',async()=>{
  const {PreviewSession}=await import('../src/tools/preview.js');
  const root=tmpdir(); write(root,'景 色/index.html','ok');
  const preview=new PreviewSession({root});
  try{
    const result=await preview.pageUrl('景 色/index.html?t=1.0&pause=1#scene');
    assert.ok(result.url,result.error);
    const url=new URL(result.url);
    assert.equal(decodeURIComponent(url.pathname),'/景 色/index.html');
    assert.equal(url.search+url.hash,'?t=1.0&pause=1#scene');
    assert.equal(await (await fetch(url)).text().then(t=>t.includes('ok')),true);
    assert.ok((await preview.pageUrl('../outside.html?t=1')).error);
  }finally{await preview.close();}
});
