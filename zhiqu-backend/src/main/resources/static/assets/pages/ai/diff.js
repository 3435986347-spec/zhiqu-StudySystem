// AI 助手纯函数子模块：代码草稿逐行 LCS 对比与上下文折叠渲染（从 ai-assistant.js 拆出）。
const LCS_BUDGET = 2000 * 2000;

export function diffLines(oldText, newText) {
  var a = String(oldText == null ? '' : oldText).split('\n');
  var b = String(newText == null ? '' : newText).split('\n');
  if (a.length * b.length > LCS_BUDGET) return null;
  var m = a.length, n = b.length;
  var table = [];
  for (var i = 0; i <= m; i++) table.push(new Int32Array(n + 1));
  for (var i2 = m - 1; i2 >= 0; i2--) {
    for (var j2 = n - 1; j2 >= 0; j2--) {
      table[i2][j2] = a[i2] === b[j2] ? table[i2 + 1][j2 + 1] + 1
        : Math.max(table[i2 + 1][j2], table[i2][j2 + 1]);
    }
  }
  var out = [], i3 = 0, j3 = 0;
  while (i3 < m && j3 < n) {
    if (a[i3] === b[j3]) { out.push([' ', a[i3]]); i3++; j3++; }
    else if (table[i3 + 1][j3] >= table[i3][j3 + 1]) { out.push(['-', a[i3]]); i3++; }
    else { out.push(['+', b[j3]]); j3++; }
  }
  while (i3 < m) { out.push(['-', a[i3++]]); }
  while (j3 < n) { out.push(['+', b[j3++]]); }
  return out;
}

export function renderDiffHtml(rows, escapeFn) {
  if (!rows) {
    return '<div class="zq-diff-note">'
      + '文件太大，没有逐行比对（那会把浏览器卡住）。请确认后自行用 git 查看改动。</div>';
  }
  var CONTEXT = 3;
  var keep = rows.map(function () { return false; });
  rows.forEach(function (r, i) {
    if (r[0] === ' ') return;
    for (var k = Math.max(0, i - CONTEXT); k <= Math.min(rows.length - 1, i + CONTEXT); k++) keep[k] = true;
  });
  var html = '', skipped = 0;
  var op = { '+': 'add', '-': 'del', ' ': 'same' };
  rows.forEach(function (r, i) {
    if (!keep[i]) { skipped++; return; }
    if (skipped) {
      html += '<div class="zq-diff-gap">⋯ 省略 ' + skipped + ' 行未改动 ⋯</div>';
      skipped = 0;
    }
    html += '<div class="zq-diff-row" data-op="' + op[r[0]] + '"><span class="zq-diff-mark">' + r[0] + '</span>'
      + '<span class="zq-diff-text">' + escapeFn(r[1]) + '</span></div>';
  });
  if (skipped) {
    html += '<div class="zq-diff-gap">⋯ 省略 ' + skipped + ' 行未改动 ⋯</div>';
  }
  return '<div class="zq-mono zq-diff">' + (html || '<div class="zq-diff-note">没有差异</div>') + '</div>';
}
