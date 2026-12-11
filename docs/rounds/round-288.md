# 第二百八十八轮：命令行版本号 1.4.0 → 1.4.1

用户 2026-12-11：「改版本号」。工作区没有新功能改动，按 patch 升到 1.4.1。

## 改了什么

- 只改 `zhiqu-cli/package.json` 的 `version`（1.4.0 → 1.4.1）。版本号唯一出处：
  `src/version.js` 读它，`zhiqu --version`、`User-Agent`、自更新比较都用同一份；
  后端 `CliRelease` 读的是打进 JAR 的同一份。

## 验过

- `zhiqu --version` → `1.4.1`；发布检查通过（默认服务器 `https://zhiqustudy.com`）。

## 发布与部署（2026-12-11，1.4.1 / 1.9.21）

- npm：`zhiqu@1.4.1` 已发布（`npx zhiqu@1.4.1 --version` → 1.4.1）。
- Git：`e6f1ef7c` 已推送 `origin/master`。
- 桌面应用：`1.9.21` 已重打（安装包里 `zhiqu-cli` 为 1.4.1），sha256 `6c53af68833aec168a00579749124f729171168bfb60e6f84357be46220eb5a2`，
  已上传；`/api/desktop/downloads` 的 `macos.version` = 1.9.21。
- 后端：已部署；线上 `/api/harness/meta` 的 `cliLatest` = 1.4.1，网站 200、服务 `active`。
