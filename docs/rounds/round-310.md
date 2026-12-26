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
