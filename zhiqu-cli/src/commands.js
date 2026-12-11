// 斜杠命令的清单 —— 唯一定义。/help 的文字和输入 / 时弹出的菜单都从这里来，
// 两处各写一份的话，迟早一个加了命令另一个没加。
//
// args 只是给人看的用法提示；菜单里回车直接执行选中的命令（不带参数），Tab 把它补进输入框、留一个空格接着打参数。

export const SLASH_COMMANDS = [
  { name: '/goal', args: '<目标>', desc: 'goal 模式：把它当圣目标，一直做到达成并核对通过（Ctrl+C 随时停）' },
  { name: '/mode', args: '[plan|ask|auto]', desc: '选择并切换档位（只读出计划 / 逐个确认 / 全自动；跑着也能换）' },
  { name: '/model', args: '[id|default]', desc: '↑↓ 选模型，←→ 选思考强度，Enter 应用' },
  { name: '/window', args: '[数，如 1m / 128k]', desc: '看 / 设当前模型的上下文窗口（没填就按默认 64K 算）' },
  { name: '/ps', desc: '后台在跑的命令' },
  { name: '/agents', args: '[编号]', desc: '这段会话派过的子 agent：在跑 / 做完 / 停了、花了多少；给编号看它的结论' },
  { name: '/stop', args: '<id|all>', desc: '停掉后台命令（连子进程）' },
  { name: '/resume', desc: '↑↓ 选择这个工作区的会话或应用里的对话，Enter 接着做' },
  { name: '/new', desc: '开一段新会话' },
  { name: '/undo', desc: '回到上一轮开始前的文件（不撤会话，不碰项目自己的 Git）' },
  { name: '/rewind', args: '[编号]', desc: '退到某一句之前：对话截到那句，文件回到那句开工时' },
  { name: '/compact', desc: '现在就把较早的对话压成摘要' },
  { name: '/init', desc: '读项目，写一份 ZHIQU.md 初稿' },
  { name: '/review', args: '[--base 分支|--commit 提交] [说明]', desc: '只读地审查改动，按 P0–P3 列出真问题（默认看没提交的），结论留在会话里，能接着说「修第 1 条」' },
  { name: '/skills', desc: '列出可用的 skills' },
  { name: '/mcp', desc: 'MCP 服务器与工具' },
  { name: '/system', args: '[path|diff|reset]', desc: '系统内容（~/.zhiqu/system.md）' },
  { name: '/verbose', desc: '显示 / 隐藏思考过程（默认隐藏：只显示结论和改了什么）' },
  { name: '/usage', desc: '上下文占用、这次会话与今天的用量' },
  { name: '/context', desc: '上下文占用（/usage 的别名，Claude Code 那样叫）' },
  { name: '/cost', desc: '这次会话与今天的用量（/usage 的别名）' },
  { name: '/status', desc: '现在的配置：版本、账号、模型、档位、工作区、这段会话' },
  { name: '/config', desc: '改一项设置（档位 / 模型 / 思考 / 窗口 / 显示思考）' },
  { name: '/permissions', desc: '现在的权限：档位、项目信任、沙箱、联网、允许的命令' },
  { name: '/diff', desc: '这次改了什么（没提交的改动，只读）' },
  { name: '/todos', desc: '这段会话的任务清单（做到哪一项了）' },
  { name: '/fork', args: '[名字]', desc: '复制成一段新会话接着做（原来的还在，/resume 能回去）' },
  { name: '/branch', args: '[名字]', desc: '从这一刻分叉出一条新会话（/fork 的别名）' },
  { name: '/loop', args: '<分钟> <要做的事>', desc: '每隔几分钟把这句话再发一次（/loop stop 停掉）' },
  { name: '/batch', args: '<要做的事>', desc: '拆成几件并行做：每一件一个 worktree、一个子 agent（/batch clean 收掉 worktree）' },
  { name: '/add-dir', args: '<路径> [--write|--rm]', desc: '再加一个目录进来：能读能搜（--write 才让它写；--rm 去掉）' },
  { name: '/clear', desc: '开一段新会话（/new 的别名）' },
  { name: '/memory', args: '[rm <编号>]', desc: '项目笔记：zhiqu 在这个项目里自己记的约定、坑、地图（.zhiqu/memory/，不进 git）' },
  { name: '/state', desc: '工作状态：清单、做完的、定过的事、改过和新建的文件（压缩和重启都不丢的那一份）' },
  { name: '/help', desc: '列出这些命令' },
  { name: '/exit', desc: '退出（也可以 Ctrl+D）' },
];

