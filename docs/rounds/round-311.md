# 第三百一十一轮：命令行更新到 1.4.9，重打 macOS 桌面应用 2.1.1

用户 2026-12-26：「命令行更新到 1.4.9，重打桌面应用」。npm `zhiqu@1.4.9` 已发、后端已部署（第三百一十轮，cliLatest 1.4.9）：
这一轮把本机命令行升到 1.4.9，并把 macOS 桌面应用重打成 2.1.1（包里命令行 1.4.9，含第三百零九轮的上传余量）。

## 做了什么

- 本机命令行：`/opt/homebrew/bin/zhiqu update` → 1.4.8 → 1.4.9（PATH 上排在前面、实际在用的那一份）。它说另外还有一份
  `~/.local/node/bin/zhiqu`（1.1.2，排在后面），没动那一份。
- 桌面版本号：macOS / Windows 打包脚本的默认版本 2.1.0 → 2.1.1（`DesktopReleaseParityTest` 要求两端一致），
  `WindowsDesktopShellTest` 的默认 Windows 产物名、`deploy/desktop/README.md` 的例子、`desktop-release.yml` 的默认版本一起改成 2.1.1。
- `bash deploy/desktop/package-macos-native.sh 2.1.1` 出 `build/desktop-native/知趣象限.app`（110M）与 `知趣象限-2.1.1.dmg`
  （41M，42,761,167 字节，sha256 `62e2e44a9d54914d159b29cba1df0678e71330da8fca0ec2143eb57e32c1eccc`）。
- 核包：`Info.plist` 2.1.1；包里 `zhiqu-cli/package.json` 1.4.9、`src` 与仓库逐字节一致（`http.js` 有 `uploadAllowanceMs`）；
  12 个 skill 与仓库一致；Node v22.23.2；`codesign --verify --deep --strict` 过；dmg 挂载后应用与 build 产物一致。
  `DesktopPackageSkillsTest` 1 项、`DesktopReleaseParityTest` 4 项全绿。
- 覆盖本机 `/Applications/知趣象限.app`：2.0.7（CLI 1.4.6）→ 2.1.1（CLI 1.4.9），`ditto` 后 codesign、版本、`diff -rq` 对过，没启动应用。

## 待做

- 上传 `知趣象限-2.1.1.dmg` 到服务器 `/home/ubuntu/zhiqu-StudySystem/data/downloads/`，核对 `/api/desktop/downloads` 的 macOS 项
  和整包下载哈希（用户没说上传，自动模式权限挡了，等确认）。
- Windows 2.1.1 还没打（要 Windows 机器）；脚本默认版本号已经对齐 2.1.1。
