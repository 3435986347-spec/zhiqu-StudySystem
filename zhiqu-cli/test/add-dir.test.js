// /add-dir：加进来的目录（多工作区）—— 读得到、写不写得看用户有没有明说。
//
// 这是动安全边界的地方，所以判据分两半：
//   **放行**：加进来的目录里的文件读得到（--write 才写得进去）；
//   **不放行**：没加进来的目录照旧读不到；软链跳出去照旧跳不出去；
//              加进来的目录自己的 .git / .zhiqu 照旧碰不得；只读目录里写不了。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LocalTools } from '../src/tools/local.js';
import { Reason } from '../src/tools/guard.js';
import { tmpdir } from './helpers.js';

function setup({ writable = false } = {}) {
  const root = tmpdir();
  const extra = tmpdir();
  fs.writeFileSync(path.join(root, 'in-workspace.js'), '在工作区里\n');
  fs.writeFileSync(path.join(extra, 'added.js'), '加进来的目录里\n');
  fs.writeFileSync(path.join(extra, 'key.pem'), '不该读到的\n');
  fs.mkdirSync(path.join(extra, '.git'), { recursive: true });
  fs.writeFileSync(path.join(extra, '.git', 'config'), '[core]\n');
  // 加进来的目录里有一个指向外面的软链：跳出去照样不行
  const outside = tmpdir();
  fs.writeFileSync(path.join(outside, 'outside.js'), '外面的\n');
  fs.symlinkSync(path.join(outside, 'outside.js'), path.join(extra, 'escape.js'));
  const tools = new LocalTools({ root, extraRoots: [] });
  const added = tools.addRoot(extra, { writable });
  return { root, extra, outside, tools, added };
}

test('加进来的目录：读得到里面的文件', () => {
  const { tools, extra } = setup();
  const r = tools.readFile({ path: path.join(extra, 'added.js') });
  assert.equal(r.error, undefined, r.error);
  assert.match(r.content, /加进来的目录里/);
});

test('加进来的目录是只读的：往里写要用户明说 --write', () => {
  const { tools, extra } = setup({ writable: false });
  const w = tools.changeTarget(path.join(extra, 'new.js'));
  assert.ok(w.error, '只读目录竟然能写');
  assert.match(w.error, /只读/);
});

test('加了 --write：那个目录里就能写了', () => {
  const { tools, extra } = setup({ writable: true });
  const w = tools.changeTarget(path.join(extra, 'new.js'));
  assert.equal(w.error, undefined, w.error);
});

test('没加进来的目录照旧读不到（边界没有因为加目录而变宽）', () => {
  const { tools, outside } = setup();
  const r = tools.readFile({ path: path.join(outside, 'outside.js') });
  assert.ok(r.error, '没加的目录竟然读到了');
  assert.match(r.error, /工作区范围/);
});

test('加进来的目录里的软链跳到外面，照旧跳不出去', () => {
  const { tools, extra } = setup();
  const r = tools.readFile({ path: path.join(extra, 'escape.js') });
  assert.ok(r.error, '软链跳出去了');
  assert.match(r.error, /符号链接|工作区范围/);
});

test('加进来的目录自己的 .git 照旧碰不得', () => {
  const { tools, extra } = setup({ writable: true });
  const w = tools.changeTarget(path.join(extra, '.git', 'config'));
  assert.ok(w.error, '.git 里的文件竟然能改');
  assert.match(w.error, /\.git|保护/);
});

test('工作区自己的软链跳出去，照旧跳不出去（老规矩没变）', () => {
  const { root, tools, outside } = setup();
  fs.symlinkSync(path.join(outside, 'outside.js'), path.join(root, 'escape.js'));
  const r = tools.readFile({ path: 'escape.js' });
  assert.ok(r.error, '软链跳出去了');
});

test('工作区里 ../ 跑出去，照旧跑不出去', () => {
  const { root, tools } = setup();
  const r = tools.readFile({ path: '../etc/passwd' });
  assert.ok(r.error, '相对路径跑出去了');
  assert.match(r.error, /工作区范围/);
});

test('加进来的目录去掉之后就又读不到了', () => {
  const { tools, extra } = setup();
  assert.equal(tools.readFile({ path: path.join(extra, 'added.js') }).error, undefined);
  const gone = tools.removeRoot(extra);
  assert.equal(gone.error, undefined, gone.error);
  assert.ok(tools.readFile({ path: path.join(extra, 'added.js') }).error, '去掉之后还读得到');
});

test('加进来的目录不能和工作区重复，也不能加两次', () => {
  const { tools, extra, root } = setup();
  assert.match(tools.addRoot(root).error, /已经在工作区/);
  assert.match(tools.addRoot(extra).error, /已经加过/);
});

test('不存在的目录加不进来', () => {
  const { tools } = setup();
  assert.match(tools.addRoot('/tmp/这个目录不存在-xyz').error, /不在/);
});

test('文件不是目录，加不进来', () => {
  const { tools, root } = setup();
  assert.match(tools.addRoot(path.join(root, 'in-workspace.js')).error, /不是一个目录/);
});

test('扩展名白名单照旧管着加进来的目录（别把密钥读进上下文）', () => {
  const { tools, extra } = setup();
  const r = tools.readFile({ path: path.join(extra, 'key.pem') });
  assert.ok(r.error, '读到了白名单外的文件');
  assert.match(r.error, /允许清单/);
});
