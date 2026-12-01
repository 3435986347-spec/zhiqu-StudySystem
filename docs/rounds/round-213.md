# 第二百一十三轮（2026-12-01）：沙箱挡住系统服务的 Unix socket

`docs/harness-upgrade-plan.md` M11（M，安全项）。用户 2026-12-01 给了 Ubuntu 服务器（`zhiqustudy.com` 那台）的登录，Linux 那一半在真服务器上量、真服务器上验。

## 先量

在服务器上把命令行的源码放进 `/tmp`，用沙箱真跑「连 /run 下的 socket」，没碰线上目录：
- **本机沙箱**（命令行在用户自己的 Linux 电脑上用的 bwrap，根目录只读挂进来）：`/run/mysqld/mysqld.sock`、`/run/dbus/system_bus_socket`、`/run/snapd.socket` 都**连得上**，联网开着、关着都一样。只读挂载挡不住 `connect()`。服务器上没有 Docker；有 Docker 的机器上 `/var/run/docker.sock` 也一样，连上就等于宿主机 root。
- **托管沙箱**（网页版在服务器上跑命令用的那一份，只挂几个系统目录）：都是「没有这个文件」，本来就干净。
- **macOS（Seatbelt）**：联网开着时 `(allow network*)` 连 unix socket 也放了，`/var/run/mDNSResponder`、`usbmuxd`、`portmap`、`cupsd` 都连得上；关着时全挡，可连工作区里自己起的 socket 也挡了。

## 改

- **bwrap**：`/run` 换成空的 tmpfs（`/var/run` 是它的软链，一起盖住）。联网时把 `/run/systemd/resolve` 只读挂回来，因为 `/etc/resolv.conf` 指着它，DNS 走的是 127.0.0.53 的 UDP，不需要那里的 socket。
- **Seatbelt**：联网开着时只放 IP（`network-bind/inbound (local ip)`、`network-outbound (remote ip)`）。unix socket 只放工作区和私有目录里的，联网开着关着都一样，测试框架、语言服务器自己起的照样能连。
- **放行**：用户级 `~/.zhiqu/config.json` 的 `"sandboxSockets": ["/var/run/docker.sock"]` 点名放行（docker 工作流要的话）。只认绝对路径、真是 socket 的；Seatbelt 按真实路径比，软链和真实路径都放。项目配置改不了，信任过的项目也不行。
- 计划里第 2 件（写 `.husky/`、`.envrc`、`.vscode/tasks.json`、`package.json` scripts 这类「以后会被执行」的文件时 ask 档单独确认）这一轮没做：它改的是确认流程、不是沙箱边界，单独一轮。

## 结果

- 新判据 `test/sandbox-sockets.test.js` 5 条：
  - 系统服务的 socket 连不上（找系统上现成的、**外面连得上**的当对照组，一个都没有就红）；
  - 工作区里自己起的能连；
  - 联网开着照样能连 TCP、解析域名；
  - 点名放行的能连、别的不能；
  - `sandboxSockets` 只认用户级。

  旧 `sandbox.js` 上，macOS 和服务器都是 2 条红。
- **判据第一版绿着什么都没测**，两次：
  1. 「外面的服务」摆在临时目录里，那里本来就被「读不到临时目录」挡着；
  2. 改成连系统现成的 socket 之后，`node -e "…"` 里用 `JSON.stringify` 拼路径，双引号把命令截断了，命令根本没跑。

  现在先在沙箱外面真连一遍当对照组，对照组连不上就红。
- **顺带发现 `sandbox.test.js` 在 Linux 上一直有 4 条红**（macOS 上看不出来，服务器上第一次跑）：
  - 3 条是我第二百零七轮写的 / 改的「后台进程随命令结束」：拿沙箱里写下的 pid 到外面 `kill(pid, 0)`，可 bwrap 开了 PID 命名空间，那是命名空间里的号，外面同号的是宿主别的进程（EPERM）。改成给 `sleep` 一个独一无二的时长当记号，外面用 `ps` 找。两道收尾都去掉时这两条都红，记号法照得出来；
  - 「排空时间内写的照收」在 Linux 上本来就不成立：外层一退，PID 命名空间里剩下的进程被内核一起杀掉，后台进程活不到写那一行（收得更彻底）。判据按平台分开写明；
  - 「真的 zhiqu -p」那条是我传上去的包里少了 `bin/`，补上就过，不是代码问题。
- 扰动 7 处（Mac 5 处、服务器 1 处，另外 1 处删掉的多余规则）：
  - Seatbelt 联网改回 `(allow network*)`、放行规则不加、不解软链、配置不读用户级，各红；
  - 服务器上去掉 `/run` 的 tmpfs（改回只盖 `/run/user`），红 2 条；
  - `(remote unix-socket …工作区)` 那条去掉不红：连接靠 `(local unix-socket …)` 那条就成立，这条是多余的，删了。
- 服务器上：`sandbox.test.js` 29 过 / 0 失败 / 2 跳（只在 macOS 跑的），`sandbox-hosted.test.js` 25 / 25，`sandbox-sockets.test.js` 5 / 5；沙箱里联网时 `getent hosts example.com`、`curl https://example.com` 照常（200）。
- 服务器上用过的临时目录都删了，线上目录（`/home/ubuntu/zhiqu-StudySystem`）没动。这一轮改的是命令行，线上的托管沙箱本来就干净，不用重新部署；用户电脑上的命令行要等下一次 npm 发版。
- 本机全量 `npm test`：949 / 926 过 / 1 失败 / 22 跳。失败的仍是「真 Chrome」（环境）。
