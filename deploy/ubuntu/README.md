# Ubuntu 上部署（第一百一十九轮）

现在线上用的是这一份：Ubuntu 26.04（2 核 2G）+ Spring Boot JAR + MySQL + Redis + Caddy + systemd，地址 `https://zhiqustudy.com`。
Windows 那份（`deploy/windows/`）是之前的。

## 东西放在哪

```text
/home/ubuntu/zhiqu-StudySystem/
├─ app/zhiqu-backend.jar                 # 后端
├─ config/application-prod.yml           # 配置和密钥（root:zhiqu 640）。主密钥在这里，丢了库里的密文就解不开
├─ data/uploads, downloads, workspace-state
├─ data/artifact-spaces/                 # 生成到产物的临时空间：单独一块 4G 的小文件系统，写满了也只满这一块
├─ data/pinglet/                         # 网站访客NDJSON与管理会话，独立zhiqu-pinglet账号，发布不替换
├─ app/pinglet/current                   # 指向已校验的Pinglet程序版本；上一版留作回退
├─ logs/
├─ backups/                              # 每晚一份（root 700），留 7 天。和数据在同一台机器上，要真的安全得再同步到别处
└─ deploy/                               # 脚本、命令行源码（跑隔离判据用）
```

后端跑在专门的 `zhiqu` 账号下，**不是 `ubuntu`**：`ubuntu` 有免密 sudo，而所有注册用户都能叫起命令的进程不能跑在它下面。

## 第一次

本机（开发机）上，先把脚本传过去，在服务器上装好依赖和配置：

先在项目根目录准备锁定的 Pinglet 0.2.2 离线包（只有开发机访问 npm，服务器不下载依赖）：

```bash
npm ci --prefix deploy/ubuntu/pinglet --omit=dev --ignore-scripts --no-audit --no-fund
node deploy/ubuntu/pinglet/prepare-bundle.mjs build/pinglet-bundle
```

```bash
ssh -i ~/.ssh/zhiqu_server ubuntu@134.175.110.207 'mkdir -p ~/zhiqu-StudySystem/incoming'
```

```bash
scp -i ~/.ssh/zhiqu_server -r deploy/ubuntu ubuntu@134.175.110.207:zhiqu-StudySystem/incoming/deploy-ubuntu
scp -i ~/.ssh/zhiqu_server -r build/pinglet-bundle ubuntu@134.175.110.207:zhiqu-StudySystem/incoming/
```

```bash
ssh -i ~/.ssh/zhiqu_server ubuntu@134.175.110.207 'sudo bash ~/zhiqu-StudySystem/incoming/deploy-ubuntu/install.sh'
```

密钥在服务器上现生成，不打印、不进仓库。再跑一遍 `install.sh` 也没事：配置文件存在就不动（主密钥一换，库里的密文就解不开了）。

然后传 JAR、起服务：

```bash
ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" bash deploy/ubuntu/deploy-from-dev.sh
```

DNS：`zhiqustudy.com`、`www.zhiqustudy.com` 两条 A 记录指向 `134.175.110.207`（www 只跳到主域名）。安全组放行 22、80、443。

A 记录加上之后**要重启 Caddy**：之前签证书失败的次数越多，它下一次重试隔得越久（失败十几次后是 6 小时），用户这时打开就是连不上：

```bash
ssh -i ~/.ssh/zhiqu_server ubuntu@134.175.110.207 'sudo systemctl restart caddy'
```

## 服务器上跑命令

默认关着。在这台机器上真跑一遍隔离的判据（真 bubblewrap、真 AppArmor、和服务同样的账号和限制），全过了才打开，跳过也不算过：

```bash
ssh -i ~/.ssh/zhiqu_server ubuntu@134.175.110.207 'sudo bash ~/zhiqu-StudySystem/deploy/verify-hosted-shell.sh'
```

要关：把 `config/application-prod.yml` 里的 `hosted-shell-enabled` 改回 `false`，`sudo systemctl restart zhiqu-backend`。

同一台机器上的隔离挡不住内核漏洞。要防这一层，命令得放到单独的机器上。

## RAG 旁路（语义检索，第一百二十二轮）

