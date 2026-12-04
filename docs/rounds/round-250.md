# 第二百五十轮

网页和桌面应用的命令要能联外网，和命令行不带沙箱时一样。第一句话一发出就请模型起标题，字从左往右滚出来。

## 为什么

命令行没有系统沙箱时，`node` / `python` 直接跑，域名出得去。网页代码模式跑在服务器的 bubblewrap 里：`--share-net` 开了，可 `/etc/resolv.conf` 没挂进去，`example.com` 解析失败。桌面应用在没有沙箱的机器上（Windows）只在 auto 档给直接命令，plan / manual 一条命令都没有，自然也出不了网。

桌面文件夹里的对话要等整轮命令结束，才把用户第一句话切成 20 个字写上去。模型其实可以在读完第一句时就起一个主题名。

## 做了什么

- 服务器沙箱在联网不是 `off` 时，写入一份 `resolv.conf`（只留 nameserver / options）和 `nsswitch.conf`，并只读挂上公开证书目录。不断网时的隔离：不挂整个 `/etc`、不挂 `/run`。断网档仍没有 `resolv.conf`。
- macOS Seatbelt 在联网开着时单独放行 `mDNSResponder`，别的系统 socket 仍不放。
- 没有系统沙箱、外壳又允许跑命令、联网是 `on`：走本机直接命令。只读档能查外网，命令里写明的重定向和改文件不执行。auto 档仍能写工作区。工作区外和 `.git` / `.zhiqu` 照旧拒绝。
- 标题提示改成写主题，不要复述原话。桌面在发出第一句时 `POST /api/ai/notebooks/{id}/auto-title`，不必等本机这一轮结束，也不再截前 20 个字。网页仍在聊天流里并行起标题，轮询等到了再显示。页头和侧栏的新标题按字从左往右滚入。

缓存令牌 `20261204-r260`。

## 验证

- 判据先红：开了网的参数里没有 `/etc/resolv.conf`；Seatbelt 的 `on` 档没有 `mDNSResponder`；只读直接命令还不是 `direct-windows`。
- 然后绿：`sandbox-hosted`、`sandbox-sockets`、`windows-direct`、`desktop-host` 61 过 3 条 Windows 跳过。真 bubblewrap 里 `example.com` 解析出 IP；断网档没有 `resolv.conf`。只读直接命令打出 `IP:`，`echo no > inside.txt` 退出码 126 且文件不存在。
- `ChatOnlyRoundTest` 见过「没有 auto-title / 没有滚轮」的红，再绿。
