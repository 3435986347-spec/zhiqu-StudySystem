# 第二百八十五轮：修审查报告乙线剩下的 P2（rm 语义 / 共享规则文件 / token 样例 / bwrap 的 HOME）

用户 2026-12-10：「请修复审查报告乙线剩余 P2：统一 rm 与共享规则文件，补齐 token 记账样例，并隔离 bwrap 真实 HOME」。
审查报告：[`docs/cli-review.md`](../cli-review.md) 的 P2-2 / P2-3 / P2-5 / P2-8；
计划：[`docs/claude-parity-plan.md`](../claude-parity-plan.md) 第 8 步（这一步做完，第 8 步整条收口）。

## 四件事

### P2-3　删除只有一条路：走 delete_file（挪进回收站）

**原来**：`rm` 不在允许清单里，`run_command` 删不了文件 —— 报错里会说「删除文件用 delete_file」。
但**行内代码能删**：`python3 -c "import shutil; shutil.rmtree('x')"`、`node -e "fs.rmSync('x')"` ——
绕过「挪进回收站」，删了就没了。

**现在**：删除**只有一条路** —— `delete_file`（读过才能删、挪进 `.zhiqu/trash/`、能恢复）。
放开行内代码的那一层（命令行 + 有系统沙箱）再扫一遍代码内容，认出删除调用就拒（新拒绝理由 `INLINE_DELETE`），
报错指向 `delete_file`。服务器端那一层照旧（那边根本不放行内代码）。

认的是**删除调用**，不是路径 —— 路径藏在字符串里扫不出来：
`fs.rm` / `fs.rmSync` / `fs.unlinkSync` / 解构出来的 `rmSync` / `os.remove` / `shutil.rmtree` / `Path(...).unlink()` /
`os.RemoveAll` / `Files.delete` / 代码里的 `rm -rf`。

### P2-5　两套规则真正共用同一份事实

**原来**：`conformance/workspace-rules.json` 的 `extensions` 只有 42 项，生产默认是 66 项；
两个一致性用例都**拿文件里的列表**去造 guard —— 改生产白名单，共用用例不会变红。
命令行独有的两处放开（行内代码、git 只读子命令）在共用文件里一条都没有，也没有用例钉 `checkLocalCommand`。

**现在**：共用文件改成完整表达 ——

- `extensions`：生产白名单（66 项，两边必须与它一致）；
- `serverCommands` / `localCommands`：服务器端那一层 / 命令行那一层（命令行多 git）；
- `gitReadOnly`：git 只放哪几个子命令；
- `exec`：服务器端那一层的用例（两边都跑，28 条）；
- `localExec`：命令行那一层的用例（15 条，只有 JS 跑）。

两边的一致性用例都**先断言生产默认值与共用文件一致**（改生产白名单 → 共用用例当场变红），再跑用例。

### P2-8　token 记账的共享样例补齐

**原来**：样例只有 5 种形状（纯字符串 3 + 图 2）。最容易漂的 `reasoning_content` / `reasoning_blocks` /
`tool_calls` / `image_ref` / 内容不是字符串 —— 一样都没有；而且**两边的实现本来就对不上**：
Java 用 `String.valueOf`（Map 的 toString 是 `{a=1}`），JS 用 `JSON.stringify`（`{"a":1}`）；
Java 还不认 `image_ref`；内容块里没有文字的块，Java 一个 token 都不算。

**现在**：样例补到 11 条（期望值用一份独立的公式实现算出来，不 import 任何一边）；
Java 那一侧改成和 JS 同一套序列化（JSON），两边对拍。

### P2-2　bwrap 挡真实 HOME

**原来**：`bwrapArgs` 不收 `home`，只靠「`/home`、`/root` 这两个目录名」的约定把家目录换成空的。
家目录在别处（`/data/users/x`、`/srv/home`）时，沙箱里读得到用户的家目录。

**现在**：`home` 传进 `bwrapArgs`，真家目录单独挂一个空 tmpfs。工作区、工具链那几处是后面重新挂上去的
（bwrap 的挂载按顺序来，后面的盖前面的）。

## 判据

| 判据 | 在哪 | 扰动 | 红在哪 |
|---|---|---|---|
| 行内代码里不许删文件（8 种删除写法） | `test/delete-guard.test.js` | 把删除扫描关掉 | 红在「行内代码里不许删文件」 |
| 不是删除的行内代码照常放行 | 同上 | 同上 | 同上（别把正常活儿也拒了） |
| 服务器端那一层照旧拒行内代码 | 同上 | 同上 | 同上 |
| run_command 跑 rm：拒绝并指到 delete_file | 同上 | 同上 | 同上 |
| 有沙箱时行内代码里的删除也拒（走 local.js） | 同上 | 同上 | 红在「有沙箱时行内代码里的删除也拒」 |
| 共用文件里有命令行那一层的用例（localExec） | `test/conformance.test.js` | 把删除扫描关掉 | 红在「执行（命令行那一层）」 |
| 生产的那几份清单 == 共用文件里的那几份 | 同上 | 生产白名单去掉一个扩展名 | 红在「生产的那几份清单与共用文件是同一份」 |
| bwrap 挡真家目录 | `test/sandbox.test.js` | 家目录不再挂 tmpfs | 红在 bubblewrap 那条 |
| token 样例盖住最容易漂的几种形状 | `test/memory-accounting.test.js` | — | — |
| Java 侧与 JS 侧同一份样例对拍 | `WorkspaceRulesConformanceTest` / `HarnessImageAccountingTest` | Java 换回 `String.valueOf` | 红在「工具调用（tool_calls） expected 34 but was 28」 |
| Java 侧生产白名单 == 共用文件 | `WorkspaceRulesConformanceTest` | Java 白名单去掉 cmake | 红在「生产白名单改了，共用文件也要改」 |

**五处扰动都见过红**（备份放在 `src/` 外面，恢复用 `cp` + `touch`，最后 `clean` 全量）。

## 全量

- `zhiqu-cli`：`npm test` → **1164 项、1141 通过、0 失败**（跳过 23 是环境用例：20 项 Linux/bubblewrap 沙箱 + 3 项 Windows 真命令，不是通过）。
- `zhiqu-backend`：`mvn -o clean test` → 1387 项，**2 失败 + 40 个 error**：
  - 40 个 error 全是 `Previous attempts to find a Docker environment failed`（这台机器没有 Docker —— 公司不许下载，第六十二轮起就在个人电脑上做）；
  - 2 个失败：`ClaudeMdTest`（本轮文档还没收口，收口后绿）与 `DesktopPackageSkillsTest`（**老账**：
    `build/desktop-native/知趣象限.app` 是第二轮八十轮以前打的包，里面还是 `ui/detail.js`、
    没有 `batch.js` —— 桌面应用没重打包，第 280–283 轮起就红着）。

## 没做的

- **桌面应用没重打包**：`zhiqu-cli/src` 变了三处（execrules / sandbox），桌面包里还是旧的；
  `DesktopPackageSkillsTest` 因此红着（老账，不是这一轮造成的）。
- **没提交、没发 npm**：工作区里的改动都还没进 git。
- **行内代码里的删除是「拒」，不是「挪进回收站」**：把任意一段代码里的删除调用改成挪进回收站，
  没法在子进程外面做（代码在子进程里跑，拦不住它的系统调用）。审���报告给的两条路里选了「直接拒绝」。
- **`shell` 工具（整条 shell 命令）里仍然可以 `rm`**：那是另一条路 —— 命令整条摆在终端里、关在系统沙箱里、
  只碰得到工作区。规则文件里把这一条写明了（`localExec` 与 `exec` 两层分开）。
