// 这一轮改了测试文件时，由 harness 跑那几个文件（harness 下一阶段第 4 步）。
// 不猜整仓的 npm test / mvn test / go test ./... / cargo test。
// 第二百一十一轮（M1，用户 2026-11-27 同意）起跟着语言走：JS 跑 node --test，Python 跑 pytest，Go 跑那个包，Rust 跑 tests/ 下那一个。
// 几种语言混着改不猜；一种语言最多 3 个（Go 按包算）；路径里只许字母数字和 . _ - /（要拼进 shell 命令），不许 ..。

const SAFE_PATH = /^(?:[\w.-]+\/)*[\w.-]+$/;
const safe = (rel) => !rel.startsWith('-') && SAFE_PATH.test(rel) && !rel.split('/').includes('..');

/** 每种语言：哪些文件是测试文件、怎么跑 */
const LANGS = [
  {
    name: 'node',
    match: (rel) => /\.test\.js$/.test(rel),
    run: (files) => `node --test ${files.join(' ')}`,
    units: (files) => files,
  },
  {
    name: 'python',
    // test_*.py、*_test.py；conftest.py 不是
    match: (rel) => /(?:^|\/)(?:test_[\w.-]*|[\w.-]*_test)\.py$/.test(rel),
    run: (files) => `python3 -m pytest -q ${files.join(' ')}`,
    units: (files) => files,
  },
  {
    name: 'go',
    match: (rel) => /_test\.go$/.test(rel),
    // 按包跑：同一个目录只跑一次
    units: (files) => [...new Set(files.map((f) => (f.includes('/') ? `./${f.slice(0, f.lastIndexOf('/'))}` : '.')))],
    run: (pkgs) => `go test ${pkgs.join(' ')}`,
  },
  {
    name: 'rust',
    // 只认工作区根下的 tests/<名字>.rs（集成测试）；src 里的 #[cfg(test)]、嵌套 crate 不猜
    match: (rel) => /^tests\/[\w-]+\.rs$/.test(rel),
    units: (files) => files.map((f) => f.slice('tests/'.length, -'.rs'.length)),
    run: (names) => names.map((n) => `cargo test --test ${n}`).join(' && '),
  },
];

/** 验收标准里写明的那一行（安全的样子才认）：和改过的文件一样，只跑点名的那几个，不跑整仓 */
const CRITERIA_LINES = [
  /^node --test (?:[\w.-]+\/)*[\w.-]+\.test\.js$/,
  /^(?:python3? -m )?pytest(?: -q)? (?:[\w.-]+\/)*[\w.-]+\.py(?:::[\w]+)?$/,
  /^go test \.\/(?:[\w.-]+\/)*[\w.-]+$/,
  /^cargo test --test [\w-]+$/,
];

/** @param {Iterable<string>} changed @param {string} [criteria] */
export function evidencePlan(changed, criteria) {
  const byLang = new Map();
  for (const raw of changed || []) {
    const rel = String(raw).replace(/（已删除）$/, '');
    const lang = LANGS.find((l) => l.match(rel));
    if (!lang) continue;
    if (!safe(rel)) return null;      // 拼不进命令的路径：不跑，也不跑别的（不完整的检查会让人以为都过了）
    if (!byLang.has(lang)) byLang.set(lang, []);
    const list = byLang.get(lang);
    if (!list.includes(rel)) list.push(rel);
  }
  // 几种语言混着改：不猜（下面只在正好一种时才跑）
  if (byLang.size === 1) {
    const [[lang, files]] = [...byLang];
    const units = lang.units(files);
    if (units.length > 3 || units.some(u => u.startsWith('-'))) return null;
    return { text: lang.run(units) };
  }
  const line = String(criteria || '').split('\n').map((s) => s.trim()).find((s) => CRITERIA_LINES.some((re) => re.test(s)));
  if (!line || line.includes('..') || line.split(' ').at(-1).startsWith('-')) return null;
  return { text: line };
}