默认开着、跟着后端起停（后端的单元 `Wants=zhiqu-rag.service`，旁路 `PartOf=` 后端）；没起来时后端退回关键词检索。一个启用的索引都没有时，后端每 30 秒自己往前推一步（对账 → 建 → 启用，第一百二十四轮），不用去后台点；已经有在用的，换不换由管理员在后台定。每个人的索引分开：旁路按 userId + 资料编号过滤，后端只交这个人自己的编号。

在开发机上跑一条命令：在这边把 Linux x86_64 的 Python 3.11、只要 CPU 的 torch 和其余依赖、模型打成离线包（约 530MB，留在 `build/rag-bundle`，依赖没变就不重下），传上去、离线装好、重启一次后端：

```bash
ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" bash deploy/ubuntu/rag-from-dev.sh
```

服务器在国内，PyPI / GitHub / HuggingFace 慢或断，所以服务器上一个字节都不从外网下。模型默认取 `~/zhiqu/models/bge-small-zh-v1.5`（`rag-service/README.md` 第 2 步下的，带 `ZHIQU_MODEL_REVISION`），别处用 `RAG_MODEL_DIR=` 指。令牌、索引版本照后端的配置抄（`config/rag.env`，root:zhiqu 640），配置只把 `rag.enabled` 翻成 true、动之前留一份 `.bak-rag-…`。

旁路只听 127.0.0.1:8001、出不了网（`IPAddressDeny=any`）、内存到 850M 先压着、1000M 封顶（量过：Mac 上起来 407MB、建了索引 470MB；amd64 的 Linux 版 torch 起来 600MB、查完 672MB）。看状态：

```bash
ssh -i ~/.ssh/zhiqu_server ubuntu@134.175.110.207 'systemctl status zhiqu-rag --no-pager | head -5; sudo journalctl -u zhiqu-rag -n 30 --no-pager'
```

## 第一个管理员

注册出来的都是普通用户，库里也没有预置账号。注册好自己的账号之后，在服务器上把它提成管理员：

```bash
ssh -t -i ~/.ssh/zhiqu_server ubuntu@134.175.110.207 "sudo mysql zhiqu_db -e \"UPDATE sys_user SET role='ADMIN' WHERE username='你的用户名'\""
```

重新登录生效。

## 桌面应用

两个平台的桌面应用现在都是**原生外壳打开这个网站**，数据走网站的接口，不连这台的库 —— 主密钥、数据库密码不进任何安装包（`docs/desktop-remote-plan.md`）：

- **macOS**：Swift + WKWebView（第一百二十五轮起），`.dmg`。
- **Windows**：C# + WebView2（第一百五十七轮起），**单文件 `.exe`**，包里不带 Java / JRE / MySQL。
  用户机器上有 .NET Framework 4.8 和 WebView2 运行时（Windows 10 / 11 都自带）就能双击运行。

安装包放在 `data/downloads`（`app.desktop-downloads-dir`），网页上「下载桌面版」从这里拿**最新修改的那个**
（macOS 认 `.dmg`，Windows 认 `.exe / .msi / .zip`）。文件名里的 `1.6.0` 会显示在页面上，所以版本号要写进文件名。

传一个新的：

```bash
scp -i ~/.ssh/zhiqu_server 知趣象限-1.6.0-win-x64.exe ubuntu@134.175.110.207:incoming/
ssh -i ~/.ssh/zhiqu_server ubuntu@134.175.110.207 'sudo mv ~/incoming/知趣象限-1.6.0-win-x64.exe /home/ubuntu/zhiqu-StudySystem/data/downloads/ && sudo chown zhiqu:zhiqu /home/ubuntu/zhiqu-StudySystem/data/downloads/知趣象限-1.6.0-win-x64.exe && sudo chmod 644 /home/ubuntu/zhiqu-StudySystem/data/downloads/知趣象限-1.6.0-win-x64.exe'
```

`data/downloads` 是 `zhiqu:zhiqu 750`，`ubuntu` 写不进去 —— 先传到自己家目录的 `incoming/`，再用 `sudo` 搬进去；
搬完要是 `zhiqu` 的、644，后端才读得到。**不用重启后端**：每次列下载都现读目录。

