import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WorkspaceSnapshots } from '../src/snapshots.js';
import { runTurn } from '../src/agent.js';
import { slash } from '../src/cli.js';
import { SLASH_COMMANDS } from '../src/commands.js';
import { SessionStore } from '../src/session.js';
import { LocalTools } from '../src/tools/local.js';
import { fakeApi, fakeUi, tmpdir, write } from './helpers.js';

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (root, rel) => fs.existsSync(path.join(root, rel));

function captureOk(snapshots) {
  const r = snapshots.capture();
  assert.equal(r.error, undefined, r.error);
  return r.commit;
}

test('快照恢复修改、新建和删除；忽略文件原样保留，不碰项目自己的 .git', () => {
  const root = tmpdir();
  write(root, 'a.txt', 'old\n');
  write(root, 'b.txt', 'bring me back\n');
  write(root, '.gitignore', 'ignored.txt\n');
  write(root, 'ignored.txt', 'user data\n');
  const userGit = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
  assert.equal(userGit.status, 0, userGit.stderr);
  assert.equal(spawnSync('git', ['add', 'a.txt'], { cwd: root }).status, 0);
  const gitFiles = ['HEAD', 'config', 'index'].map((rel) => [rel, fs.readFileSync(path.join(root, '.git', rel))]);

  const snapshots = new WorkspaceSnapshots(root);
  const first = captureOk(snapshots);
  assert.ok(first, '第一轮开始时有基线提交');
  assert.ok(exists(root, '.zhiqu/snapshots/repo'));
  write(root, 'a.txt', 'changed by agent\n');
  write(root, 'new.txt', 'remove me\n');
  fs.rmSync(path.join(root, 'b.txt'));

  const r = snapshots.undo();
  assert.equal(r.error, undefined, r.error);
  assert.equal(read(root, 'a.txt'), 'old\n');
  assert.equal(read(root, 'b.txt'), 'bring me back\n');
  assert.equal(exists(root, 'new.txt'), false);
  // 第三百零一轮 F58：快照之后新建的未跟踪文件不再 unlink，挪进 .zhiqu/trash/<时间>/，能恢复。
  const trashRoot = path.join(root, '.zhiqu', 'trash');
  assert.ok(fs.existsSync(trashRoot), '没有回收站目录');
  const stamps = fs.readdirSync(trashRoot);
  assert.equal(stamps.length, 1, '回收站里应当只有这一次的目录：' + JSON.stringify(stamps));
  assert.equal(read(root, path.join('.zhiqu', 'trash', stamps[0], 'new.txt')), 'remove me\n',
    '被恢复掉的未跟踪文件没有进回收站');
  assert.equal(read(root, 'ignored.txt'), 'user data\n');
  for (const [rel, before] of gitFiles) assert.deepEqual(fs.readFileSync(path.join(root, '.git', rel)), before, `.git/${rel} 不变`);
});

test('每一轮开始都留一个点：连续 undo 依次回到上一轮、再上一轮', () => {
  const root = tmpdir();
  write(root, 'a.txt', '0\n');
  const snapshots = new WorkspaceSnapshots(root);
  captureOk(snapshots);
  write(root, 'a.txt', '1\n');
  const second = captureOk(snapshots);
  write(root, 'a.txt', '2\n');

  assert.equal(snapshots.undo().error, undefined);
  assert.equal(read(root, 'a.txt'), '1\n');
  assert.equal(snapshots.undo().error, undefined);
  assert.equal(read(root, 'a.txt'), '0\n');
  assert.ok(second);
  assert.match(snapshots.undo().error, /没有/);
});

test('undo 后接着做：新快照从恢复点继续，不把旧未来又写回来', () => {
  const root = tmpdir();
  write(root, 'a.txt', '0\n');
  const snapshots = new WorkspaceSnapshots(root);
  captureOk(snapshots);
  write(root, 'a.txt', 'old future\n');
  captureOk(snapshots);
  write(root, 'a.txt', 'bad\n');
  assert.equal(snapshots.undo().error, undefined);
  assert.equal(read(root, 'a.txt'), 'old future\n');
  write(root, 'a.txt', 'new future\n');
  captureOk(snapshots);
  write(root, 'a.txt', 'bad again\n');
  assert.equal(snapshots.undo().error, undefined);
  assert.equal(read(root, 'a.txt'), 'new future\n');
});

