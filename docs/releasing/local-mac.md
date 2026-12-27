# 用隔离的 Apple Silicon Mac 构建发布包

仅影响包含新版 `release.yml` 的新版本标签。`MAXCODE_LOCAL_MAC` 未启用时仍用 GitHub `macos-26`。Windows、Linux、前端、草稿创建和正式发布始终走云端。常规 macOS 测试使用下述独立开关。桌面构建只读仓库，签名、公证、smoke、校验通过后暂存 Actions artifacts；云端发布任务等所选平台全部成功再上传草稿和发布。

## 首次启用

1. 在 `Nothing-129/MaxCode` 的 Settings → Rules → Rulesets 为 `v*` 标签启用创建、修改和删除限制，仅允许可信管理员绕过。核对默认分支、发布提交、依赖和工作流；将外部贡献者的工作流审批设置为全部需要批准。不要批准不可信的自托管任务。**公开仓库的其他工作流也可能请求同一 Runner，标签不是安全边界。**
2. 准备一次性 Apple Virtualization.framework macOS ARM64 虚拟机，使用空白非管理员构建账户，有图形桌面登录、SSH、完整 Xcode（已接受许可）、Rustup、系统钥匙串可用于临时签名。禁用宿主共享目录、剪贴板、凭据和内网访问；只允许必要的出站访问及宿主 SSH。不要登录个人 Apple ID 或 GitHub。保存未接收过任务的干净快照。签名仍使用现有 GitHub Apple secrets。
3. 在宿主核对并信任虚拟机 SSH 主机指纹，使用专用 SSH 密钥。确认 `gh` 登录仓库所有者。准备好后执行 `gh variable set MAXCODE_LOCAL_MAC -R Nothing-129/MaxCode --body true`。不要将管理员令牌交给虚拟机。

## macOS 测试

- 设置仓库变量 `MAXCODE_LOCAL_MAC_TESTS=true` 后，仅仓库所有者本人推送 `main` 或手动运行 `main` 的 Test 时使用本地 macOS。PR、其他用户和其他分支只用 GitHub 托管机器。测试任务仅有仓库读取权限，不注入发布凭据。
- 主机须预先部署专用 `.git/maxcode-vm/lifecycle.py` 和密钥（不入库），确认控制器支持 `test.yml`、精确校验远端 main 提交与任务标签，且与发布共用同一把锁。先连接 SSD，核对干净的本地 main 与远端一致，再运行 `bash electron/scripts/run-mac-tests.sh RUN_ID`。可用 `gh run list -R Nothing-129/MaxCode -w test.yml --commit "$(git rev-parse HEAD)"` 查询编号。不要同时启动多个调度脚本。
- 顺序执行 Rust Electron、Rust Server、Electron 打包与 smoke；每项单独检查防火墙、注册一次性 Runner、关机并丢弃副本。一个测试失败仍继续其余测试。重跑失败项使用原运行编号。无常驻监听，未启动调度脚本时任务会排队。
- 主机离线时，执行 `gh workflow run test.yml -R Nothing-129/MaxCode --ref main -f macos_runner=cloud` 切回云端。长期停用请删除 `MAXCODE_LOCAL_MAC_TESTS`。不改变 Release 的调度开关。

## 每次发版

本机已部署 `.git/maxcode-vm/lifecycle.py` 时，优先由它执行下方的虚拟机与 Runner 流程，不再单独运行 `start-release-mac.sh`：

1. 在仓库根目录用 `gh run list -R Nothing-129/MaxCode -w release.yml --commit "$(git rev-parse HEAD)" --json databaseId,headBranch,headSha,status` 核对目标标签、提交和运行编号。用 `gh run view RUN_ID -R Nothing-129/MaxCode --json jobs` 找到 `MaxCode macOS arm64` 的 `databaseId`（下称 `JOB_ID`，不是 `RUN_ID`）。矩阵尚未生成时继续等待。
2. 用 `gh api repos/Nothing-129/MaxCode/actions/jobs/JOB_ID --jq '{status,conclusion,labels,runner_name}'` 检查任务。仅当该任务排队且请求 `maxcode-release-mac-arm64` 时，确认下方安全前提、外接 SSD 已连接、工作区干净，且 `lsof .git/maxcode-vm/lifecycle.lock` 无锁占用、没有其他调度在运行，再执行 `python3 electron/scripts/launch-mac-release.py JOB_ID`（替换为数字编号）。控制器在独立会话中运行，关闭终端或退出 MaxCode 后仍会继续。保持 Mac 登录、供电和 SSD 连接，勿并发启动其他调度器。用 `tail -n 20 .git/maxcode-vm/release-JOB_ID.log` 核对启动和清理结果。启动命令返回 PID 只代表已创建进程。免注册预检用 `python3 electron/scripts/launch-mac-release.py --probe`，日志为 `.git/maxcode-vm/release-probe.log`。
3. 再查同一 `JOB_ID`，确认 `runner_name` 非空且状态为 `in_progress`，或任务已成功。若持续排队，检查控制器输出；缺少本机控制器、磁盘或安全检查失败时报告阻碍，不绕过校验。构建启动不等于发布完成，发布结果看整个 Release。

- 所有者从主分支推送受保护的版本标签。确认 Actions 中 `MaxCode macOS arm64` 请求 `maxcode-release-mac-arm64`、没有其他可疑排队任务。在宿主仓库运行 `bash electron/scripts/start-release-mac.sh runner@虚拟机地址`，保持终端、网络和宿主唤醒。脚本检查来宾环境，从 GitHub 获取并核对 Runner 校验和，经 SSH 传入仅一次任务的 JIT 配置，不安装常驻服务。每次任务结束或失败后销毁虚拟机或恢复干净快照，清理意外残留的离线 Runner。
- 本机预检：在空白副本中运行 `MAXCODE_RUNNER_PROBE_ONLY=1 bash electron/scripts/start-release-mac.sh runner@虚拟机地址`，验证非管理员桌面、Xcode、Rustup 和 Runner 二进制，不向 GitHub 注册。可用 `MAXCODE_RELEASE_SSH_CONFIG` 指定宿主专用 SSH 配置。若来宾 `~/runner-cache` 存有 GitHub 指定版本的压缩包，复用前仍须校验 SHA-256。预检后销毁副本，不直接在同一副本上再次运行。
- 云端备用：先取消同标签等待中的运行，再用 `gh workflow run release.yml -R Nothing-129/MaxCode --ref vX.Y.Z -f macos_runner=cloud`（替换为实际未发布的版本标签）。不能选 main；重跑旧标签仍使用旧工作流。没有自动超时切换。
- 停用：`gh variable delete MAXCODE_LOCAL_MAC -R Nothing-129/MaxCode`，并在 Settings → Actions → Runners 确认无残留。已排队的本地任务需另行取消。
