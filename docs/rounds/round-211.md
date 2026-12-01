# 第二百一十一轮（2026-12-01）：验证规则跟语言走

`docs/harness-upgrade-plan.md` M1（M）。用户 2026-11-27 同意扩展：收尾验证认 `node --test`、pytest、go test、cargo test，仍然只跑这一次改到的测试文件；系统提示里只认 node:test 的说法一起改掉。

## 计划

原来：
- 系统提示要求验证脚本「写成 tests/<名字>.test.js……node:test」，Python、Go、Rust 仓库也一样；
- 收尾验证（`evidencePlan`）只认 `*.test.js` 跑 `node --test`。SWE pilot 全是 Python，pytest 那两题在所有场次都是 0。

改成按语言：
- **JS**：`*.test.js` → `node --test 文件…`（照旧）；
- **Python**：`test_*.py` / `*_test.py`（不含 conftest）→ `python3 -m pytest -q 文件…`；
- **Go**：`*_test.go` → `go test ./<所在目录>`，同一个包只跑一次；
- **Rust**：工作区根下的 `tests/<名字>.rs` → `cargo test --test <名字>`。src 里的 `#[cfg(test)]`、嵌套 crate 不猜。

规矩照旧：
- 一种语言最多 3 个（Go 按包算），几种语言混着改不猜；
- 不跑整仓（`go test ./...`、`cargo test`、`npm test`）；
- 只在沙箱里跑、60 秒；
- 路径要拼进 shell 命令，只许字母数字和 `. _ - /`、不许 `..`，不合格的这次一条都不跑（不完整的检查会让人以为都过了）。

验收标准里写明的那一行也认，但只认安全的样子：`pytest x.py`、`go test ./pkg`、`cargo test --test x`；后面带着别的命令、带 `-exec` 这类参数的不认。

系统提示那一句改成「用这个项目已有的测试框架和目录（Python 用 pytest 的 tests/test_<名字>.py，Go 用 <名字>_test.go，Rust 用 tests/<名字>.rs）；项目里还没有测试就写 tests/<名字>.test.js（node:test）」。系统提示改了，前缀缓存会断一次。

`.tmp-*.js` 要先收成测试才能删（第一百七十四轮）的规矩只管 JS 的临时脚本，Python 的 `.tmp-*.py` 本来就不拦，所以不存在「只认 node:test、错拦 Python」，没动。

## 结果

- 新判据 `test/evidence-langs.test.js` 8 条：
  - 前 7 条实现前 6 条红；路径安全那条是对照，旧实现什么都不认，当然也不拼；
  - 第 8 条是端到端：这一轮写了 `tests/test_x.py`，收尾时 harness 在沙箱里真跑了 `python3 -m pytest -q tests/test_x.py`。这台机器没装 pytest，照实回了非 0 的退出码，不判通过。
  - 老判据 `evidence.test.js` 照样过。
- 扰动 10 处：
  - 第一遍有 2 处没红。「几种语言混着改不猜」那句是死防护：下面只在恰好一种语言时才跑，去掉它不改行为，已删，改成注释；
  - 验收那一行里 go 的正则放宽不红：补了「后面带别的命令」「带 -exec」的样本才红。
  - 其余（路径安全、3 个上限、Go 按包、Python / Rust 的文件匹配、pytest 那一行、系统提示）都红了。
- 全量 `npm test`：935 / 912 过 / 1 失败 / 22 跳。失败的仍是「真 Chrome」（环境）。
- Go、Rust 这台机器上没装，只有纯函数判据，没有端到端。效果（Python 题）要靠 L2 配对量，要花钱，留到 A/A 那一轮。