function makeCtx(replies) {
  const root = tmpdir();
  const store = new SessionStore(root);
  return {
    ui: fakeUi(), api: fakeApi(replies), root, mode: 'auto', maxRounds: 10,
    local: new LocalTools({ root }), store, session: store.create(), messages: [],
    allow: { write: false, run: false, delete: false, mcp: new Set() }, usage: { prompt: 0, completion: 0 }, changedFiles: new Set(),
    system: { text: 's' }, instructionsText: '', skillsText: '', skills: [], remoteTools: [], model: { id: 1, label: 'm', effectiveContextWindow: 64000 },
    snapshots: new WorkspaceSnapshots(root),
  };
}

test('runTurn 开工前自动快照，/undo 撤掉这一轮的文件改动但不撤会话', async () => {
  const ctx = makeCtx([{ calls: [{ name: 'write_file', args: { path: 'made.txt', content: 'new\n' } }] }, { text: '写好了' }]);
  await runTurn(ctx, '写一个文件');
  assert.equal(read(ctx.root, 'made.txt'), 'new\n');
  const messages = ctx.messages.length;
  await slash(ctx, '/undo');
  assert.equal(exists(ctx.root, 'made.txt'), false);
  assert.equal(ctx.messages.length, messages, '会话不撤回');
  assert.match(ctx.ui.text(), /回到上一轮/);
});

test('/rewind：退到某一句之前，文件回到那一句开工时的快照，后面的话不再留在会话里', async () => {
  const ctx = makeCtx([{ text: '第一句做完' }]);
  write(ctx.root, 'keep.txt', 'base\n');
  await runTurn(ctx, '先留着这个文件');
  write(ctx.root, 'keep.txt', 'after first\n');
  ctx.api = fakeApi([{ calls: [{ name: 'write_file', args: { path: 'later.txt', content: 'gone\n' } }] }, { text: '第二句做完' }]);
  await runTurn(ctx, '再写一个文件');
  assert.equal(read(ctx.root, 'later.txt'), 'gone\n');
  await slash(ctx, '/rewind 1');
  assert.equal(exists(ctx.root, 'later.txt'), false, '第二句新建的文件要收回去');
  assert.equal(read(ctx.root, 'keep.txt'), 'base\n', '文件要回到第一句开工时');
  assert.equal(ctx.messages.filter((m) => m.role === 'user' && m.content === '再写一个文件').length, 0);
  assert.match(ctx.ui.text(), /先留着这个文件/);
});

test('/undo 在命令菜单里；没有快照时照实说，不叫模型', async () => {
  assert.ok(SLASH_COMMANDS.some((c) => c.name === '/undo'));
  const ctx = makeCtx([{ text: '不该调用' }]);
  await slash(ctx, '/undo');
  assert.match(ctx.ui.text(), /没有/);
  assert.equal(ctx.api.requests.length, 0);
});

test('回收站是软链时：未跟踪文件保留，工作区外不建目录（第三百零一轮 F58 复核）', () => {
  const root = tmpdir();
  write(root, 'a.txt', '0\n');
  const snapshots = new WorkspaceSnapshots(root);
  captureOk(snapshots);
  write(root, 'user-note.md', 'keep me\n');
  const outside = tmpdir();
  fs.mkdirSync(path.join(root, '.zhiqu'), { recursive: true });
  fs.symlinkSync(outside, path.join(root, '.zhiqu', 'trash'));

  const r = snapshots.undo();
  assert.equal(r.error, undefined, r.error);
  assert.equal(exists(root, 'user-note.md'), true, '回收站是软链时文件被删/移走了');
  assert.deepEqual(fs.readdirSync(outside), [], '在回收站指向的工作区外建了东西');
});

test('没有未跟踪文件时 /undo 不建空的回收站目录（第三百零一轮 F58 复核）', () => {
  const root = tmpdir();
  write(root, 'a.txt', '0\n');
  const snapshots = new WorkspaceSnapshots(root);
  captureOk(snapshots);
  write(root, 'a.txt', '1\n');
  const r = snapshots.undo();
  assert.equal(r.error, undefined, r.error);
  assert.equal(fs.existsSync(path.join(root, '.zhiqu', 'trash')), false, '没有文件要挪也建了回收站');
});
