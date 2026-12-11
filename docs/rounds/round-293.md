# 第二百九十三轮：命令行版本号 1.4.2 → 1.4.3

用户 2026-12-11：「更新版本号」。先把 PR #11（第二百九十二轮：计划审批面板、后台更新等）合进 master，
再给这一批改动准备发布版本；按 patch 升到 1.4.3。

## 改了什么

- 只改 `zhiqu-cli/package.json` 的 `version`（1.4.2 → 1.4.3）。版本号唯一出处：
  `src/version.js` 读它，`zhiqu --version`、`User-Agent`、自更新比较都用同一份；
  后端 `CliRelease` 读的是打进 JAR 的同一份。

## 验过

- `zhiqu --version` → `1.4.3`；发布检查通过（默认服务器 `https://zhiqustudy.com`）。

## 没做

- 没发 npm、没重打桌面应用、没部署后端 —— 等用户说发布时再走。
