# 第二百七十七轮：Claude Code 对齐第 4 步 —— Esc 打断、Ctrl+R 反向搜索、Ctrl+S 暂存草稿、Ctrl+G 外部编辑器、Ctrl+Enter 立刻发排队

计划：[docs/claude-parity-plan.md](../claude-parity-plan.md) 第 4 步。

## 做什么

| 键 | 干什么 |
|---|---|
| **Esc** | 打断正在做的事（Claude Code 那样；原来是只有 Ctrl+C） |
| **Ctrl+R** | 反向搜索历史：输入过滤、Ctrl+R 下一个、Enter 选中、Esc 取消 |
| **Ctrl+S** | 暂存草稿（再按一次取回，连光标位置一起） |
| **Ctrl+G** | 用外部编辑器改这一句（`$ZHIQU_EDITOR` / `$VISUAL` / `$EDITOR`） |
| **Ctrl+Enter / Ctrl+X Ctrl+S** | 立刻把排队的和正在打的发出去 |

## 结果

### Esc：Node 把单独的 Esc 报成 meta=true

按了 Esc 半天没反应 —— 两个原因：

1. **单独的 Esc 根本不发 keypress**：Node 的按键解析在等「后面是不是一段控制序列」，
   默认等 500 毫秒。现在 `readline.createInterface({ escapeCodeTimeout: 60 })` —— 60 毫秒够区分
   「Esc」和「Esc 开头的一段控制序列」（后者是连着来的，不会超时）。
2. **Node 把单独的 Esc 报成 `{ name: 'escape', meta: true }`**（跟 Alt 键一样）。
   所以判断条件是 `name === 'escape' && !ctrl`，**不能挡 meta**。

### Ctrl+R 反向搜索

搜索模式开起来以后，输入框那一行变成「反向搜索 ›」，命中的历史排在输入框上面。
输入过滤、Ctrl+R 下一个、Enter 选中、Esc 取消（取消后原来打的字还在）。
历史取自 readline 自己的 `history`（用户发出去过的句子）。

### Ctrl+S 暂存草稿

有字就暂存（清空输入行），空的就取回（连光标位置一起）。
Claude Code 那样：暂存的草稿只在这段会话里，退出就没了。

### Ctrl+G 外部编辑器

把当前输入写进临时文件，交给 `$EDITOR`，回来读回去。
**没设 EDITOR 就说清楚，不自己挑一个** —— 挑错了会在用户面前弹一个陌生程序。

### 两个键位上的坑（顺手记下来）

- **和弦要会过期**：按了 Ctrl+X 之后又打了别的字，Ctrl+S 就该是「暂存草稿」而不是「立刻发排队」。
  现在除了 Ctrl+S，别的键都会把和弦丢掉。
- **Ctrl+Enter 不能抢普通回车**：大多数终端里 Ctrl+Enter 和回车发的是同一个字节。
  所以只有终端自己报了别的序列（sequence 不是回车）才当 Ctrl+Enter —— 普通回车绝不能被它抢走。

### Ctrl+Enter 立刻发排队

多数终端里 Ctrl+Enter 和 Enter 发的是同一个字节，分不出来 ——
所以 **Ctrl+X Ctrl+S** 是那个到处都能用的（Claude Code 文档里也是这么说的）。
按下之后：排队的和正在打的合成一句，排到队列最前面，同时打断这一轮 —— 下一轮第一个就发它。

### 判据（都见过红）

| 判据 | 扰动 | 红在哪 |
|---|---|---|
| Esc 打断 | 拿掉 Esc 分支 | 红在「Esc 没有打断」 |
| Ctrl+R 搜索 | 拿掉搜索分支 | 红在「Ctrl+R 没有进搜索」 |
| Ctrl+S 暂存 | 拿掉暂存分支 | 红在「暂存后输入行没清空」 |
| Ctrl+G 外部编辑器 | 拿掉编辑器分支 | 红在「编辑器里改的字没回来」 |
| Ctrl+X Ctrl+S | 拿掉 `flushNow()` 那一行 | 红在「没有打断这一轮」 |

**全量**：`npm test` → 1122 项、1099 通过、0 失败。
