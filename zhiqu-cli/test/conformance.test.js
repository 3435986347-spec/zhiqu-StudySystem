// 工作区安全规则的一致性用例 —— JS 这一侧。服务器端的 WorkspaceRulesConformanceTest（Java）跑同一份 JSON。
//
// 两边真正共用同一份事实（第二百八十五轮，审查报告 P2-5）：
//   共用文件里的 extensions / serverCommands / localCommands / gitReadOnly 就是生产用的那几份清单。
//   原来两个用例都拿文件里的列表去造 guard —— 改生产白名单，共用用例不会变红；
//   现在先断言「生产的那几份 == 共用文件里的那几份」，改一边另一边当场红。
//   命令行独有的两处放开（行内代码、git 的只读子命令）也写进共用文件了（localExec），只有这一侧跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceGuard, DEFAULT_EXTENSIONS } from '../src/tools/guard.js';
import { checkCommand, checkLocalCommand, DEFAULT_COMMANDS, LOCAL_DEFAULT_COMMANDS, GIT_READ_ONLY } from '../src/tools/execrules.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'conformance', 'workspace-rules.json'), 'utf8'));

/** 比清单只看内容，不看顺序。 */
const norm = (list) => [...(list || [])].map((x) => String(x).trim().toLowerCase()).filter(Boolean).sort();

function build(tmp, layout) {
  for (const [rel, content] of Object.entries(layout.files || {})) {
    const file = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === 'object' ? Buffer.alloc(content.bytes) : content);
  }
  for (const dir of layout.dirs || []) fs.mkdirSync(path.join(tmp, dir), { recursive: true });
  try {
    for (const [rel, target] of Object.entries(layout.symlinks || {})) fs.symlinkSync(target, path.join(tmp, rel));
    return true;
  } catch {
    return false;   // Windows 没有权限时跳过需要软链的用例
  }
}

test('生产的那几份清单与共用文件是同一份：改一边，另一边当场变红', () => {
  assert.deepEqual(norm(DEFAULT_EXTENSIONS), norm(fixture.extensions),
    'guard.js 的 DEFAULT_EXTENSIONS 与 conformance/workspace-rules.json 不一样 —— 生产白名单改了，共用文件也要改');
  assert.deepEqual(norm(DEFAULT_COMMANDS), norm(fixture.serverCommands),
    'execrules.js 的 DEFAULT_COMMANDS 与共用文件里的 serverCommands 不一样');
  assert.deepEqual(norm(LOCAL_DEFAULT_COMMANDS), norm(fixture.localCommands),
    'execrules.js 的 LOCAL_DEFAULT_COMMANDS 与共用文件里的 localCommands 不一样');
  assert.deepEqual(norm(GIT_READ_ONLY), norm(fixture.gitReadOnly),
    'execrules.js 的 GIT_READ_ONLY 与共用文件里的 gitReadOnly 不一样');
});

test('读 / 写路径：结论与共用用例一致（新建目录也一致）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiqu-conf-'));
  const symlinks = build(tmp, fixture.layout);
  const guard = new WorkspaceGuard(path.join(tmp, 'root'), { extensions: fixture.extensions, maxFileBytes: fixture.limits.maxFileBytes });
  const mismatches = [];
  let checked = 0;
  for (const c of fixture.read) {
    if (c.needsSymlink && !symlinks) continue;
    checked++;
    const got = guard.resolveReadable(c.path).reason;
    if (got !== c.expect) mismatches.push(`read ${JSON.stringify(c.path)} 期望 ${c.expect} 实际 ${got}`);
  }
  for (const c of fixture.write) {
    if (c.needsSymlink && !symlinks) continue;
    checked++;
    const got = guard.resolveWritable(c.path).reason;
    if (got !== c.expect) mismatches.push(`write ${JSON.stringify(c.path)} 期望 ${c.expect} 实际 ${got}`);
    if (c.newDirectories) {
      const dirs = guard.missingParents(c.path);
      if (JSON.stringify(dirs) !== JSON.stringify(c.newDirectories)) mismatches.push(`write ${c.path} 新建目录 期望 ${c.newDirectories} 实际 ${dirs}`);
    }
  }
  assert.ok(checked >= 25, `用例几乎没跑（${checked} 条）—— 空扫描和全绿长得一样`);
  assert.deepEqual(mismatches, []);
});

test('执行（服务器端那一层）：命令名与参数的结论与共用用例一致', () => {
  const mismatches = [];
  for (const c of fixture.exec) {
    const got = checkCommand(fixture.serverCommands, c.command, c.args).refusal;
    if (got !== c.expect) mismatches.push(`${c.command} ${JSON.stringify(c.args)} 期望 ${c.expect} 实际 ${got}`);
  }
  assert.ok(fixture.exec.length >= 25, `用例几乎没跑（${fixture.exec.length} 条）`);
  assert.deepEqual(mismatches, []);
});

test('执行（命令行那一层）：行内代码放开、git 只放只读子命令、删除只有 delete_file 一条路', () => {
  const mismatches = [];
  for (const c of fixture.localExec) {
    const got = checkLocalCommand(fixture.localCommands, c.command, c.args, { inlineCode: c.inlineCode !== false }).refusal;
    if (got !== c.expect) mismatches.push(`${c.command} ${JSON.stringify(c.args)} 期望 ${c.expect} 实际 ${got}`);
  }
  assert.ok(fixture.localExec.length >= 10, `命令行那一层的用例只有 ${fixture.localExec.length} 条 —— 扫空了？`);
  assert.deepEqual(mismatches, []);
});
