# 第二百一十五轮（2026-12-01）：每轮影子快照和 `/undo`

`docs/harness-upgrade-plan.md` L1（M–L，用户体验项）。

## 判据

新增 `zhiqu-cli/test/snapshots.test.js` 5 条，先在未实现版本上全部见红：
- 修改的文件恢复、新建的文件删掉、删除的文件找回；
- 连续 `/undo` 回到上一轮、再上一轮；撤销后开始做新的一条，不把旧未来写回来；
- 用户自己的 `.git/HEAD`、`config`、`index` 一个字节不变，没进快照的忽略文件不动；
- `runTurn` 开工前自动存，`/undo` 只撤文件、不撤会话；没有快照时不叫模型。

## 改

- 新增 `src/snapshots.js`：`.zhiqu/snapshots/repo` 是独立 `GIT_DIR`，工作区是 `GIT_WORK_TREE`。不创建或修改项目的 `.git`，不读用户 / 系统 Git 配置，快照提交和恢复不跑项目钩子。
- 每个用户轮和 goal 轮开工时存一次；输出格式重写等内部推回不另存，避免 `/undo` 只退到同一轮的中间。
- 恢复快照前先列出未跟踪文件，`reset --hard` 后只删除“目标快照里也没有”的那些；不用 `git clean -fd`，不会把用户原有的未跟踪 / 忽略文件一起清掉。嵌套仓库目录不递归删。
- `/undo` 进入统一命令菜单。恢复后清掉本地读取指纹，下一次编辑要重新读，避免拿撤销前的内容覆盖文件。
- README 写明边界：只恢复文件，会话保留；本来被 Git 忽略、没进快照的文件不动。

## 验证

- 新测试 5 / 5 通过。第一次真跑发现 `git add -A -- . ':(exclude).zhiqu'` 仍会把 `.zhiqu` 当显式路径报 ignored；改为靠独立仓库的 `info/exclude` 排除后通过。
- 既有 `slash-menu`、`slash-picker`、`agent`、`exec`、`exec-command`、`goal` 共 70 条通过。
- `git diff --check` 通过。全量回归和 L2–L4 一起跑。