/** 输入的是 / 开头、还没打空格的一段：列出以它开头的命令。 */
export function matchCommands(text, commands = SLASH_COMMANDS) {
  if (!/^\/\S*$/.test(text)) return [];
  const prefix = text.toLowerCase();
  return commands.filter((c) => c.name.startsWith(prefix));
}

/**
 * 干活途中马上执行的命令（用户 2026-12-11：「/usage 之类的命令也要能输出之后立马出现，而不是排队」）。
 *
 * 马上执行的只有**只读、出一段字就完**的那些：占用、状态、清单、后台任务、改动、权限……
 * 其它 / 开头的仍排到这一轮结束 —— 它们要么改状态（/clear、/fork、/compact…），要么要开选择器
 * （/model、/config、/stop…），正在跑的时候动这些会把这一轮弄乱。
 */
const IMMEDIATE_COMMANDS = new Set([
  '/usage', '/context', '/cost', '/status', '/help', '/todos', '/ps',
  '/diff', '/state', '/skills', '/mcp', '/permissions', '/verbose',
]);

export function isImmediateCommand(text) {
  const s = String(text ?? '').trim();
  if (!s.startsWith('/')) return false;
  // 换档：跑着也能换（第二轮四十九轮起就有）
  if (/^\/mode(?:\s+\S[\s\S]*)?$/.test(s)) return true;
  const [cmd, ...rest] = s.split(/\s+/);
  if (rest.length) return false;   // 带参数的不立刻执行（参数可能改状态）
  if (cmd === '/window' || cmd === '/system') return true;   // 不带参数时只是显示
  return IMMEDIATE_COMMANDS.has(cmd);
}

export function slashHelp(commands = SLASH_COMMANDS) {
  const usage = (c) => (c.args ? `${c.name} ${c.args}` : c.name);
  const width = Math.max(...commands.map((c) => usage(c).length)) + 2;
  const lines = [];
  for (const c of commands) {
    lines.push(`${usage(c).padEnd(width)}${c.desc}`);
    if (c.name === '/goal') lines.push(`${'/goal'.padEnd(width)}看当前目标；/goal continue 接着追；/goal clear 放下`);
  }
  lines.push('输入 / 会弹出命令菜单：↑↓ 选、回车执行、Tab 补全后接着打参数、Esc 关掉。');
  lines.push('它干活时接着打字：回车 = 补充给这一轮（跑完当前这一步就读到），Tab = 排到下一轮；Ctrl+C 停下，没送到的放回输入框。');
  lines.push('/mode、/usage、/status 这类（只读、出一段字就完的）在它跑着的时候也会马上出结果，不用等这一轮结束；改状态的（/compact、/fork…）仍然排队。');
  lines.push('很长的命令先只显示一截，按 Ctrl+O 以灰底展开最近那一条，再按一次收起（鼠标留给终端选字复制；ZHIQU_MOUSE=1 才能点开）。');
  lines.push('后台任务贴在输入框下面：名字和跑了几分钟，/ps 看命令和输出（ZHIQU_MOUSE=1 时也能点名字展开）。');
  lines.push('行尾加 \\ 可以换行接着输入。Ctrl+C 打断正在做的事。');
  return lines.join('\n');
}
