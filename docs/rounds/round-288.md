# 第二百八十八轮：命令行版本号 1.4.0 → 1.4.1

用户 2026-12-11：「改版本号」。工作区没有新功能改动，按 patch 升到 1.4.1。

## 改了什么

- 只改 `zhiqu-cli/package.json` 的 `version`（1.4.0 → 1.4.1）。版本号唯一出处：
  `src/version.js` 读它，`zhiqu --version`、`User-Agent`、自更新比较都用同一份；
  后端 `CliRelease` 读的是打进 JAR 的同一份。

## 验过

- `zhiqu --version` → `1.4.1`；发布检查通过（默认服务器 `https://zhiqustudy.com`）。

## 没做

- 没发 npm、没重打桌面应用、没部署后端 —— 等用户说发布时再走。
