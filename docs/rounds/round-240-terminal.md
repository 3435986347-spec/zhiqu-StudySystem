## 100列，默认鼠标关闭：通过

### detail-open-before（主屏）

```text
⏺ 正在运行 1 条命令 · 0.3s…
  ⎿ $ printf "PTY_START\n"; sleep 4; printf "PTY_END\n"
    （Ctrl+B 转到后台 · Ctrl+O 看全文）
╭──────────────────────────────────────────────────────────────────────────────────────────────────╮
│ ›                                                                                                │
╰──────────────────────────────────────────────────────────────────────────────────────────────────╯
```

### detail-escape-before（备用屏）

```text
命令详情 · 1 条 · ↑↓ 翻页 · Ctrl+O / Esc 返回 · Ctrl+B 转到后台
⏺ Shell(printf "PTY_START\n"; sleep 4; printf "PTY_END\n")
  ⎿ 正在运行…（0.4s · 超时 10s）
    PTY_START
```

### detail-reopen-before（主屏）

```text
⏺ 正在运行 1 条命令 · 1.5s…
  ⎿ $ printf "PTY_START\n"; sleep 4; printf "PTY_END\n"
    （Ctrl+B 转到后台 · Ctrl+O 看全文）
╭──────────────────────────────────────────────────────────────────────────────────────────────────╮
│ ›                                                                                                │
╰──────────────────────────────────────────────────────────────────────────────────────────────────╯
```

### background-before（备用屏）

```text
命令详情 · 1 条 · ↑↓ 翻页 · Ctrl+O / Esc 返回 · Ctrl+B 转到后台
⏺ Shell(printf "PTY_START\n"; sleep 4; printf "PTY_END\n")
  ⎿ 正在运行…（1.6s · 超时 10s）
    PTY_START
```

### detail-return-before（备用屏）

```text
命令详情 · 1 条 · ↑↓ 翻页 · Ctrl+O / Esc 返回
⏺ Shell(printf "PTY_START\n"; sleep 4; printf "PTY_END\n")
  ⎿ 转到后台了：job-1（/ps 看，shell_output 读输出）
    PTY_START
```

### final（主屏）

```text
⏺ 转到后台了（job-1）· 前台跑了 2.1s
  ⎿ $ printf "PTY_START\n"; sleep 4; printf "PTY_END\n"
    PTY_START
  ⎿ 转到后台：job-1
⏺ 看 job-1 的输出
  ⎿ job-1 已结束（退出码 0）
PTY_FINISHED
PTY_DONE
```

模型收到的工具结果：

```json
{
  "tool": [
    "$ printf \"PTY_START\\n\"; sleep 4; printf \"PTY_END\\n\"\n用户按 Ctrl+B 把这条命令转到了后台（前台跑了 2.2s），编号 job-1，它还在跑，没有被停掉。\n用 shell_output 看它后面的输出、等它结束（wait_seconds），用 shell_stop 停掉。不要再跑一遍同一条命令。\n转之前的输出：\nPTY_START\n",
    "job-1：已结束，退出码 0（跑了 4 秒）\nPTY_START\nPTY_END\n"
  ],
  "requests": 3
}
```

## 70列，鼠标开启：通过

### mouse-expand-before（主屏）

```text
⏺ 正在运行 1 条命令 · 0.3s…
  ⎿ $ printf "PTY_START\n"; sleep 6; printf "PTY_END\n"
    （Ctrl+B 转到后台 · Ctrl+O 看全文）
╭────────────────────────────────────────────────────────────────────╮
│ ›                                                                  │
╰────────────────────────────────────────────────────────────────────╯
```

### mouse-collapse-before（主屏）

```text
⏺ Shell(printf "PTY_START\n"; sleep 6; printf "PTY_END\n")
  ⎿ 正在运行…（0.8s · 超时 10s）
    PTY_START
╭────────────────────────────────────────────────────────────────────╮
│ ›                                                                  │
╰────────────────────────────────────────────────────────────────────╯
```

### detail-open-before（主屏）

```text
⏺ 正在运行 1 条命令 · 1.5s…
  ⎿ $ printf "PTY_START\n"; sleep 6; printf "PTY_END\n"
    （Ctrl+B 转到后台 · Ctrl+O 看全文）
╭────────────────────────────────────────────────────────────────────╮
│ ›                                                                  │
╰────────────────────────────────────────────────────────────────────╯
```

### detail-escape-before（备用屏）

```text
命令详情 · 1 条 · ↑↓ 翻页 · Ctrl+O / Esc 返回 · Ctrl+B 转到后台
⏺ Shell(printf "PTY_START\n"; sleep 6; printf "PTY_END\n")
  ⎿ 正在运行…（1.6s · 超时 10s）
    PTY_START
```

### detail-reopen-before（主屏）

```text
⏺ 正在运行 1 条命令 · 3.0s…
  ⎿ $ printf "PTY_START\n"; sleep 6; printf "PTY_END\n"
    （Ctrl+B 转到后台 · Ctrl+O 看全文）
╭────────────────────────────────────────────────────────────────────╮
│ ›                                                                  │
╰────────────────────────────────────────────────────────────────────╯
```

### background-before（备用屏）

```text
命令详情 · 1 条 · ↑↓ 翻页 · Ctrl+O / Esc 返回 · Ctrl+B 转到后台
⏺ Shell(printf "PTY_START\n"; sleep 6; printf "PTY_END\n")
  ⎿ 正在运行…（3.0s · 超时 10s）
    PTY_START
```

### detail-return-before（备用屏）

```text
命令详情 · 1 条 · ↑↓ 翻页 · Ctrl+O / Esc 返回
⏺ Shell(printf "PTY_START\n"; sleep 6; printf "PTY_END\n")
  ⎿ 转到后台了：job-1（/ps 看，shell_output 读输出）
    PTY_START
```

### final（主屏）

```text
⏺ 转到后台了（job-1）· 前台跑了 3.6s
  ⎿ $ printf "PTY_START\n"; sleep 6; printf "PTY_END\n"
    PTY_START
  ⎿ 转到后台：job-1
⏺ 看 job-1 的输出
  ⎿ job-1 已结束（退出码 0）
PTY_FINISHED
PTY_DONE
```

模型收到的工具结果：

```json
{
  "tool": [
    "$ printf \"PTY_START\\n\"; sleep 6; printf \"PTY_END\\n\"\n用户按 Ctrl+B 把这条命令转到了后台（前台跑了 3.6s），编号 job-1，它还在跑，没有被停掉。\n用 shell_output 看它后面的输出、等它结束（wait_seconds），用 shell_stop 停掉。不要再跑一遍同一条命令。\n转之前的输出：\nPTY_START\n",
    "job-1：已结束，退出码 0（跑了 6 秒）\nPTY_START\nPTY_END\n"
  ],
  "requests": 3
}
```
