# 第二百八十七轮：版本号显示不对 —— PATH 上有两份 zhiqu，`zhiqu update` 问错了 npm

用户 2026-12-11：「看一下为什么版本号显示有错误」。

## 查出来的（都在这台机器上量的）

| 现象 | 真实原因 |
|---|---|
| `zhiqu` 显示 1.1.2 | PATH 上有**两份**：`/opt/homebrew/bin/zhiqu`（1.3.0，12:26 刚装）和 `/Users/hmz/.local/node/bin/zhiqu`（1.1.2，Dec 7 装的）。那个终端是在 homebrew 那份存在**之前**开的，zsh 把 `zhiqu` 的位置记在命令哈希表里 → 一直跑旧的那份（新开的 shell 里 `which zhiqu` 已经是 homebrew 那份）。 |
| `npm i -g zhiqu@1.3.0` 装完还是 1.1.2 | 装到了 homebrew 那个前缀（PATH 上那个 npm 的全局目录），跑着的却是 `~/.local/node` 前缀里的旧拷贝 —— 装的根本不是正在跑的那一份。 |
| 「有新版本 1.2.0」 | `~/.zhiqu/update-check.json` 里的缓存（Dec 10 20:04 查的，缓存一天）。服务器现在报的是 **1.3.0**（`/api/harness/meta`），缓存过了期才刷新。 |
| `zhiqu update` 说「不是 npm 全局装的」 | 它问的是 PATH 上那个 npm 的 `npm root -g`（homebrew 的），跟正在跑的那份（`~/.local/node/lib/node_modules/zhiqu`）不是一个地方 → 判成「不是全局装的」，给的建议（`npm i -g zhiqu@1.3.0`）**还是装到另一个前缀去**，改不了现状。 |

**版本号本身没错**：它显示的就是正在跑的那一份的版本。错的是「更新更新不到正在跑的那一份」。

## 改了什么

`zhiqu-cli/src/selfupdate.js`：

1. **更新用自己那个 npm**：从正在跑的这一份所在的位置往上找，找到带 `bin/npm` 的那一层 —— 那就是装上它的
   那个前缀，用**它自己的 npm** 去问版本、去装（`npm root -g` 也问它）。原来问的是 PATH 上那个 npm。
   理由：npm 的全局前缀是按**跑它的那个 node** 算的，不是按它自己在哪儿 —— 机器上有两个 npm 时，
   PATH 上那个 npm 的前缀可能是另一处。
2. **PATH 上还有别的 zhiqu 时说出来**：路径、版本、谁排在前面（排在前面就盖住正在跑的这一份）；
   zsh 里 `hash -r` 能立刻换过来。
3. `runNpm` 多一个 `binary` 选项（用指定的 npm，不靠 PATH）。

## 判据（新增 3 条，两处扰动见过红）

| 判据 | 扰动 | 红在哪 |
|---|---|---|
| 跑着的那一份是另一个 npm 前缀下的：用它自己那个 npm 更新 | 回到「问 PATH 上那个 npm」 | 红在「用它自己那个 npm 更新」 |
| PATH 上还有另一份 zhiqu：说出路径、版本、排在前面 | 不报 PATH 上别的几份 | 红在「PATH 上还有另一份 zhiqu」 |
| 源码目录（npm link）：照旧说 git pull | — | — |

## 在真机器上量的

- `owningNpm` 认得准：`{"prefix":"/Users/hmz/.local/node","npm":"/Users/hmz/.local/node/bin/npm"}`；
- `otherCopiesOnPath` 认得准：`/opt/homebrew/bin/zhiqu`（1.3.0，排在前面）；
- 新开的 shell 里 `zhiqu --version` → **1.3.0**（旧终端里要 `hash -r`）。

## 全量

`npm test` → **1167 项、1144 通过、0 失败**（跳过 23 是环境用例）。

## 没做的

- **没动他机器上的任何东西**：旧的那份（`~/.local/node` 里的 1.1.2）还在，`hash -r` 也不替他跑。
- **发布**：`zhiqu@1.4.0` 已发 npm（含这一轮的 `owningNpm` 修复），桌面 1.9.20 已上传，后端已部署（`cliLatest` 1.4.0），
  提交 `576f6f0e` 已推送；旧机器上的另一份 zhiqu 仍要用户自己 `hash -r` / 重装。
- **版本检查的缓存还是一天**（`src/update.js`）：所以「有新版本 1.2.0」这种过期数字还会出现一天
  （`zhiqu login` 会强制查一次，立刻刷新）。要不要缩短缓存期、或者把「这是缓存里的」说出来，没擅自改。
