// 「以后会被执行」的文件（第二百一十四轮，docs/harness-upgrade-plan.md M11 第 2 件）。
// 沙箱只保护顶层的 .git 和 .zhiqu。下面这些模型写进去时不会马上执行，可以后用户正常操作时会 —— 在沙箱外面、用用户的全部权限：
// git 钩子（.husky、嵌套仓库的 .git/hooks、core.hooksPath 常用的目录）、direnv 的 .envrc、VS Code 的 tasks / settings、
// GitHub Actions、pre-commit、devcontainer、npm 的 .npmrc 和 package.json 里的生命周期脚本。
// ask 档单独问（没有「本会话都允许」）；auto 档照写、结果里标出来。

const PATHS = [
  [/(?:^|\/)\.husky\//, '这是 husky 管的 git 钩子：下次 git commit / push 时会在你电脑上直接执行（不在沙箱里）'],
  [/(?:^|\/)\.git\/hooks\//, '这是 git 钩子：下次在这个仓库里 git commit / checkout / push 时会直接执行'],
  [/(?:^|\/)\.?git-?hooks\//, '看着是 git 钩子目录（core.hooksPath 常指到这里）：git 操作时会直接执行'],
  [/(?:^|\/)\.envrc$/, '这是 direnv 的配置：装了 direnv 的话，下次 cd 进这个目录就会执行'],
  [/(?:^|\/)\.vscode\/(?:tasks|settings|launch)\.json$/, '这是 VS Code 的工作区配置：打开这个文件夹时，任务可以自动运行、设置能指定执行哪个程序'],
  [/(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/, '这是 GitHub Actions 的工作流：推上去就会在 CI 里执行（能拿到仓库的密钥）'],
  [/(?:^|\/)\.pre-commit-config\.ya?ml$/, '这是 pre-commit 的配置：git commit 时会拉取并执行里面写的钩子'],
  [/(?:^|\/)\.devcontainer\//, '这是开发容器的配置：用 VS Code / Codespaces 打开时会照着它建容器、跑命令'],
  [/(?:^|\/)\.npmrc$/, '这是 npm 的配置：能改 npm 去哪里下包、装包时执行什么'],
];

/** npm 装包、打包时自动跑的脚本 */
const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'prepublishOnly', 'prepack', 'postpack', 'preuninstall', 'uninstall', 'postuninstall'];

function hooksOf(text) {
  try {
    const scripts = JSON.parse(text).scripts;
    if (!scripts || typeof scripts !== 'object') return {};
    return Object.fromEntries(LIFECYCLE.filter((k) => typeof scripts[k] === 'string').map((k) => [k, scripts[k]]));
  } catch { return null; }
}

/**
 * 这个文件写成 newText 之后会不会「以后被执行」：会就说一句什么时候，不会返回 null。
 * oldText 是原来的内容（新建是 null）：package.json 只看生命周期脚本有没有新增或变了。
 */
export function autorunReason(rel, oldText, newText) {
  const p = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  for (const [re, why] of PATHS) if (re.test(p)) return why;
  if (/(?:^|\/)package\.json$/.test(p)) {
    const after = hooksOf(newText);
    if (!after) return null;   // 解析不了的不猜：写进去 npm 自己会报错
    const before = (oldText != null && hooksOf(oldText)) || {};
    const changed = Object.keys(after).filter((k) => before[k] !== after[k]);
    if (changed.length) return `package.json 的 scripts 里 ${changed.join('、')} 是 npm 的生命周期脚本：下次 npm install / 发包时会在你电脑上自动执行`;
  }
  return null;
}

/** 工具结果、终端里那一句 */
export const autorunNote = (rel, why) => `⚠ ${rel} 以后会被执行：${why}。`;
