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

- **没发 npm**（版本号改了，`npm publish` 没跑）；
- **没重打桌面应用** —— 这一轮改了 `zhiqu-cli/src`，桌面应用里的那份命令行还是旧的
  （第二轮七十一 / 七十三轮的账：要 `bash deploy/desktop/package-macos-native.sh <版本>`）。
