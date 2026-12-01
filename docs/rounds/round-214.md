# 第二百一十四轮（2026-12-01）：以后会被执行的文件单独确认

`docs/harness-upgrade-plan.md` M11 第 2 件。上一轮已堵住系统服务的 Unix socket；这一轮管“写的时候不执行、以后用户正常操作时才执行”的文件。

## 判据

新增 `zhiqu-cli/test/autorun-files.test.js`：
- 认 `.husky/`、嵌套仓库 `.git/hooks/`、常见 hooksPath、`.envrc`、VS Code 工作区配置、GitHub Actions、pre-commit、devcontainer、`.npmrc`；
- `package.json` 只看 npm 生命周期脚本的新增或变化，改版本号和普通 `test` 脚本不惊动；
- ask 档即使用过“本会话都允许写文件”，仍只针对这一次询问；拒绝时文件和整个补丁都不落盘；
- auto 档不询问，但终端和工具结果都标出；shell 已经改完时也标出。

第一版 8 条有 4 条红：无扩展名的 husky 钩子在确认之前被扩展名清单拒绝，`.envrc` 同样没写进去；shell 没有提示。余下两条分别修正了重复确认文案和断言里提示顺序写反的问题。

## 改

- 新增 `src/autorun.js`，集中判断路径和 npm 生命周期脚本，生成说明什么时候会执行的提示。
- `write_file` / `edit_file` / `apply_patch` 在 ask 档单独问，没有“本会话都允许”选项；auto 档照原档位写并提醒。补丁里同时有删除时，自动执行文件的同意不代替删除确认。
- 写入和补丁的工具结果带提示；shell 根据前后文件差异补提示，`package.json` 同时比较改前内容。
- 写入准备只对识别出的自动执行路径绕过扩展名限制；普通读取和默认扩展名清单不变，`.git`、`.zhiqu` 保护和路径包含性检查不变。

## 验证

`node --test test/autorun-files.test.js test/shell-writes.test.js test/local-tools.test.js test/patch-udiff.test.js test/draft-tools.test.js`：52 过 / 0 失败。shell 用例在这台 Mac 的真 Seatbelt 中执行，不是只测字符串 helper。全量回归和后续 L1–L4 一起跑。
