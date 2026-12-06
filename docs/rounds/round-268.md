# 第二百六十八轮

命令行版本号从 `1.0.5` 改到 `1.1.0`（用户 2026-12-07 要的）。

## 改了什么

- `zhiqu-cli/package.json`：`version` `1.0.5` → `1.1.0`。这个文件是版本号唯一出处：`src/version.js` 读它，`zhiqu --version`、`User-Agent`、自更新比较都用同一份；后端 `CliRelease` 读的是打进 JAR 的同一份 `zhiqu-cli/package.json`。
- 没有 lock 文件要跟；没有改任何逻辑；后端 `cliMinimum` 仍是 `0.1.0`（旧版命令行照常可用，只提示更新）。

## 验证

- `node bin/zhiqu.js --version` → `1.1.0`；`node scripts/check-release.mjs` → 发布检查通过（默认服务器 `https://zhiqustudy.com`）。
- 命令行全量 `npm test`：1083 项、1006 过、5 失败、72 跳过。5 条失败全是这台机器的环境 / 性能问题，和版本号无关：pty 起不了真终端、Chrome 调试连接被关、macOS 沙箱探测不到、4000 文件搜索 5 秒超时、DNS 返回 IPv6 不符合那条只认 IPv4 的旧断言。
- 后端 `CliVersionTest`、`UbuntuDeployTest` 全绿；`HarnessMetaIntegrationTest` 因没有 Docker 跳过。

## 没做的

- 没 `npm publish`；没部署后端（所以线上 `/api/harness/meta` 的 `cliLatest` 还是部署时打进 JAR 的旧版本，部署后才会报 1.1.0）；没重打桌面应用。要发版 / 部署再说。
