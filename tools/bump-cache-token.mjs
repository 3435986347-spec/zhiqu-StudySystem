#!/usr/bin/env node
// 静态资源缓存令牌一键同步工具：原子更新全部 static/*.html 的 ?v=、service-worker.js 的 ZHIQU_CACHE 以及 CLAUDE.md 记录，
// 替代容易遗漏的手工修改 17 个文件。
// 用法：
//   node tools/bump-cache-token.mjs --check
//   node tools/bump-cache-token.mjs 20261223-r308
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STATIC = path.join(ROOT, 'zhiqu-backend', 'src', 'main', 'resources', 'static');
const SW = path.join(STATIC, 'service-worker.js');
const CLAUDE = path.join(ROOT, 'CLAUDE.md');

const arg = process.argv[2];
if (!arg) {
  console.error('用法：node tools/bump-cache-token.mjs --check | <new-token>');
  process.exit(2);
}

const htmlFiles = fs.readdirSync(STATIC)
  .filter((name) => name.endsWith('.html'))
  .sort()
  .map((name) => path.join(STATIC, name));

function currentSwToken() {
  const m = fs.readFileSync(SW, 'utf8').match(/const ZHIQU_CACHE = 'zhiqu-shell-v([^']+)'/);
  if (!m) throw new Error('service-worker.js 中未找到 ZHIQU_CACHE');
  return m[1];
}

if (arg === '--check') {
  const expected = currentSwToken();
  const drifted = [];
  for (const file of htmlFiles) {
    const html = fs.readFileSync(file, 'utf8');
    const tokens = new Set([...html.matchAll(/\?v=([^"]+)"/g)].map((m) => m[1]));
    if (tokens.size !== 1 || !tokens.has(expected)) {
      drifted.push(`${path.basename(file)}: ${[...tokens].join(', ') || '(none)'}`);
    }
  }
  const claudeMatch = fs.readFileSync(CLAUDE, 'utf8').match(/现在是 `([^`]+)`/);
  if (!claudeMatch || claudeMatch[1] !== expected) {
    drifted.push(`CLAUDE.md: ${claudeMatch ? claudeMatch[1] : '(missing)'}`);
  }
  if (drifted.length) {
    console.error(`缓存令牌不一致（期望 ${expected}）：\n  - ${drifted.join('\n  - ')}`);
    process.exit(1);
  }
  console.log(`缓存令牌一致：${expected}（${htmlFiles.length} 个 HTML + service-worker.js + CLAUDE.md）`);
  process.exit(0);
}

if (!/^[A-Za-z0-9._-]{4,40}$/.test(arg)) {
  console.error(`非法缓存令牌格式：${arg}`);
  process.exit(2);
}

let updatedHtml = 0;
for (const file of htmlFiles) {
  const before = fs.readFileSync(file, 'utf8');
  const after = before.replace(/\?v=[^"]+"/g, `?v=${arg}"`);
  if (after !== before) {
    fs.writeFileSync(file, after, 'utf8');
    updatedHtml++;
  }
}

const swBefore = fs.readFileSync(SW, 'utf8');
const swAfter = swBefore.replace(/const ZHIQU_CACHE = 'zhiqu-shell-v[^']+'/, `const ZHIQU_CACHE = 'zhiqu-shell-v${arg}'`);
fs.writeFileSync(SW, swAfter, 'utf8');

const claudeBefore = fs.readFileSync(CLAUDE, 'utf8');
const claudeAfter = claudeBefore.replace(/现在是 `[^`]+`/, `现在是 \`${arg}\``);
fs.writeFileSync(CLAUDE, claudeAfter, 'utf8');

console.log(`已同步缓存令牌为 ${arg}（更新 ${updatedHtml} 个 HTML + service-worker.js + CLAUDE.md）`);
