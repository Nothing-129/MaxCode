# Codex 直连与验证

MaxCode 通过标准输入输出直连官方 [Codex App Server 协议](https://developers.openai.com/codex/app-server/)。桌面端与独立服务器复用 Rust 驱动。前端沿用原有会话、审批和消息事件，其他智能体的连接流程不变。

## 参考项目

以下为 2026 年 12 月 13 日查询 GitHub 公开仓库时的 Star 数。链接指向查阅的提交。只比较各项目连接 Codex 的代码路径。

| 项目 | Star 数 | 怎么连接 Codex |
| --- | ---: | --- |
| [T3 Code](https://github.com/pingdotgg/t3code) | 98,265 | [启动子进程](https://github.com/pingdotgg/t3code/blob/a5b1bffa6801d83fd1979c9d162ef2b04385a8f5/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L2049)，通过 [App Server 客户端](https://github.com/pingdotgg/t3code/blob/a5b1bffa6801d83fd1979c9d162ef2b04385a8f5/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L2284) 发送 [turn/start](https://github.com/pingdotgg/t3code/blob/a5b1bffa6801d83fd1979c9d162ef2b04385a8f5/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L8936) 和 [turn/steer](https://github.com/pingdotgg/t3code/blob/a5b1bffa6801d83fd1979c9d162ef2b04385a8f5/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts#L9818)。 |
| [Zed](https://github.com/zed-industries/zed) | 96,699 | [从 ACP Registry 安装 Codex](https://github.com/zed-industries/zed/blob/07bdb60c87f89c437caf2064da241397e8ed1c3a/docs/src/ai/external-agents.md#L57)，编辑器用 ACP 和外部智能体通信。 |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | 28,985 | [执行器启动 app-server](https://github.com/BloopAI/vibe-kanban/blob/09576b3e6589abe3ee11d090fc1abd506bc39272/crates/executors/src/executors/codex.rs#L453)，[Rust 客户端调用 thread/start 和 turn/start](https://github.com/BloopAI/vibe-kanban/blob/09576b3e6589abe3ee11d090fc1abd506bc39272/crates/executors/src/executors/codex/client.rs#L140)。 |
| [Symphony](https://github.com/openai/symphony) | 28,398 | [Elixir 客户端](https://github.com/openai/symphony/blob/be10a1b79df723d6d7612b5651c8522704dafb2e/elixir/lib/symphony_elixir/codex/app_server.ex#L321) 通过标准输入输出发送 App Server 请求，适合参考无人值守任务。 |
| [Happy](https://github.com/slopus/happy) | 25,060 | [启动 codex app-server --listen stdio://](https://github.com/slopus/happy/blob/4e82f4f37c8e5649a19076f800af6a101988cec1/packages/happy-cli/src/codex/codexAppServerClient.ts#L609)，使用原生轮次与中断接口。 |
| [Paradev](https://github.com/ParadevAI/Paradev) | 17,388 | 聊天运行时有独立的 [RPC 客户端](https://github.com/ParadevAI/Paradev/blob/762520514ac9a2e4c9aac3c3807913d256aa87b1/packages/chat-runtime/src/harness/codex/rpcClient/rpcClient.ts#L35) 和 [Codex 会话实现](https://github.com/ParadevAI/Paradev/blob/762520514ac9a2e4c9aac3c3807913d256aa87b1/packages/chat-runtime/src/harness/codex/codexAdapter/codexAdapter.ts#L283)。 |
| [Claude Code UI](https://github.com/siteboon/claudecodeui) | 14,992 | 普通聊天用 [Codex SDK 的 runStreamed](https://github.com/siteboon/claudecodeui/blob/5223ff3b33912658a9a379082f6acdcdef07b33e/server/modules/providers/list/codex/codex-runtime.provider.ts#L377)，旁路提问用 [App Server 临时分叉](https://github.com/siteboon/claudecodeui/blob/5223ff3b33912658a9a379082f6acdcdef07b33e/server/modules/providers/list/codex/codex-runtime.provider.ts#L575)。 |

[T3 Code 的说明](https://github.com/pingdotgg/t3code/blob/a5b1bffa6801d83fd1979c9d162ef2b04385a8f5/README.md) 还列出 Claude Code、OpenCode、Grok Build、Antigravity、Kiro、Pi、Muse Code、fx 和通用 ACP 支持。MaxCode 保持现有的智能体维护范围。

## 连接流程

1. 优先使用显式 `CODEX_PATH`。未指定路径时，查找托管 CLI、系统或 npm 安装和旧托管目录内的官方 CLI。手动安装和自动更新都使用 `@openai/codex`。数据库沿用既有智能体标识。安装路径切换不会改写历史会话中的 `model_provider`。
2. 启动 `codex app-server --listen stdio://`。使用 App Server v2 的逐行 JSON-RPC 消息完成 `initialize` 和 `initialized`。MaxCode 每个连接独占进程，保留各工作目录、环境变量和协作令牌的隔离。备用进程只做第一步握手，不创建空会话。
3. 新建用 `thread/start`。恢复先用 `thread/read` 读取原线程标识与提供商，再用该提供商调用 `thread/resume`。找不到记录、写锁冲突或身份不符时保留原会话，返回恢复错误。分叉用 `thread/fork`，确认新线程身份后释放父线程。
4. 用户消息走 `turn/start`，追加指令走带 `expectedTurnId` 的 `turn/steer`，取消走 `turn/interrupt`。请求是否送达无法确认时保留错误，避免自动重发。后台命令由 `thread/backgroundTerminals/list` 确认，再以原生进程标识停止。
5. [协议驱动](../../src-tauri/src/acp/connection/codex/mod.rs) 把事件留在现有会话通道中。[配置](../../src-tauri/src/acp/connection/codex/settings.rs) 以 CLI 返回的模型能力和生效权限为准。[审批](../../src-tauri/src/acp/connection/codex/requests.rs) 沿用 MaxCode 的用户确认、提问和计划审核队列。

## 连接耗时

托管版安装时已经检查 CLI 版本和 App Server 能力。连接时核对当前激活路径与可执行权限，复用安装记录，系统安装或其他指定路径仍检查版本。已开始预热的同项目备用进程最多等 100 毫秒。线程身份核验完成后，首次模型列表的所有分页共用 75 毫秒，尚未返回的页面继续在后台读取。读取旧目标不会单独推迟首条消息。

在本机后端日志中按连接 ID 查找以下记录。每段以毫秒计。恢复旧会话时，HTTP 请求会等到确认原线程，因此请求耗时和会话耗时有重叠，不能相加。

- `Codex status check` 记录需要单独检查安装状态时的耗时。
- `Codex connection request` 记录启动前检查和创建、绑定连接的耗时。
- `[codex-connect]` 记录新会话的进程准备和备用进程等待时间。
- `Codex session ready` 记录启动与握手、配置、打开线程和准备选择器的耗时，`warmed` 表示是否实际复用了握手。

## 下一句建议

同一后端在 SQLite 的 `reply_cache` 中按会话缓存最新一轮的最多 3 条建议，不保存预测输入，不写入聊天记录。应用重启或空闲连接回收后，重新连接原会话时按会话 ID、智能体会话标识和配置版本恢复，不再次请求模型。新消息、删除会话、切换开关或保存配置都会清除旧建议。缓存最多保留 1,000 个会话，优先淘汰最久未使用的条目；30 天未使用即失效，启动或写入新条目时清理。建议是明文，请像保护聊天记录一样保护数据库和备份。

在「设置 → 系统 → 猜我回复模型」配置一次，同一 MaxCode 后端的桌面、浏览器和手机共用配置与开关。默认关闭，不读取标题或对话模型。首次使用先保存再开启。新版桌面端进入工作区时，若本机后端尚无配置，自动复制旧版已保存的模型、地址、密钥、请求头、参数、提示词和原开关状态，无需打开设置。已有后端配置不会被覆盖，包括已关闭的配置。普通浏览器不会自动上传凭据，在空服务器上需主动保存或开启才能导入。迁移保留原始本地配置，不再写入；跨端同步不覆盖正在编辑的表单。测试使用示例问答，不保存配置。

[后端设置](../../src-tauri/src/commands/prediction_settings.rs)与标题模型一样保存到 SQLite 的 `app_metadata`，不是加密存储。请保护数据库及备份，远程连接请使用 HTTPS。设置读取接口只返回密钥配置状态和请求头名称，值留空时沿用相同地址下的凭据；修改地址后需要重新填写。聊天请求不传凭据。开关只修改已保存的配置，立即生效。保存和切换都会更新配置版本，通过 WebSocket 通知其他客户端重新读取；过期写入会被拒绝。建议沿用 `prediction_client` 字段标记共享配置版本，避免显示旧结果。

智能体正常回复后，MaxCode 在最新回复的操作栏正下方显示最多 3 条按可能性排序的建议，与回复一起滚动。下一步明确时只给 1 条；有几个有根据、彼此不同的方向就给几个，不硬凑。没有合适建议或正在编辑排队消息时不显示。输入和采纳建议后胶囊仍保留，直到下一条消息发出。点击建议文字会替换输入框中的文字并聚焦；点击建议右侧的回车图标会直接发送这条建议，不发送也不清空已有草稿和附件。触屏上发送图标常显。空输入框同时以原有灰字预览第一条建议。鼠标悬停胶囊时，灰字切换到对应建议，移开后恢复第一条。按 Tab 或点击输入框内的采纳箭头即可填入当前预览，不会发送。旧版只返回单条文字的服务器仍只使用输入框内建议。自动化任务、聊天渠道、取消或失败的回复都跳过预测。环境变量 `CODEX_ACP_PROMPT_SUGGESTIONS=false` 仅关闭 Codex 的预测。

Claude Code、Grok、Pi、DeepSeek、Google Antigravity 和 ZCode 通过[共享会话事件](../../src-tauri/src/acp/reply_suggestions.rs)获取用户文本和最后一次工具调用后的主智能体回复。只在内存中保留同一连接、会话和共享配置版本下最近 3 轮已启用预测的问答，不从旧会话补读。新消息、切换会话或断开连接会取消旧请求。

[Codex 建议生成逻辑](../../src-tauri/src/acp/connection/codex/suggestions.rs) 用 `thread/turns/list` 读取当前会话最近 3 轮，核对最新轮次 ID。只取已完成轮次的用户文字和最后一条正式回复，排除附件、工具记录、中间进度、项目规范和技能说明。缺少可用问答或服务商配置时跳过预测，不回退到会继承会话上下文的采样接口。

[独立预测请求](../../src-tauri/src/acp/prediction.rs) 默认使用 Low 推理等级，支持修改和恢复 [MaxCode 默认提示词](../../src-tauri/src/acp/prediction-prompt.txt)。仍在使用上一版默认提示词的配置会自动使用新默认，自定义提示词保留。按 o200k_base 计算 4,000 Token 预算，包含提示词、消息及预留的 160 Token 协议开销。超长时优先保留最新问答的末尾。服务端计量以返回用量为准。每次最多请求一次。基础地址自动追加 `/responses`，也可直接填完整的 `/responses` 或 `/chat/completions` 地址。自定义 Authorization 优先于 API Key。额外参数不能覆盖模型、对话历史或工具。接受 JSON 的 `suggestions` 数组，兼容旧 `suggestion` 字段和单行纯文本。过滤无效及重复项，每条最多 240 个字符，最多保留 3 条。

右下角用量弹窗按会话单列预测费用。按服务商返回的模型估算，未返回模型名时使用本轮预测配置的模型名。收到匹配的采样结果时记录模型和用量，即使建议为空也记录。只汇总输入、缓存、输出均有效的记录，缓存命中率为缓存读取总数除以含缓存的输入总数。估算时从输入扣除缓存部分，再按缓存单价计入。未返回用量的结果仅计入返回次数。取消后丢弃的结果、超时和失败请求不在统计范围内。历史数据无法补录，标准 API 单价不代表账号实际扣费。

用户发出新消息、分叉会话或断开连接时，驱动会取消等待中的采样。超过 20 秒的预测、旧轮次的结果和空内容均丢弃。预测失败不影响正常聊天。

## 如何复测

在已准备好 Node、pnpm 和 Rust 环境的 macOS 或 Linux 仓库根目录执行以下命令。最后三条命令调用本机安装的官方 CLI，本次验证使用 0.177.1。三项测试各自创建临时配置和会话文件。第一项由本机的 Responses 测试服务提供模型回复，第二项只读取导入的示例历史，第三项只创建空线程。均不需要真实模型账号。

```sh
pnpm upstream:guard:validate
pnpm exec vitest run src/maxcode-contracts/codex-app-server src/components/chat/permission-dialog src/lib/permission-request
cd src-tauri
cargo test --no-default-features --lib acp::connection::codex::contract
MAXCODE_TEST_CODEX_BINARY="$(command -v codex)" cargo test --no-default-features --lib real_codex_roundtrip_and_provider_change -- --ignored
MAXCODE_TEST_CODEX_BIN="$(command -v codex)" cargo test --no-default-features --lib native_app_server_reads_imported_history -- --ignored
MAXCODE_TEST_CODEX_BINARY="$(command -v codex)" cargo test --no-default-features --lib measure_cold_warm_and_concurrent_codex_drafts -- --ignored --nocapture
```

[真实 CLI 测试](../../src/maxcode-contracts/codex-app-server.contract.rs) 覆盖创建会话、切换模型和推理强度、变更默认提供商后的恢复、历史读取、完整分叉和定点分叉。还会在模型请求进行中追加指令和中断，取消命令审批、拒绝修改文件、执行只读命令，再验证压缩和代码审查之后仍能继续对话。

[模拟进程](../../src/maxcode-contracts/fixtures/codex-app-server.cjs) 用于复现乱序消息、连接异常、并发审批、提问、计划审核、目标和后台终端。[接口测试](../../src/maxcode-contracts/codex-app-server-web.contract.rs) 使用临时数据库以及真实 HTTP 和 WebSocket 路由，连接这个模拟进程，检查模型切换、会话快照、消息顺序与断开连接。

[预热与并发测试](../../src/maxcode-contracts/codex-standby.contract.rs) 在临时用户主目录下创建独立的 `CODEX_HOME` 和托管安装目录，使用符号链接指向指定的 CLI。它会等待 125 秒后核对备用进程是否被复用，再同时开启两个会话，验证更改其中一个的权限、断开该会话都不影响另一个。

[建议契约](../../src/maxcode-contracts/codex-suggestions.contract.rs) 覆盖上下文筛选、输入预算、发送新消息时取消和过期结果。验证实际安装的 CLI 时，在仓库根目录执行以下命令。测试在临时目录和本机模拟模型上续聊旧会话，检查建议出现在会话快照中，并确认重开后历史只有两轮真实问答。

```bash
pnpm desktop:pack
MAXCODE_TEST_CODEX_BINARY="$(command -v codex)" pnpm desktop:upgrade-smoke
```

## 使用时需要注意

- 「设置 → 常规 → 会话内工具」提供独立的「Codex 实时反馈」开关，默认开启，保存后立即生效。Codex 回复时，按发送快捷键（默认 Enter）或点闪电按钮可插入当前回合。想等回复结束后再发，展开按钮旁的菜单，选择「加入队列」。这次选择只对当前消息生效。
- 关闭开关或会话尚未确认原生插话能力时，回复中按发送快捷键会排队。若插话时该轮已经结束，或有权限请求等待确认，完整消息和附件会转入队列。发送结果无法确认时，输入框保留草稿，方便核对。
- `CODEX_PATH` 可指定 CLI 的绝对路径或系统可找到的命令。指定的程序无效时，设置页会提示检查路径。路径应指向支持 `app-server` 的 Codex CLI。
- 当前会话未明确选择权限预设时，沿用 Codex 的原生配置。审批窗口只提供服务器允许且客户端支持的操作。某些命令只能取消整轮，单次拒绝文件修改后可以继续当前轮。
- 连接相关的前端 API 仍沿用 `acp_connect`、`acp_prompt` 等名称。只有后端与 Codex 子进程之间的协议发生了变化。其他智能体仍走各自原有的连接流程。
