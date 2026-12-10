# 第二百七十九轮：命令行版本号 1.2.0 → 1.3.0

用户 2026-12-10：「改版本号」。

## 改了什么

**只改 `zhiqu-cli/package.json` 的 `version`**（1.2.0 → 1.3.0），别的没动。

选 minor（1.3.0）而不是 patch：这一轮加的是一批看得见的新东西
（Claude Code 对齐的命令与快捷键、底部状态行、新的欢迎框、四个内置 skill），
不是修 bug。按仓库的旧例（第二百六十八轮 1.0.5 → 1.1.0、2 39e8b8 1.1.2 → 1.2.0），
功能多的一轮走 minor。

## 版本号是唯一出处

- `src/version.js` 从 `package.json` 读它（`VERSION`、`USER_AGENT` 都从这儿来）；
- **服务器报给客户端的 `cliLatest` 也是从这个文件读的**
  （`zhiqu-backend/src/test/java/com/zhiqu/harness/CliVersionTest.java` 的 `sourceVersion()`
  直接读 `../zhiqu-cli/package.json`）—— 所以不用另外改一处。

## 验过

- `zhiqu --version` → `1.3.0`；
- `VERSION = 1.3.0`，`USER_AGENT = ZhiquCLI/1.3.0 (npm; darwin; node 26.13.1)`；
- 发布检查（`node scripts/check-release.mjs`）通过：默认服务器仍是 `https://zhiqustudy.com`；
- `mvn -o test -Dtest=CliVersionTest` → 2 项 0 失败（服务器那边认的就是 1.3.0）。

## 没做

## 发布与部署（2026-12-10，1.3.0 / 1.9.19）

- npm：`zhiqu@1.3.0` 已发布（`npx zhiqu@1.3.0 --version` → 1.3.0）。
- Git：`589c078d`（第二百七十四到二百七十九轮 + 版本号）已推送 `origin/master`。
- 桌面应用：`1.9.19` 已重打（安装包里 `zhiqu-cli` 为 1.3.0，含拆开的 `src/ui/` 和 4 个新内置 skill），
  sha256 `85f7fab574f4230908a794863ad8bece087567ef4b7ad44feadd91f84d422c1c`，已上传；
  `/api/desktop/downloads` 的 `macos.version` = 1.9.19。
- 后端：已部署；线上 `/api/harness/meta` 的 `cliLatest` = 1.3.0，网站 200、服务 `active`。
- 原先「这一轮改了 `zhiqu-cli/src`，要重打桌面应用才到用户手里」的账，这次已一起还上；
  Windows 安装包这轮没有重打（源码已提交，等要 Windows 安装包时再打）。