Windows 安装包没有代码签名（没有证书），下载后 SmartScreen 会拦一下（「更多信息 → 仍要运行」）。
本机要验一下服务端发的确实是这一份：`curl -s https://zhiqustudy.com/api/desktop/downloads | ...` 里的 `sha256` 和 `sha256sum` 对得上就行。

Windows 第一百五十八轮起也有本机代码助手：包里的官方 Node + CLI 经 `zqLocal` 桥执行；auto 档使用明确标注的 Windows 本机直接命令，**不是系统沙箱**。系统通知、正式迷你番茄钟和应用自更新也都已接上。

### 从 Windows 开发机部署

不把 Mac 的 `rsync` 命令硬搬到 Windows。使用 Windows OpenSSH + PowerShell 脚本（脚本会编译 JAR、上传 CLI 与桌面 exe、原子替换、重启并核对公网下载哈希）：

```powershell
# 如果 mvn 不在 PATH，先指定；其余使用本机 node / ssh / scp
$env:MVN_EXE='C:\development\apache-maven-3.9.16\bin\mvn.cmd'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File deploy\ubuntu\deploy-from-windows.ps1 -Version 1.6.0
```

`-KeyPath C:\Users\你的用户名\.ssh\id_ed25519` 可指定已有私钥；没有默认私钥时会在 `%USERPROFILE%\.ssh\zhiqu_server` 生成用户级 key，首次用系统 SSH 的密码提示登记公钥，后续使用私钥。密码不写进脚本、命令或日志；私钥不进仓库、不上传。`sudo` 沿用服务器现有免密规则，不改服务器账户权限。

## 远端那一步的 `set -e` 不作数（第二百七十二轮实测）

