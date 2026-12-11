# 第二百九十三轮：命令行版本号 1.4.2 → 1.4.3

用户 2026-12-11：「更新版本号」。先把 PR #11（第二百九十二轮：计划审批面板、后台更新等）合进 master，
再给这一批改动准备发布版本；按 patch 升到 1.4.3。

## 改了什么

- 只改 `zhiqu-cli/package.json` 的 `version`（1.4.2 → 1.4.3）。版本号唯一出处：
  `src/version.js` 读它，`zhiqu --version`、`User-Agent`、自更新比较都用同一份；
  后端 `CliRelease` 读的是打进 JAR 的同一份。

## 验过

- `zhiqu --version` → `1.4.3`；发布检查通过（默认服务器 `https://zhiqustudy.com`）。

## 发布与部署（2026-12-11，1.4.3 / 桌面 2.0.0）

- npm：`zhiqu@1.4.3` 已发布（`npx zhiqu@1.4.3 --version` → 1.4.3）。
- Git：`6a17a7b9` 已推送 `origin/master`。
- 桌面应用：用户定这一版把桌面应用版本号跨到 **`2.0.0`**；已重打（安装包里 `zhiqu-cli` 为 1.4.3，
  含第二百九十二轮的 `hooks.js` 等），sha256 `fb456e85f9f762541ea2994adc5fd61e0ff09cf9299dc3252ed05b0d37e1316e`，
  已上传；`/api/desktop/downloads` 的 `macos.version` = 2.0.0。
- 后端：已部署；线上 `/api/harness/meta` 的 `cliLatest` = 1.4.3，网站 200、服务 `active`。
