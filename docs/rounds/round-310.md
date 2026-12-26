# 第三百一十轮：命令行版本号 1.4.8 → 1.4.9

用户 2026-12-26：「改版本号」。第三百零九轮（大请求体的上传余量，提交 `64074aa6`）改完，给这一批改动准备发布版本；按 patch 升到 1.4.9。

## 改了什么

- 只改 `zhiqu-cli/package.json` 的 `version`（1.4.8 → 1.4.9）。版本号唯一出处：
  `src/version.js` 读它，`zhiqu --version`、`User-Agent`、自更新比较都用同一份；
  后端 `CliRelease` 读的是打进 JAR 的同一份。

## 验过

- `node zhiqu-cli/bin/zhiqu.js --version` → `1.4.9`；`src/version.js` 的 `VERSION` / `USER_AGENT` 也是 1.4.9。
- `node zhiqu-cli/scripts/check-release.mjs` → 发布检查通过（默认服务器 `https://zhiqustudy.com`）。
- `node --test test/selfupdate.test.js`（读真实 `version.js` 的那一组）→ 15 项全绿。

## 没做的

- 没发 npm、没推送、没部署后端、没重打桌面应用（用户只让改版本号）。

## 发布与部署（2026-12-26）

- 用户先发的 npm：`zhiqu@1.4.9` 已是最新（`npm view zhiqu version` → 1.4.9）；把 npm 包下回来核对 `package/src` 与本地 `zhiqu-cli/src` 逐字节一致，`src/http.js` 里有 `uploadAllowanceMs`（第三百零九轮）。
- `JAVA_HOME=…temurin-17… ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" ENABLE_PINGLET=0 bash deploy/ubuntu/deploy-from-dev.sh` 成功（0/4 npm 检查 1.4.9 通过；mvn clean package；rsync 约 80 MB JAR；替换并重启）。
- 线上核对：`/api/harness/meta` → `cliLatest: 1.4.9`；首页 200；`zhiqu-backend` / `zhiqu-rag` / `caddy` 都是 active，后端 20:46:50 起来；服务器 `/app/zhiqu-backend.jar` sha256 `4f06be95099b78b1f575f587b83a3ff2c3b61548d59e33609254ae1c22ae0239` 与本地一致；`/deploy/zhiqu-cli/package.json` 是 1.4.9；启动日志正常。
- 推送 `origin/master`（`64074aa6` 第三百零九轮 + `0d0be1c7` 第三百一十轮及本节提交）。