服务器那边（sudo / sshd）会给**管道**里的脚本开头加一个 BOM，bash 从管道读脚本时**不跳**它（从文件读才跳），
于是第一行 `set -euo pipefail` 变成「\ufeffset」—— 找不到命令，**\`set -e\` 没生效**：中间哪一步失败也不会停，脚本照样报成功。

所以两个部署脚本里，远端那一步的每条命令都各自 \`|| exit 1\`，不把成败押在 \`set -e\` 上。
改之前 / 改之后的对照：管道里带 BOM 的脚本，\`false\` 之后改之前照样往下跑（exit=0）、改之后停住（exit=1）。

## 以后更新

```bash
ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" bash deploy/ubuntu/deploy-from-dev.sh
```

先传到旁边再改名，传到一半断了服务还是用旧的。

## 网站访客统计（Pinglet 0.2.2）

正常安装和两种部署脚本默认准备、上传、更新并启用统计服务；单独更新现有站点也可在上传脚本和离线包后执行：

```bash
sudo bash /home/ubuntu/zhiqu-StudySystem/incoming/deploy-ubuntu/install-pinglet.sh /home/ubuntu/zhiqu-StudySystem/incoming/pinglet-bundle
```

`ENABLE_PINGLET=0` 可显式跳过本次安装/更新；Windows 也可用 `-SkipPinglet`。这不会停止已经安装的服务，也不会修改网页统计脚本。暂停既有采集服务使用 `sudo systemctl stop zhiqu-pinglet`；之后正常部署会重新启用。

服务以独立 `zhiqu-pinglet` 账号运行 Node，只有 `data/pinglet` 可写，监听 `127.0.0.1:3456`。没有 Docker、数据库或运行时 npm 下载；程序不使用上游自带启动器，所以不会混入 Pinglet 自己的使用事件。管理员密码首次安装时在服务器生成，保存在 `config/pinglet.env`（root:zhiqu-pinglet 640），以后安装不重置、不打印，也不放进 JAR 或网页。

公网仅允许 `POST /_pinglet/ping`，要求生产域名的 `Origin`；带 `Sec-Fetch-Site` 时只接受 `same-origin`，显式的 `cross-site` / `same-site` 拒绝，**没带**也放行（Safari / 部分 WebView 不发它；不能因此把访客全拒了，第二百六十三轮）。限制为 2KB，并在代理时去掉 Cookie、Authorization、Referer 和写令牌；转给上游的限流 IP 由 Caddy 实际连接地址重新设置。适配服务在调用上游前仅允许固定的 `zhiqu-web` / `pageview` 字段，不接收页面地址、查询参数、账号、标题或其他属性。其他 `/_pinglet/*` 均为 404，管理统计与登录只在回环地址可达。

通过 SSH 在服务器查看，密码由脚本从配置读取，不进入命令行或输出：

```bash
sudo /home/ubuntu/zhiqu-StudySystem/deploy/pinglet-stats.sh
sudo /home/ubuntu/zhiqu-StudySystem/deploy/pinglet-stats.sh --json
sudo systemctl status zhiqu-pinglet --no-pager
sudo journalctl -u zhiqu-pinglet -n 30 --no-pager
```

`totalPings` 是累计页面访问（PV），`uniqueUsers` 是累计独立浏览器标识：跨设备、隐私模式或清理浏览器存储会重新计数，不能当作真实人数。`days` 是 **UTC 日期的每日 PV**，不是每日 UV。没有配置第三方数据服务；可伪造 HTTP 请求的机器人仍可能制造统计噪声。

`data/pinglet` 与 `config` 进入原有每晚备份。追加中的 NDJSON 先按文件当前长度复制到固定快照，并去掉尚未写完的最后一行，再归档；不影响正在运行的统计服务。发布只更换校验过的程序链接、重启统计服务并验证本机健康检查；启动失败时恢复旧程序链接，数据与密码都不回退。Caddy 配置先验证再替换、reload，已有配置旁边保留 `.bak-pinglet-*`。

本地检查（都不访问生产）：

```bash
npm test --prefix deploy/ubuntu/pinglet
CADDY_BIN=/path/to/caddy npm run test:proxy --prefix deploy/ubuntu/pinglet
node deploy/ubuntu/pinglet/verify-bundle.mjs build/pinglet-bundle
bash -n deploy/ubuntu/install-pinglet.sh
```

HTTP 判据会启动随机本机端口和临时数据目录，检查固定字段、来源、2KB 边界、管理鉴权、重启持久化，以及真实 Caddy 的路径隔离和请求头清理。systemd 账号、ACL 与实际 reload 的最终验收需要 Ubuntu 环境；本机语法和 HTTP 检查不能代替它。

## 看状态

```bash
ssh -i ~/.ssh/zhiqu_server ubuntu@134.175.110.207 'systemctl status zhiqu-backend caddy mysql redis-server --no-pager | grep -E "●|Active"'
```

```bash
ssh -i ~/.ssh/zhiqu_server ubuntu@134.175.110.207 'sudo journalctl -u zhiqu-backend -n 80 --no-pager'
```

## 踩过的

- `spring.profiles.active=prod` 是安全边界：磁盘接口、执行、密钥校验的门都看它。Windows 那份服务配置没写，这里单元和配置文件各写了一遍，`UbuntuDeployTest` 钉着。
- Ubuntu 默认不让普通程序建用户命名空间（`kernel.apparmor_restrict_unprivileged_userns=1`）。26.04 自带 `/etc/apparmor.d/bwrap-userns-restrict` 放开了 bubblewrap，放进去的命令一项能力都没有。**不要再加一份绑在 `/usr/bin/bwrap` 上的配置**：两份绑同一个程序算冲突（dmesg 里 `conflicting profile attachments`），哪份都不生效。
- 同样因为 AppArmor：命令 exec 时配置切换，内核会清掉 pdeathsig。所以不能用 `--as-pid-1`（命令当 1 号进程），不然外层一死里面的进程就成了孤儿。这个在容器里看不到，只有真服务器才撞得到。
- 单元里不要加 `ProtectKernelTunables`、`ProtectProc`、`ProcSubset`、`PrivateDevices`、`RestrictNamespaces`：bubblewrap 要建用户命名空间、挂新的 `/proc`，内核只在外面的 `/proc` 没被盖住时才允许。
- 整个服务的内存上限到了，先杀的是沙箱里的命令（`oom_score_adj` 是 1000）；`OOMPolicy=continue`，不然杀一条命令 systemd 就把整个服务停了。
