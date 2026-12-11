# 第二百八十六轮：命令行版本号 1.3.0 → 1.4.0

用户 2026-12-11：「改版本号」。

## 改了什么

**只有一处**：`zhiqu-cli/package.json` 的 `version`：`1.3.0` → `1.4.0`。

版本号只有一个出处（`src/version.js` 从 package.json 读；服务器的 `cliLatest` 从打进 JAR 的那一份读 ——
`CliRelease`），所以这一处改完，`zhiqu --version`、服务器告诉命令行的「最新版本」、
打进桌面应用的那份命令行，都跟着是 1.4.0。

**为什么是小版本、不是补丁**：1.3.0 之后（第二百八十到二百八十五轮）多了新命令
（`/batch`、`/add-dir`）、内置 skill 8 → 12、界面整段重排，还修了缓存前缀不变式和安全边界 ——
功能变了，走小版本号。

## 判据

- `zhiqu --version` → 1.4.0；
- 发布检查通过（默认服务器是 https，不指向本机）；
- `CliVersionTest`（Java）2 项 0 失败 —— 打进 JAR 的那一份 == package.json 的那一份。

## 全量

- `zhiqu-cli`：`npm test` → 1164 项、1141 通过、0 失败（跳过 23 是环境用例）。

## 发布与部署（2026-12-11，1.4.0 / 1.9.20）

- npm：`zhiqu@1.4.0` 已发布（`npx zhiqu@1.4.0 --version` → 1.4.0）。
- Git：`576f6f0e`（第二百八十到二百八十七轮 + 版本号 1.4.0）已推送 `origin/master`。
- 桌面应用：`1.9.20` 已重打（安装包里 `zhiqu-cli` 为 1.4.0，含 `/batch`、12 个内置 skill、删掉备用屏详情页），
  sha256 `6fda703bb965c09cf5c61953d7639a918b78fbba1b88c7367add014b4f7562e3`，已上传；
  `/api/desktop/downloads` 的 `macos.version` = 1.9.20。
- 后端：已部署；线上 `/api/harness/meta` 的 `cliLatest` = 1.4.0，网站 200、服务 `active`。
- Windows 安装包这轮没有重打。
