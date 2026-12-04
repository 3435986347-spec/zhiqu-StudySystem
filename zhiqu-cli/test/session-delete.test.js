import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SessionStore } from '../src/session.js';
import { deleteLocalSession } from '../src/host/session-history.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-delete-session-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new SessionStore(root);
  for (const id of ['cli-first', 'cli-keep']) {
    store.adopt(id, { title: id });
    store.append(id, { type: 'message', message: { role: 'user', content: id } });
  }
  fs.mkdirSync(store.blobDir('cli-first'), { recursive: true });
  fs.writeFileSync(path.join(store.blobDir('cli-first'), 'screen.png'), 'image');
  fs.writeFileSync(path.join(root, 'project.txt'), 'keep workspace');
  return { root, store };
}

test('delete one local session removes its record/assets/index only and fixes lastSessionId', t => {
  const {root, store} = fixture(t);
  store.touch('cli-first');
  assert.equal(store.last().id, 'cli-first');
  assert.deepEqual(deleteLocalSession(root, 'cli-first'), { deleted: 'cli-first' });
  assert.equal(fs.existsSync(store.file('cli-first')), false, '删除回执不能只隐藏索引，真实会话文件必须已删');
  assert.equal(fs.existsSync(path.dirname(store.blobDir('cli-first'))), false);
  assert.deepEqual(store.list().map(s => s.id), ['cli-keep']);
  assert.equal(store.last().id, 'cli-keep');
  assert.equal(fs.readFileSync(path.join(root, 'project.txt'), 'utf8'), 'keep workspace');
  assert.equal(store.load('cli-keep').messages[0].content, 'cli-keep');
});

test('live turn locks block deletion even if stale or owned by this process', t => {
  const {root, store} = fixture(t);
  const lock = store.file('cli-first').replace(/\.jsonl$/, '.turn.lock');
  fs.writeFileSync(lock, JSON.stringify({pid:process.pid,who:'cli'}));
  fs.utimesSync(lock, new Date(0), new Date(0));
  const before = fs.readFileSync(store.file('cli-first'));
  assert.throws(() => deleteLocalSession(root, 'cli-first'), /运行|生成|使用/);
  assert.deepEqual(fs.readFileSync(store.file('cli-first')), before);
  assert.ok(store.list().some(s => s.id === 'cli-first'));
});

test('unknown/corrupt locks and occupied index locks fail closed and retain record', t => {
  const {root, store} = fixture(t);
  const lock = store.file('cli-first').replace(/\.jsonl$/, '.turn.lock');
  fs.writeFileSync(lock, 'not-json');
  assert.throws(() => deleteLocalSession(root, 'cli-first'), /运行|锁|使用/);
  fs.rmSync(lock);
  fs.writeFileSync(store.index + '.lock', '');
  assert.throws(() => deleteLocalSession(root, 'cli-first'), /索引|使用|修改/);
  assert.ok(fs.existsSync(store.file('cli-first')));
  assert.ok(store.list().some(s => s.id === 'cli-first'));
});

test('invalid IDs, symlinked metadata/record/resources and corrupt index cannot delete project files', t => {
  const {root, store} = fixture(t);
  for (const id of ['../project', '', 'a/b']) assert.throws(() => deleteLocalSession(root,id), /编号|id/);
  const original = fs.readFileSync(store.file('cli-first'));
  fs.rmSync(store.file('cli-first'));
  fs.symlinkSync(path.join(root, 'project.txt'), store.file('cli-first'));
  assert.throws(() => deleteLocalSession(root,'cli-first'), /链接|安全/);
  fs.rmSync(store.file('cli-first')); fs.writeFileSync(store.file('cli-first'),original);
  fs.rmSync(path.dirname(store.blobDir('cli-first')), {recursive:true});
  fs.symlinkSync(root, path.dirname(store.blobDir('cli-first')), 'dir');
  assert.throws(() => deleteLocalSession(root,'cli-first'), /链接|安全/);
  fs.rmSync(path.dirname(store.blobDir('cli-first')));
  const index = fs.readFileSync(store.index); fs.rmSync(store.index);
  fs.symlinkSync(path.join(root, 'project.txt'),store.index);
  assert.throws(() => deleteLocalSession(root,'cli-first'), /链接|安全/);
  fs.rmSync(store.index); fs.writeFileSync(store.index,'broken');
  assert.throws(() => deleteLocalSession(root,'cli-first'), /索引/);
  assert.deepEqual(fs.readFileSync(store.file('cli-first')),original);
  fs.writeFileSync(store.index,index);
  const metadata=store.dir, moved=metadata+'-real'; fs.renameSync(metadata,moved); fs.symlinkSync(moved,metadata,'dir');
  assert.throws(() => deleteLocalSession(root,'cli-first'), /链接|安全/);
  assert.equal(fs.readFileSync(path.join(root,'project.txt'),'utf8'),'keep workspace');
});

test('deleting orphan record works without setup index and never follows asset symlinks', t => {
  const {root, store} = fixture(t);
  const outside=path.join(root,'project.txt');
  fs.symlinkSync(outside,path.join(store.blobDir('cli-first'),'outside'));
  fs.rmSync(store.index);
  assert.deepEqual(deleteLocalSession(root,'cli-first'),{deleted:'cli-first'});
  assert.equal(fs.existsSync(store.file('cli-first')),false);
  assert.equal(fs.readFileSync(outside,'utf8'),'keep workspace');
  assert.ok(fs.existsSync(store.file('cli-keep')));
});

test('one-shot host protocol returns validated receipt; rejected requests never report success', t => {
  const {root, store}=fixture(t);
  const host=fileURLToPath(new URL('../src/host/session-history.js',import.meta.url));
  const run=request=>spawnSync(process.execPath,[host],{input:JSON.stringify(request)+'\n',encoding:'utf8',timeout:5000});
  const wrong=run({action:'anything',root,id:'cli-first'});
  assert.equal(wrong.status,1);
  assert.match(wrong.stdout,/error/);
  assert.ok(fs.existsSync(store.file('cli-first')));
  const good=run({action:'deleteSession',root,id:'cli-first'});
  assert.equal(good.status,0,good.stderr);
  assert.deepEqual(JSON.parse(good.stdout),{deleted:'cli-first'});
  assert.equal(fs.existsSync(store.file('cli-first')),false);
  const absent=run({action:'deleteSession',root,id:'missing'});
  assert.equal(absent.status,1);
  assert.match(absent.stdout,/error/);
});
