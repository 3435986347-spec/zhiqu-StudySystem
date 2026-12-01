# 第二百一十七轮（2026-12-01）：可选 ripgrep 搜索

`docs/harness-upgrade-plan.md` L3（S）。

## 做法

- `LocalTools` 启动时从 PATH 找 `rg`，没有就保持原路径；也可以注入命令做确定性测试，不增加 npm 依赖。
- 保留原来的目录遍历、扩展名、glob、`.gitignore`、跳过目录、权限与文件数 / 时间预算。遍历结束后只把候选文件分批交给 `rg`，所以不用再维护第二套忽略规则。
- 快速路径限于单行 ASCII 字面查询。JavaScript 正则（语法和灾难性回溯预算不同）、非 ASCII 查询（GBK）、草稿仍由原扫描器做。
- 普通命中用 `rg --json`；`files_only` 用 `--count --null`，路径里的冒号 / 换行不靠猜。每批最多 200 个文件、48KB 参数，输出最多 16MB，仍有超时。
- `rg` 不存在、退出码 ≥2、超时、输出太大、JSON 异常、非 UTF-8 行、命中行带 NUL 都丢弃快速结果，从头完整走一次 JS；不拿半截结果拼回去。

## 判据

新增 `test/search-rg.test.js`，用 `test/fixtures/fake-rg.cjs` 真起外部进程：
- 同一个工作区分别走快速路和 `rg: null`，默认、上下文、files_only、ignore_case、glob、include_ignored、单文件、无命中，content / summary 必须一字不差；
- 普通 80 条和 files_only 80 个文件的截断提示相同；
- 正则和非 ASCII 不调用 rg；
- rg 失败、bytes 回应、NUL 命中都回退，而且每次只试一次。

“真的调用了 rg”两条判据在未接入时先红；接入后第一次真跑又发现 monotonic 返回小数、Node 的 `spawnSync` timeout 必须是整数，修为向上取整。

## 验证与边界

- 新增 4 条通过；既有 `search`、`read-search-options`、`odd-files`、`glob` 共 31 条通过。
- **这台 Mac 没有 rg**：本轮验证的是外部进程协议、结果对照和回退，不是实际 ripgrep 二进制，也没有宣称大仓库提速数值。真 rg 的计时留到有它的机器。
