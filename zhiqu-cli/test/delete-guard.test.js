// 删除只有一条路（第二百八十五轮，审查报告 P2-3）：delete_file —— 一次一个、挪进 .zhiqu/trash/、能恢复。
//
// 原来这条规矩只按命令名守：rm 不在允许清单里，run_command 删不了；
// 但行内代码是另一条路 —— python3 -c "import shutil; shutil.rmtree('x')"、node -e "fs.rmSync('x')" 能删，
// 删了就没了，绕过了回收站。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCommand, checkLocalCommand, ExecRefusal, LOCAL_DEFAULT_COMMANDS } from '../src/tools/execrules.js';
import { LocalTools } from '../src/tools/local.js';
import { tmpdir } from './helpers.js';

const DELETES = [
  ['node', ['-e', "fs.rmSync('x')"]],
  ['node', ['-e', "require('fs').unlinkSync('x')"]],
  ['node', ['-e', "const { rmSync } = require('fs'); rmSync('x')"]],
  ['node', ["--eval=require('fs').rmSync('x')"]],
  ['python3', ['-c', "import shutil; shutil.rmtree('x')"]],
  ['python3', ['-c', "import os; os.remove('x')"]],
  ['python3', ['-c', "from pathlib import Path; Path('x').unlink()"]],
  ['node', ['-e', 'rm -rf x']],
  // 贴在短参数后面的代码也要进删除扫描（第三百零一轮 F23）
  ['python3', ['-cimport shutil; shutil.rmtree("x")']],
  ['python3', ['-Bcimport os; os.remove("x")']],
  ['node', ['-pfs.rmSync("x")']],
];

test('行内代码里不许删文件：删除只有 delete_file 一条路', () => {
  for (const [command, args] of DELETES) {
    const check = checkLocalCommand(LOCAL_DEFAULT_COMMANDS, command, args, { inlineCode: true });
    assert.equal(check.refusal, ExecRefusal.INLINE_DELETE, `${command} ${JSON.stringify(args)} —— 实际 ${check.refusal}`);
    assert.ok(check.arg, '要说清是哪儿被拒了');
  }
});

test('不是删除的行内代码照常放行（别把正常活儿也拒了）', () => {
  const ok = [
    ['node', ['-e', 'console.log(1)']],
    ['python3', ['-c', 'print(1)']],
    ['node', ['-e', 'fs.readFileSync("a.txt")']],
    ['node', ['-e', 'const names = files.map((f) => f.name)']],
  ];
  for (const [command, args] of ok) {
    assert.equal(checkLocalCommand(LOCAL_DEFAULT_COMMANDS, command, args, { inlineCode: true }).refusal, ExecRefusal.OK, JSON.stringify(args));
  }
});

test('服务器端那一层照旧：行内代码一律拒（那边不放行内代码）', () => {
  const check = checkCommand(['python3'], 'python3', ['-c', "import shutil; shutil.rmtree('x')"]);
  assert.equal(check.refusal, ExecRefusal.INLINE_CODE);
});

test('run_command 跑 rm：拒绝，并指到 delete_file（挪进回收站）', () => {
  const local = new LocalTools({ root: tmpdir(), sandbox: { kind: 'seatbelt', binary: '/x' } });
  const r = local.prepareRun({ command: 'rm', args: ['-rf', 'src'] });
  assert.match(r.error, /delete_file/);
  assert.match(r.error, /trash/);
});

test('有沙箱时行内代码里的删除也拒（走 local.js 那条路）', () => {
  const local = new LocalTools({ root: tmpdir(), sandbox: { kind: 'seatbelt', binary: '/x' } });
  const r = local.prepareRun({ command: 'python3', args: ['-c', "import shutil; shutil.rmtree('x')"] });
  assert.match(r.error, /delete_file/);
});
