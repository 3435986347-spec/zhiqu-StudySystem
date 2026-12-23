// 测试加载辅助：把 ai-assistant.js 里对 ./ai/*.js 的原生 ES import 在 vm.runInContext / data-URI 测试环境下展开，
// 使生产代码可以按原生 ES 子模块渐进拆解，同时保持全部既有前端行为判据零退化。
const fs = require('fs');
const path = require('path');

function inlineLocalImports(filePath, { stripExports = true } = {}) {
  const abs = path.resolve(filePath);
  const dir = path.dirname(abs);
  let src = fs.readFileSync(abs, 'utf8');
  src = src.replace(/^import\s+\{[^}]+\}\s+from\s+['"](\.\/[^'"]+)['"];\s*$/gm, (_, rel) => {
    return fs.readFileSync(path.resolve(dir, rel), 'utf8')
      .replace(/^export\s+(?=(?:async\s+)?function\s+|const\s+|let\s+|var\s+)/gm, '')
      .replace(/^export\s+\{[^\n]*\};\s*$/gm, '');
  });
  if (stripExports) {
    src = src
      .replace(/^export\s+(?=(?:async\s+)?function\s+|const\s+|let\s+|var\s+)/gm, '')
      .replace(/^export\s+\{[^\n]*\};\s*$/gm, '');
  }
  return src;
}

module.exports = { inlineLocalImports };
