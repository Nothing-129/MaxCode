# MaxCode 首次启动时的存储升级

安装新版前正常退出旧版。第一次打开新版时，程序会自动复制数据库和配置、校验会话，然后打开原来的工作区。数据量大时需要一些时间，也需要为副本和临时文件留出磁盘空间。后续启动直接使用新库。

**请保留旧目录。** 部分历史会话的工作目录、技能链接和附件记录含有旧绝对路径。旧版只能看到升级前的数据库，升级后新增的会话不会同步回旧库。不要交替运行两个版本。

## 默认位置

| 内容 | 升级前 | 升级后 |
| --- | --- | --- |
| macOS 桌面 | `~/Library/Application Support/app.codeg/codeg.db` | `~/Library/Application Support/app.maxcode/maxcode.db` |
| Windows 桌面 | `%APPDATA%\app.codeg\codeg.db` | `%APPDATA%\app.maxcode\maxcode.db` |
| Linux 桌面 | `$XDG_DATA_HOME/app.codeg/codeg.db` | `$XDG_DATA_HOME/app.maxcode/maxcode.db` |
| 独立服务器 | `<系统数据目录>/codeg/codeg.db` | `<系统数据目录>/maxcode/maxcode.db` |
| 用户配置、技能、本地 npm 工具 | `~/.codeg/` | `~/.maxcode/` |
| 桌面系统钥匙串服务名 | `codeg` | `maxcode` |
| 自定义数据目录或 Docker 挂载卷 | `<原目录>/codeg.db` | `<原目录>/maxcode.db` |

Linux 未设置 `XDG_DATA_HOME` 时使用 `~/.local/share`。服务器无法取得系统数据目录时，会从启动目录下的 `.codeg-data` 迁到 `.maxcode-data`。上传文件、工作区背景、ACP 记录、耗时记录和聊天目录随数据目录一起复制。系统另存的智能体更新文件和 ACP 缓存也会按原来的用途迁移。日志、临时下载和旧进程锁无需复制。

### 自定义目录和已有部署

- `MAXCODE_DATA_DIR` 指定数据目录。程序只在此目录查找旧库，保留挂载点，不会搜索旁边的其他安装。Docker Compose 沿用 `codeg-data` 卷和已有服务名，升级时保留卷及项目名。
- 显式设置 `MAXCODE_HOME` 会继续使用该配置目录，也会改变附件、背景和 ACP 记录的根目录。没有自定义配置时保持该变量未设置。升级时保留原有的目录设置，不要为了改名而手动指向空目录。
- `MAXCODE_HOST`、`MAXCODE_PORT`、`MAXCODE_TOKEN`、`MAXCODE_STATIC_DIR` 和 `MAXCODE_PUBLIC_URL` 用于服务器。新的非空变量优先，对应的旧 `CODEG_*` 变量继续有效。桌面内部连接由 Electron 单独管理，不会覆盖数据库中保存的 Web 服务端口或令牌。

## 数据保护

1. 启动时先加锁，再检查数据库文件。日志提前建出的目录、撤回版本的 `.maxcode-layout-complete` 和 `.maxcode-imported-from-codeg.json` 都不能证明新版数据库已经就绪。
2. 已有的 `maxcode.db` 不会被旧库覆盖。若只有旧名的库，默认选择撤回后继续使用的 `app.codeg/codeg.db`。若该库没有项目和会话，且早期试迁的 `app.maxcode/codeg.db` 有记录，则使用有记录的库。两个旧库都有数据时保留两份原件，不按 ID 自动拼接不同历史。
3. 用 SQLite 只读快照带入已提交的 WAL 内容。在临时副本上升级表结构、执行 `integrity_check`，对比项目 ID、路径、会话 ID、项目归属、智能体类型和外部会话 ID 的校验值。原生智能体的历史、Codex 的 `model_provider` 和原始消息文件保持原样。
4. 配置和附件先复制到临时目录。已识别的试迁副本出现冲突时，被替换的文件保存在对应根目录的 `.maxcode-before-upgrade-<随机编号>` 中。没有试迁标记的用户配置优先保留，同名文件不覆盖。内部软链接指向新副本，失效和指向目录外的链接不跟随。
5. 开始复制前用 `.maxcode-db-import-v2` 记录所选来源。文件复制完成且旧库未发生并发变更后，才把已校验的临时库放到 `maxcode.db`。若在发布数据库后退出，下次启动继续初始化，保留新库中已有的修改。成功后清理有专用标记的迁移临时副本，用 `.maxcode-storage-v2` 记录完成状态。
6. 桌面按已导入的账号、频道和本地团队逐项补齐新钥匙串中的缺项。旧项保留。系统拒绝访问时，下次启动重试未完成项。`.maxcode-keyring-v2` 只保存待处理项的键名摘要。服务器沿用 `tokens.json`。Electron 窗口及渲染器偏好保留在原应用配置目录。

## 偏好、登录和历史会话

