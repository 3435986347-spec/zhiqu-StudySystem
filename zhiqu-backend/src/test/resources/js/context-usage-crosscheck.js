// 第二百六十五轮：两边各一份的上下文拆分对拍 —— 命令行那份（zhiqu-cli/src/context-usage.js）和后端那份（ChatContextUsage）。
//
//   node context-usage-crosscheck.js <zhiqu-cli/src 目录> <样例 json>
//
// 打印一行 JSON：按后端那份的口径算出来的数。系统提示多 4 —— 后端把它当一条消息算角色开销，命令行那份只算字数。
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

(async () => {
  const cli = path.resolve(process.argv[2]);
  const sample = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
  const { contextUsage } = await import(pathToFileURL(path.join(cli, 'context-usage.js')).href);
  const { estimateTokens } = await import(pathToFileURL(path.join(cli, 'compact.js')).href);
  const messages = [sample.summary].concat(sample.history).filter(Boolean).map((t) => ({ role: 'user', content: t }));
  const usage = contextUsage({ system: estimateTokens(sample.system) + 4, tools: 0, messages, window: sample.window, windowKnown: true });
  process.stdout.write(JSON.stringify(usage));
})().catch((e) => { console.error(e); process.exit(1); });
