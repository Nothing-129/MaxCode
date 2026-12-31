# AGENTS.md

This file provides guidance to Code Agent when working with code in this repository.

## 工作协议

- 打开网页、本地 HTML 预览、截图或进行交互式浏览器测试时，默认使用 Ego 浏览器。先读取 `ego-browser` 技能并运行 `ego-browser skill`，按指引操作。给用户查看的预览页须保留在 Ego 中。除非用户明确指定其他浏览器，否则不直接启动 Chrome 等其他浏览器；Ego 不可用时先告知用户，征得同意后再切换。
- 以当前工作目录所属的仓库为本次任务范围。如果在该仓库内找不到任务相关的内容，先告知用户并请用户确认目标目录。得到用户明确确认前，不得自行到其他目录或仓库搜索、修改或执行任务。
- 用户已授权通过 SSH + rsync 将本仓库工作区直接同步到自己的 `226-server`，仅用于 MaxCode 远程构建、测试与验证，不经 GitHub。除此之外，上传或推送只允许到用户自己的 GitHub 仓库，禁止上传或推送到上游仓库。不得向其他主机同步。
- 用户要求发版构建时，推送标签不是完成。按 [本地 Mac 发版流程](docs/releasing/local-mac.md#每次发版) 查找本次标签和提交对应的 Release，核对 `MaxCode macOS arm64` 的实际任务标签。若请求 `maxcode-release-mac-arm64` 且仍在排队，按流程启动本机一次性虚拟机；已有调度或已接单时不重复启动。必须核实 GitHub 任务已分配 Runner 且为 `in_progress` 或已成功，才能报告 Mac 构建已开始。受阻时明确报告原因，不擅自切换云端。
- 合并上游前必须从 `main` 创建临时集成分支，并在合并提交前运行
  `pnpm upstream:impact`。命中下游重叠文件或行为热点时，需要评审对应上游提交，
  不得用 `ours` / `theirs` 批量覆盖。
- 新增或改变下游专属或与上游不同的用户可观察行为时，必须在
  `src/maxcode-contracts/` 新增或更新独立契约测试，并在
  `config/maxcode-upstream-hotspots.json` 新增或更新对应登记。按
  [上游集成维护流程](docs/maintenance/upstream-integration.md#登记新的-maxcode-行为)
  更新下游功能表，并按下文「代码检查与测试」选择验证范围。行为不变的重构运行相关既有契约测试。
- 在已授权范围内直接完成调查、可逆修改和验证。次要细节不明确时，采用合理、可逆的假设继续，并说明会影响结果的假设。需要用户决定关键需求、确认重大范围变更、补充授权或批准不可逆操作时，先完成可以独立开展的工作，再向用户确认。
- 技能指南与用户明确指令冲突时，以用户明确指令为准。技能要求暂停或确认时，指出技能名称和具体条款，并说明它如何影响当前任务。

## 智能体维护范围

- 仅维护 Claude Code、Codex、Grok、Pi、DeepSeek、Google Antigravity、ZCode 七种智能体。
- 设置、创建会话的智能体目录及后台自动更新仅面向这七种；隐藏新增自定义智能体入口。
- 其他智能体的实现和历史数据暂时保留；上游集成跳过其专属适配、版本和界面改动。
- 共用功能仅吸收对上述七种有价值的部分，不恢复其他智能体入口。
- ZCode 完整跟随上游的 William `zcode-acp-server` 集成，使用 ACP 会话记录与上游运行时发现。版本以 [ACP 注册表](src-tauri/src/acp/registry.rs) 为准。不恢复已移除的本地 SQLite 历史解析、别名迁移及自定义模型/模式兼容逻辑。

## 项目概述

MaxCode 是一个多智能体编码工作台，它将七种智能体（Claude Code、Codex CLI、Grok、Pi、DeepSeek、Google Antigravity、ZCode）统一到一个工作区中，支持会话聚合和多智能体协作，支持桌面安装，独立服务器部署。

## 技术栈

- **桌面运行时**: Electron（`electron/` 主进程 + preload，复用共享 Rust 服务）；旧 Tauri 壳已退役
- **服务器运行时**: 独立 Rust 二进制（Axum HTTP + WebSocket）
- **前端**: Next.js 16（静态导出模式）+ React 19 + TypeScript（strict）
- **样式**: Tailwind CSS v4 + shadcn/ui（radix-maia 风格）
- **国际化**: next-intl
- **数据库**: SeaORM + SQLite
- **包管理器**: pnpm

## 代码检查与测试

### MaxCode 默认远程编译服务器：226（`226-server`）

- **禁止在本机编译 MaxCode。** 前端构建、类型检查、测试、lint 及 Rust build、check、test、clippy 等统一在 226 排队执行。远端离线、排队、校验失败或缺依赖均不得回退到本机。不要在本机启动开发服务器或常驻编译、测试监听进程。
- 从仓库根目录使用 `bash scripts/check-226.sh`，脚本自动切换 Rust 目录。`--doctor` 仅检查远端环境，不构建或切换提交。例如：
  ```bash
  bash scripts/check-226.sh --doctor
  bash scripts/check-226.sh --sync-only  # 同步和校验快照，不编译
  bash scripts/check-226.sh pnpm exec tsc --noEmit --pretty false
  bash scripts/check-226.sh pnpm test src/maxcode-contracts/search-scope.contract.test.tsx
  bash scripts/check-226.sh pnpm build
  bash scripts/check-226.sh cargo check --locked --no-default-features --bin maxcode-server
  ```
- `226-server` 是 Linux x86_64 专用验证机。默认同步当前工作区，包括已暂存、未暂存的修改及非忽略的新增源码，反映本地删除。无需提交、推送、拉取或创建临时分支。`--head` 仅用于显式验证本地已提交基线，不代表工作区验证通过。不要为验证擅自提交或推送。
- 使用 `scripts/snapshot-226.py` 生成快照清单，排除 `.git`、被忽略的未跟踪文件、依赖、编译产物、环境配置和常见密钥。不得同步真实凭据、私有会话数据、用户数据库或项目外文件。不要绕过脚本直接同步整个目录。
- 远端 `~/.cache/maxcode-check` 下每次任务创建独立的 `jobs/job.*` 目录，增量复用 `source` 源码缓存，按文件校验 SHA-256 后才允许构建。共享工具链、依赖及 Cargo 缓存，`queue.lock` 串行执行；等待时不要重复提交。任务结束清理独立目录，远端保留最近一次源码缓存。同步或验证失败时报告原因，不回退到本机。
- 本机仅做编辑、查看差异、`git diff --check`、`bash -n` 等轻量操作。macOS 专属验证、原生打包、桌面 smoke 和发版不能用 Linux 结果替代；需要 Mac 时先报告限制，未经用户另行明确授权不得在本机执行。

按改动范围运行必需检查和相关测试。改动涉及共享路径、检查失败需要定位，或仍有具体风险时，再扩大验证范围。下列命令按适用场景选用。

- 小功能和局部修复只运行受影响的测试及必要检查，跳过本地全量测试和全量契约检查。若更新了下游行为登记，运行 `pnpm upstream:guard:validate` 校验清单，再单独运行相关契约测试。CI 继续按原流程运行全量检查。
- 纯文档改动通常检查差异、链接和引用的命令。
- 普通前端改动优先运行相关 Vitest 用例。涉及静态导出或构建配置时，运行 `pnpm build`。
- 桌面启动或打包链路有改动时，运行对应的打包和 smoke 检查。

### 前端

```bash
bash scripts/check-226.sh pnpm eslint .
bash scripts/check-226.sh pnpm test
bash scripts/check-226.sh pnpm test:coverage
bash scripts/check-226.sh pnpm build
```

### 后端 Rust（在仓库根目录调用 226）

```bash
# Electron 桌面后端
bash scripts/check-226.sh cargo check --locked --no-default-features --features native-keyring --bin maxcode-server --bin maxcode-mcp
bash scripts/check-226.sh cargo test --locked --no-default-features --features native-keyring --bin maxcode-server --lib

# 服务器模式
bash scripts/check-226.sh cargo check --locked --no-default-features --bin maxcode-server
bash scripts/check-226.sh cargo test --locked --no-default-features --bin maxcode-server --lib
bash scripts/check-226.sh cargo clippy --locked --no-default-features --bin maxcode-server --lib -- -D warnings

# maxcode-mcp 协作伴生进程（多智能体委托）
bash scripts/check-226.sh cargo check --locked --no-default-features --bin maxcode-mcp
bash scripts/check-226.sh cargo clippy --locked --no-default-features --bin maxcode-mcp -- -D warnings

# 解析器快照只读检查；不得自动改写共享构建目录中的快照
bash scripts/check-226.sh cargo test --locked --features test-utils
```

### 本地桌面安装包（macOS Apple Silicon，仅限另行明确授权）

当前桌面入口使用 Electron：

```bash
pnpm desktop:dev
pnpm desktop:build:dmg
```

产物位于 `electron/dist/`，详细流程见 [Electron 构建说明](electron/README.md)。打包流程使用
`--no-default-features --features native-keyring` 编译共享 Rust 后端和 MCP 伴生进程，
默认从 `src-tauri/target/release` 取用二进制。

默认 CI 和发布流程使用 Electron。`pnpm desktop:pack` 生成解包应用，
`pnpm desktop:smoke` 验证包内前端和后端的启动链路。

Electron 开机启动使用原生登录项 API，支持已打包的 macOS/Windows 应用。
旧 Tauri 壳、透明桌宠浮窗、原生远程工作区连接管理及旧开机启动实现已退役，
不得在上游合并时恢复。共享 Rust 后端继续位于 `src-tauri/`，该目录名不代表
依赖 Tauri。`@tauri-apps/cli` 仅供 `pnpm server:sign` 生成兼容的服务器签名。
范围和数据兼容说明见 `docs/maintenance/desktop-runtime-migration.md`。

## 架构

### 运行模式

Electron 桌面入口位于 `electron/main.cjs`，由主进程管理本机
`maxcode-server` 子进程，通过 HTTP/WebSocket 复用共享业务。`electron/preload.cjs`
提供受限原生能力，打包配置为 `electron/electron-builder.cjs`。

共享 Rust 包包含两个二进制，默认 feature 为空：

- **`maxcode-server`**（无 feature，`--no-default-features`）：独立服务器模式，仅编译 Axum HTTP API + WebSocket
- **`maxcode-mcp`**（无 feature）：per-launch stdio MCP 伴生进程，被注入到代理 CLI 的 MCP 配置中，向 LLM 暴露**异步**子智能体委托工具。

### 共享核心

- **`app_state.rs`** — `AppState` 共享状态结构，Electron 与服务器共用
- **`web/event_bridge.rs`** — `EventEmitter` 将后端事件广播给 WebSocket 客户端
- **`web/router.rs`** — Axum 路由，接受 `Arc<AppState>`
- **`web/handlers/`** — HTTP API 端点，全部使用 `Extension<Arc<AppState>>`

### Rust 后端（`src-tauri/src/`）

后端负责读取和解析本地文件系统上的代理会话文件：

- **`app_state.rs`** — 共享状态（db、连接管理器、事件广播器）
- **`models/`** — 共享数据结构
- **`parsers/`** — 每个智能体一个解析器
- **`commands/`** — 业务逻辑，`_core` 函数由 HTTP handlers 调用
- **`web/`** — Axum HTTP API + WebSocket + 静态文件服务 + 认证中间件
- **`acp/`** — Agent Client Protocol 连接管理
- **`db/`** — SeaORM + SQLite

### 前端（`src/`）

#### 核心库（`lib/`）

- **`transport/`** — HTTP/WebSocket Transport，供 Electron 和浏览器共用
- **`adapters/`** — AI 响应到组件渲染的适配器
- **`types.ts`** — Rust 模型的 TypeScript 镜像
- **`api.ts`** — 主 API 客户端
- **`platform.ts`** — Electron 原生桥接及浏览器回退

#### 国际化（`i18n/`）

- 支持 10 种语言：英语、简体中文、繁体中文、日语、韩语、西班牙语、德语、法语、葡萄牙语、阿拉伯语
- 使用 next-intl 框架，消息文件存放在 `i18n/messages/`

### 数据流

Electron 桌面：前端 `fetch()` / WebSocket → 本机 Rust 服务 → 共享业务；原生操作通过 preload → Electron IPC
服务器模式：前端 `fetch()` → Axum HTTP API → 同一业务逻辑 → 返回 JSON
实时通信：后端事件 → EventEmitter（WebSocket 广播）→ 前端

### 条件编译约定

- `native-keyring` — Electron 后端启用系统钥匙串，沿用已有凭据；服务器默认关闭
- `test-utils` — 仅测试启用的共享测试工具
- `_core` 后缀函数 — 接受普通引用参数（`&AppDatabase`、`&EventEmitter`），供 HTTP handlers 调用

## 关键约束

- **Codex 提供商与历史保护**：`model_provider` 是历史会话绑定的持久标识。调整模型、登录方式或接口地址时，不得顺手切换该标识。用户授权迁移时，先备份，再同步处理 Codex SQLite 索引、原始 `.jsonl` 及 `.jsonl.zst` 副本中的提供商标记；保留会话 ID、消息内容和字节偏移，并验证旧会话可查看、可恢复。不得用新建空会话代替恢复失败的旧会话，也不得通过切换配置目录隐藏历史。

- **升级保护**：桌面默认使用 `app.maxcode/maxcode.db`、`~/.maxcode` 和 `maxcode` 钥匙串。首次启动按[存储升级说明](docs/maintenance/maxcode-storage-upgrade.md)复制并校验旧库和配置，保留原件。不得把空目录或撤回版本的标记当作迁移成功，不得在迁移失败后新建空库。保留旧 `CODEG_*` 路径覆盖。

- **仅支持静态导出**：`next.config.ts` 设置 `output: "export"`，不支持动态路由（`[param]`），必须使用查询参数替代
- **路径别名**：`@/*` 映射到 `./src/*`，导入写法为 `@/lib/utils`、`@/components/ui/button`
- **服务器部署**：通过环境变量配置（`MAXCODE_PORT`、`MAXCODE_HOST`、`MAXCODE_TOKEN`、`MAXCODE_DATA_DIR`、`MAXCODE_STATIC_DIR`）

## 代码风格

- Prettier：无分号、尾逗号（es5）、2 空格缩进、80 字符宽度
- ESLint：next/core-web-vitals + typescript + prettier
- TypeScript：strict 模式，启用 `noUnusedLocals` 和 `noUnusedParameters`
- Rust：2021 edition，使用 `thiserror` 定义错误类型

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