- Electron 首次打开窗口之前，先在原应用配置目录读取 `renderer-preferences.json`。需要改名时，先保存不含登录令牌的 `renderer-preferences.before-maxcode.json`，再用临时文件原子替换当前偏好。备份只写一次。遇到损坏文件时停止启动并保留原件。
- 只改程序认识的键名，包括主题、语言、未读标记、最近项目、草稿、排队消息等。相同设置同时有新旧两份时优先使用新版。草稿正文、附件地址、第三方配置和项目路径原样保留。已删除的草稿不会从备份自动恢复。自定义 CSS 中沿用旧输入框、滚动条和编辑器类名的选择器，在应用样式时自动适配，保存的 CSS 原文不变。
- 网页在读取主题、语言和登录状态之前转换浏览器存储和语言 Cookie。新值写入并确认后才移除旧键。旧网页的登录令牌可继续使用。桌面使用启动时的临时凭据，不把网页令牌写进偏好文件。
- 新建的引用使用 `maxcode://`，旧消息中的 `codeg://` 仍然能打开。既有 Codex 提供商 ID（包括 `codeg`）、模型目录引用和 ACP 记录标识保持有效。升级不改写 Codex 索引、原始消息或压缩副本。已完成初始化的 Git 工作树沿用原标记，避免升级后重复执行初始化命令。
- Android 将已保存连接的密文、初始化向量和活动连接 ID 一起复制到新配置，沿用原有的系统加密钥匙。新安装使用新名称。移动端也可以连接仍在运行旧网页的服务器。

## 必须保留的旧标识

- 既有的 Electron 应用 ID `app.codeg.electron` 与 Android 包名 `app.codeg.web`（GitHub 现有下载包为 `app.codeg.web.debug`） 让系统识别同一应用，确保更新能接上原安装。
- 新版桌面和服务器使用 `maxcode-server`、`maxcode-mcp`。服务器发布包同时提供旧入口，以便旧安装器和正在运行的旧更新程序完成升级。Docker 继续挂载既有卷，网络可使用 `maxcode` 别名。
- 新版备份使用 `.maxcode.zip` 或 `.maxcodebak` 和 `db/maxcode.db`，仍可读取旧版 ZIP、`.codegbak` 和旧恢复快照。新版格式为 v3，旧版程序无法读取新版备份。

## 启动失败时

桌面端迁移超过约一秒时会显示进度窗口。标题中的数字表示当前阶段处理的文件和目录数量，切换目录时会重新计数。复制期间每次收到处理进度都会延长等待时间。请让迁移完成，避免反复结束进程。

Windows 可按 `Win + R` 打开 `%APPDATA%\MaxCode\logs\desktop.log`。从最后一次 `desktop-start` 开始查看，`storage-upgrade` 表示迁移阶段，`ready` 表示存储已就绪。早期版本没有进度日志。若出现 `fatal-error` 或 `backend-unexpected-exit`，请保留对应错误和版本号，分享前遮住用户名和私人路径。若日志时间没有变化，请先确认启动了正确的安装文件。

- 先完全退出新旧两个版本，检查启动错误、磁盘空间和目录权限。若旧版正在恢复备份，先用旧版完成恢复。排除原因后重新打开新版即可重试。
- 如果检测到库损坏、只剩 WAL 或旧进程锁、重试时原来的库缺失、已完成升级后新库丢失或关键目录指向异常链接，启动会停止。请先确认原磁盘已挂载。不要手工创建空库、单独移动数据库主文件、删除完成标记或覆盖另一份库。
- 需要人工恢复时，先在程序完全退出的状态下保留新旧数据和配置目录的完整副本，包括同名 `-wal`、`-shm` 和恢复快照。根据项目、会话和最近修改时间核实要恢复的版本，必要时用已验证的备份恢复。

## 发布前验证

执行 `pnpm desktop:pack` 后运行 `pnpm desktop:upgrade-smoke` 和 `pnpm desktop:smoke`。前者使用隔离目录模拟普通启动，检查旧项目、Codex 和 ZCode 会话正文、配置、草稿、附件、Web 认证、原文件以及再启动。对测试用的 Codex SQLite 索引、原始消息和压缩副本逐字节比较。在 macOS 和 Linux 上还用模拟 Codex 服务验证恢复原会话的请求。可设置 `MAXCODE_PREVIOUS_BACKEND` 指向上个版本的桌面后端，让旧版本实际创建测试数据库。后者检查打包应用的窗口和服务启动。

在装有 Codex CLI 的 macOS 或 Linux 上，还可以验证真实的会话恢复。指定 CLI 的绝对路径后，测试会新建临时用户目录，启动只监听本机的模型服务，用 CLI 创建一个旧提供商会话。再让新版打开同一会话、追加第二轮消息并重启。测试检查会话 ID、提供商 ID、原始字节、上下文和两轮消息，不读取个人 Codex 配置。模型回答是测试数据。

```bash
MAXCODE_TEST_CODEX_BINARY="$(command -v codex)" pnpm desktop:upgrade-smoke
```

如有前一版本的后端，可同时设置 `MAXCODE_PREVIOUS_BACKEND`，使用它实际建立旧数据库。未指定时由当前版本生成测试库并布置旧目录。上述命令仅用于验证，用户首次启动新版时不需要执行。
