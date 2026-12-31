# MaxCode 下游功能清单

2026-12-30 原生对话实验 `chat.native-cli-experiment`：Pi 和 Claude Code 的智能体设置可选 ACP（默认）、原生仅对话或原生工具审批，保存并重新连接生效。`MAXCODE_CLI_DRIVER` 分别为 `acp`、`native_text`、`native`。未指定方式时，服务环境变量 `MAXCODE_NATIVE_PI_CHAT`、`MAXCODE_NATIVE_CLAUDE_CHAT` 可通过受信任的 CLI 绝对路径启用仅对话模式。支持图片、文本资源、模型及思考等级选择，Pi RPC 按原始头部 ID 查找恢复会话，支持插话；工具模式须先验证审批扩展启动。工具模式通过现有宿主策略接入 MaxCode 自带的 MCP 伴生进程，使用每连接临时配置，不读取项目 MCP 配置。Pi 扩展注册伴生工具，沿用同一审批入口。审批中取消时先发送 `abort`，再明确拒绝未决确认，避免 Pi 继续等待或执行工具。Claude 通过严格 MCP 配置加载，流式文字与完整回复去重。两种驱动都支持插话，Claude 按 UUID 核对用户消息回显，未确认的输入不自动重发。可从已保存回复分叉至新会话，不原地截断旧历史。Pi 仅复制活动分支至指定节点，Claude 使用 `--fork-session` 和 `--resume-session-at`；候选进程通过握手后才切换。Pi 恢复自身可能追加思考等级记录，分叉操作不写父文件。226 上通过 `bash scripts/check-226.sh pnpm exec npm exec --yes --package=@earendil-works/pi-coding-agent@1.12.0 -- python3 scripts/smoke-native-pi.py` 或替换为 `@anthropic-ai/claude-code@2.1.358` 和 `scripts/smoke-native-claude.py`，使用真实 CLI 和隔离模拟模型验证。仅限可信项目，不是操作系统沙箱。

2026-12-30 消息搜索接口 `chat.message-index`：按每批最多 8 个会话只读解析当前会话文件，返回原始轮次 ID、轮次和块下标及摘要。SQLite FTS5 默认使用内存；通用设置可开启独立明文索引 `message-search-v1.sqlite`，每分钟检查会话版本，未变更的静态会话最多复用一天，支持重建和关闭删除，不迁移工作区数据库。短于三个字符的查询按字面匹配。全局搜索的「消息」页按项目和智能体筛选，每次搜索 64 个会话，可继续查找更早的会话。选择后按轮次 ID 定位到对应消息组，在支持 CSS 高亮的环境中短暂标出匹配文字。已接力的会话按可见时间线重新组装历史，不单列已停用的原生会话；搜索不改写外部会话 ID。

2026-12-30 长会话增量传输 `chat.history-delta`：在相同窗口重新读取时，按 32 轮的完整序列化内容校验连续前缀，从首个变化块开始返回。客户端验证窗口、摘要、长度和会话 ID，无法复用时重新读取。Pi 与 Claude 详情读取可缓存已解码的完整 JSONL 行（共享最多 8 个文件、估算 48 MiB，Claude 每文件最多估算 24 MiB，读取时淘汰超过 90 秒的缓存）。重读时校验已缓存前缀全部字节，只解码未缓存的尾部；截断、原地修改或未完成行均不复用错误记录。每次仍重新计算活动分支、消息分组及工具关联。其他解析器仍完整解析。窗口化历史可按需读取超过 64 KiB 的成功 Bash 结果（同轮配对、无图片或智能体统计），先发约 1 KiB 预览，展开后按会话、轮次、块位置、工具 ID 和完整摘要核对再显示。整段导出不采用预览；按需读取不恢复解析器此前已截掉的内容。

2026-12-30 重启恢复 `chat.restart-recovery`：`maxcode_turn_outcome` 按会话保存最近运行状态，与原有状态在同一事务内写入，不存消息正文。区分执行中、正常完成、失败、用户停止、断开和重启中断。启动时只标记遗留运行记录，不修改会话绑定和未读回执；旧版无记录的会话沿用时间判断。子智能体和自动化任务由原有机制处理，不在此处重发。只有已连接且空闲的会话所有者可以请求先检查进度再继续，不自动重发原消息。

| 范围 | 当前行为 | 保护项 |
| --- | --- | --- |
| 对话切换工作文件夹 | 普通项目对话空闲时可从输入框下方选择另一个已打开的项目。预览并编辑上下文，发送下一条消息时才切换。每个文件夹和智能体组合保留独立原生会话，切回时恢复；沿用原标签和时间线，不移动或回滚文件。 | `chat.agent-handoff` |
| 同一会话跨智能体接力 | 模型面板只列已启用的智能体。预览后有新消息时须刷新并再次发送，保留所选范围和手动编辑。发送下一条时才切换，保留同一标签和一条侧栏记录，按时间展示切换位置。切回时恢复该智能体原会话，只补充离开后的内容。有未完成的轮次、审批或排队消息时先处理完。 | `chat.agent-handoff` |
| 智能上下文接力 | 默认在本机按原文选取最初需求、约束与决策、近期对话和执行结果，保留发言人与摘录序号。输入框上方与左边缘对齐的接力按钮显示来源、接手方和上下文方式。电脑点击打开浮层，手机点击打开底部面板。点「完成」或收起面板保留编辑，点「取消接力」回到原智能体。可在面板内为当前设备开启 AI 摘要。开启后，切换智能体预览时把最多 48,000 个 UTF-16 代码单元预算内的摘录脱敏后发给已启用的「猜我回复」模型，使用独立提示词。服务端按会话、摘录和配置版本在内存复用最近 16 项，超时、未启用或生成失败时标明回退原文。交接内容最多 16,000 个 UTF-16 代码单元，不带思考、系统消息、工具参数、原始输出或附件。超出范围可在预览里分页选取。启用会话读取且目标支持 MCP 时，允许当前接手方通过 `get_session_info` 的 `before_turn` 按需读取交接范围内的较早摘录。可在预览中关闭。编辑内容、选择最近 5 或 10 轮、选择不带上下文均关闭本次回查。 | `chat.agent-handoff` |
| 消息送达与断线恢复 | 连接就绪、会话空闲且队列已确认为空时直接发送，已上传的图片只传文件引用。等待连接、已有待发消息、智能体忙碌或接力首条仍走队列。服务端核对目标会话，按会话和消息 ID 去重。丢失响应时按 ID 核实，未确认的消息保留待检查，迟到的回执清理对应待发项。重连按历史进度替换已保存的本地轮次，保留未写完的回复。回执表示已交给连接管理器，不代表模型已完成。 | `chat.prompt-delivery` |
| Codex 模型显示管理 | 所有登录方式都可以按名称或 ID 搜索模型，逐项控制聊天列表显示。官方模型和显示管理在宽面板分两列，窄面板单列。名称和 ID 仅大小写或分隔符不同的只显示一行。本机仅保存隐藏项，新增模型默认显示，保留当前会话模型，不改写 Codex 模型目录。 | `chat.codex-model-visibility` |
| 本地 MCP 和市场 | 新建和刷新位于页头，服务器列表标注连接协议。切换市场保留本地筛选、选择和编辑草稿。新建、编辑和安装复用智能体选择区。仅向支持该分配方式的维护中智能体提供新分配，编辑已有 MCP 时保留 Pi 等来源的历史分配。 | `settings.reference-grouped-style` · `mcp-settings-layout.contract.test.tsx` |
| 工作区按需加载 | 文件、变更、提交面板首次选中时再加载，切换面板保留已打开的内容。日期表单出现时加载本地化日历，慢速加载期间可继续手动输入。 | `workspace.on-demand-views` |
| [对外 MCP](external-mcp.md) | 2026-12-25 本机 MCP 只绑定独立回环端口。Web 服务的 `/mcp` 始终校验公网授权和已保存的 HTTPS 地址。写操作按请求 UUID 去重 24 小时。使用独立令牌和项目、智能体授权，支持发起、追问、查结果与停止。设置默认展开，按本机地址、公网地址、项目、智能体和令牌分组。项目和智能体分别显示已选数量，智能体带图标。项目选择器按工作区显示已打开的顶层项目及备注，支持搜索和批量勾选，其他已授权路径单独折叠。MCP 创建的在线会话支持权限查询、切换与审批。 | `runtime.external-mcp` · `external-mcp.contract.rs` |

2026-12-16 CC Switch 切回官方 Codex 时，MaxCode 支持读取保留 `custom` 提供商标识的 ChatGPT 订阅额度。仅接受使用 Codex 默认路由和 ChatGPT 登录的配置，代理和 API 密钥模式继续隐藏额度。热点 `sidebar.codex-subscription-quota`，契约 `codex-quota.contract.rs`。

2026-12-15 聊天、任务和自动化输入框把 `@` 当作普通文字，不再弹出引用面板或查询智能体、文件、会话和提交。独立文件搜索仍按忽略规则遍历，保留排名前 100 项。热点 `chat.workspace-file-search`，契约 `workspace-file-search.contract.test.tsx` 和 `workspace-file-search.contract.rs`。

2026-12-15 对话侧栏按项目分组时，「聊天」和文件夹一样在悬停或键盘聚焦时显示「＋」，无悬停设备常显。点击直接新建不关联文件夹的聊天，不改变分组折叠状态。热点 `sidebar.experimental-conversation-inbox`，契约 `conversation-lab.contract.test.tsx`。

2026-12-14 桌面端粘贴图片时，先给附件托盘一次绘制机会，再读取图片字节。粘贴 PNG 截图时，Electron 把粘贴时取得的原图直接写入本机附件目录，保存成功即可发送。缩略图沿用原文件，生成消息草稿、复制或标注时按需转换 Base64。设置上传总配额、旧版桌面桥接及其他图片格式沿用 HTTP 上传。热点 `chat.composer-attachment-layout`，契约 `composer-picker-return.contract.test.tsx`、`electron-runtime.contract.test.ts`、`composer-file-paste.contract.test.tsx`。

2026-12-26 输入框按智能体和项目共享技能补全列表。回到窗口时，同一项目的多个标签只扫描一次。只采用最新请求的结果，刷新失败保留上次列表。保留最近使用的 32 个组合，仍有输入框使用的项目不淘汰。桌面端沿用下述刷新延时和扫描并发限制。热点 `transport.delivery-resilience`，契约 `composer-skill-refresh.contract.test.ts`、`desktop-request-priority.contract.test.ts`。

2026-12-14 桌面端优先上传附件和连接智能体。技能状态与 Git 分支查询合计最多同时执行 3 个。窗口重新获得焦点后延迟 750 毫秒刷新技能，连续切换只刷新一次。热点 `transport.delivery-resilience`，契约 `desktop-request-priority.contract.test.ts`。

2026-12-14 主页五个分区沿用对话页折叠样式，左侧图标、半粗标题和数量，右侧常显箭头。相邻标题间距 4px，快捷操作独立于折叠按钮。热点 `sidebar.group-disclosure-motion`，契约 `sidebar-functional-navigation.contract.test.tsx`。

2026-12-14 主页「最近」及「已置顶」与对话页共用第二行，显示项目名和英文短时间，省略智能体图标与重复的聊天标签。普通行 48px，置顶行 52px。「文件夹」沿用项目页的加粗标题、层级缩进和收尾标记。主页仍单独展示置顶，保留自己的排序和收尾筛选。热点 `sidebar.stacked-time-right-alignment`、`sidebar.project-folder-history`，契约 `desktop-recent-conversation-layout.contract.test.tsx`、`sidebar-pagination.contract.test.tsx`。

2026-12-14 桌面主页、项目、对话和待办侧栏在「新对话」或「待办看板」下方统一留出 12px，首个分组不再重复留白。后续分组和手机沿用原间距。热点 `sidebar.lightweight-primary-actions`，契约 `web-sidebar-header.contract.test.ts`。

2026-12-14 对话侧栏对齐 macOS 标志、新对话和置顶标题，右侧日历、布局切换、折叠箭头和图钉共用中心线。有置顶会话时，新对话与已置顶之间显示一条左右各缩进 16px 的细分割线，置顶区域上下分割线统一使用侧栏边框色的 60% 不透明度。上方分割线居中，桌面间距为 12px，手机间距为 14px。热点 `sidebar.experimental-conversation-inbox`，契约 `conversation-lab.contract.test.tsx`、`web-sidebar-header.contract.test.ts`。

[下一句建议跨端恢复](codex-app-server.md#下一句建议)：共享后端仅缓存每个会话最新一轮最多 3 条建议，重启恢复不重新计费。新消息、删除会话和配置变更使旧建议失效，30 天过期，全局上限 1,000 个会话。契约 `reply-cache.contract.rs`，热点 `chat.codex-prompt-suggestions`。

2026-12-16 [七种智能体的下一句建议](codex-app-server.md#下一句建议)。Codex 读取原生历史，其余六种只使用当前连接内同一会话和配置版本的已授权问答。桌面、浏览器和手机共用后端配置；本机后端为空时，桌面工作区启动自动复制旧配置及开关，保留原件，不覆盖已有后端配置和编辑中的草稿；浏览器仅手动导入。密钥和请求头值不回传，聊天请求不携带凭据。开关即时保存并清除旧建议，只使用已保存的配置，不提交表单草稿。正常回复后在最新一条回复的操作栏正下方紧接显示 0–3 条有根据、不同方向的候选，与回复一起滚动。无边框浅灰胶囊使用 13px 文字，默认缩放下单行桌面高 28px、触屏高 48px；输入和采纳后胶囊保留至下一条消息发出。点击文字替换草稿并聚焦，点击右侧回车图标仅发送该建议，保留草稿与附件。桌面悬停时整条胶囊灰色背景加深，回车图标不单独高亮；保留移动端原生触摸高亮和键盘焦点提示。回车图标点击区向外扩展至至少 36×32px，触屏常显。空输入框同时以原有灰字预览排名第一的建议，鼠标悬停胶囊时临时预览对应建议，移开后恢复首条。按 Tab 或点击箭头采纳当前预览，兼容旧服务器的单条建议。独立预测只取最近 3 轮用户文字和最终回复，含提示词预算为 4,000 Token，排除项目规范、技能和工具记录。每个后端独立配置，默认关闭，地址、模型、密钥留空，不回退到对话或标题模型。支持自定义请求头和参数，默认 Low，可编辑或恢复多候选默认提示词；只自动升级未改过的旧默认。右下角用量弹窗只展示对话本身的用量和费用，不查询预测用量。热点 `chat.codex-prompt-suggestions`，契约 `prediction-model.contract.test.tsx`、`composer-usage-popover.contract.test.tsx`、`agent-reply-suggestions.contract.rs`、`shared-prediction-settings.contract.rs`、`codex-suggestions.contract.rs`、`codex-app-server.contract.test.ts` 、`composer-touch-suggestion.contract.test.tsx` 和 `reply-suggestion-options.contract.test.tsx`。

2026-12-13 [MaxCode 名称与设置升级](maxcode-storage-upgrade.md)。新进程、登录、链接和配置键统一使用 MaxCode。Electron 打开窗口前自动备份并转换偏好。浏览器和移动端沿用旧登录、草稿、未读状态和历史链接。保留自定义 CSS 原文，应用时兼容旧类名。Codex 会话绑定保持原值。热点 `platform.maxcode-brand-upgrade`，契约 `brand-upgrade.contract.test.ts`、`brand-upgrade.contract.rs`。

2026-12-13 Codex 实时反馈独立设置，默认开启。回复时空输入框显示「Codex 正在响应...」，回复结束后可显示下一句建议。回复中按回车或点闪电按钮直接插话，展开菜单可选择「加入队列」。契约 `composer-focus-draft.contract.test.tsx`，热点 `chat.codex-native-steering`。

2026-12-13 [Codex 改用官方 App Server](codex-app-server.md)。默认安装官方 CLI 0.177.1，复用原提供商和会话文件。热点 `runtime.codex-app-server`，契约 `codex-app-server.contract.rs`。

2026-12-13 [MaxCode 存储升级](maxcode-storage-upgrade.md)。桌面和服务器首次启动自动迁移旧数据库、配置与附件，校验会话绑定后启用新库，保留原件。兼容上次撤回的迁移、旧备份与原有环境变量。长时间迁移显示进度，按实际进展延长启动等待，Windows 文件短暂占用时有限重试。迁移时按启用标记筛选智能体程序，保留一个备用副本，重试前回收已确认归属的智能体缓存临时目录。热点 `desktop.maxcode-storage-upgrade`，契约 `product-namespace.contract.test.ts`、`product-namespace.contract.rs`、`product-credentials.contract.rs`。

2026-12-26 会话被其他标签遮挡时，释放导航按钮和消息操作提示，保留草稿、导航滚动位置和实时消息。重新进入会话仍按原规则显示最新消息。普通 Codex 日志逐行读取，分支、回放和回滚保留原处理规则。历史消息分组和翻页时移交原有内容，保留各智能体的轮次边界、工具结果顺序及分页校验。热点 `chat.hidden-conversation-performance`、`chat.history-memory`，契约 `history-memory.contract.rs`、`history-outline-memory.contract.test.ts`、`hidden-conversation-performance.contract.test.tsx`。

2026-12-12 长会话只渲染可见区及附近的消息，复用未变化的行。加载更早记录时保持阅读位置。正文增量不触发会话详情刷新或外层滚动条测量。输入框旁的速度数字仍实时更新，文字宽度或周围控件变化时才重新测量布局。由热点 `chat.hidden-conversation-performance`、`composer.metric-layout` 和契约 `streaming-scroll-interaction.contract.test.tsx`、`streaming-thread-performance.contract.test.ts`、`scrollbar-visibility.contract.test.tsx`、`composer-metric-layout.contract.test.tsx` 覆盖。

2026-12-08 上游会话和运行稳定性。Claude ACP 升到 0.115.0，恢复会话时显示无效设置或旧版 CLI 的具体原因。Antigravity 1.5.25 的自动标题在重开时保留，成功的 `/compact` 在实时回复和历史中显示压缩卡片。ZCode 0.105.0 支持 Windows 全局及自定义目录安装，Grok 升到 1.0.104。Windows 按进程身份收尾，无交互 Git 命令默认使用空标准输入。契约 `upstream-session-reliability.contract.test.ts`，沿用 Antigravity 和 ZCode 契约。

2026-12-10 MaxCode 默认安装 Codex ACP 2.13.1-preview.13。该版本包含 #861，已支持的账号和模型可以在会话中选择 Ultrafast。契约 `agent-runtimes-20261201.contract.test.ts`。

2026-12-08 Codex ACP 升到 2.13.0，兼容 MCP 工具名和异步提问结果。自动续跑结束时清理待回答请求，已排队的新消息由自己的回合完成。契约 `codex-goal-continuation.contract.test.tsx`。

2026-12-08 网页凭据缺失或过期时重新加载登录页。后台会话继续接收消息，隐藏的消息列表暂停刷新，计时和活动动画暂停，切回后立即显示最新内容。契约 `upstream-login-recovery.contract.test.tsx` 与 `hidden-conversation-performance.contract.test.tsx`。

流式回复紧随独立用户消息且历史未变时，复用历史分组、计划和导航数据，实时更新末条回复与导航摘要。历史变化、压缩及跨轮合并回到完整计算。契约 `streaming-thread-performance.contract.test.ts`。用 `pnpm exec vitest bench --run --config vitest.bench.config.ts` 对比完整与增量计算；`pnpm build` 后运行 `node benchmarks/workspace-payload.mjs` 统计工作区入口脚本。

2026-12-08 点击会话里 Markdown 表格的表头可复制这一列的正文。每条记录占一行，保留空白行。右上角复制菜单提供整表纯文本、Markdown、CSV 和 TSV。普通和全屏视图均支持。表头不显示单列复制图标，鼠标移入时高亮并显示手形光标。契约 `table-plain-text-copy.contract.test.tsx`，热点 `chat.table-plain-text-copy`。

2026-12-08 个人和团队待办中，只有「等你处理」里的待办会显示未读绿点，并计入左侧「待办」的未读数字。打开详情后，服务器按成员记录已读，连接同一服务的电脑和手机自动同步。浏览、筛选和翻页保留未读状态。工作台在前台时，每隔 15 秒刷新未选中的远程团队的未读数。尚无阅读记录的历史待办进入「等你处理」时显示为未读。契约 `todo-unread.contract.rs`、`todo-unread.contract.test.tsx`，热点 `todos.unread`。

2026-12-04 动效统一使用项目默认值。桌面与移动端都忽略系统的「减少动态效果」偏好，继续分别使用各自的流式文字效果。2026-12-13 会话标题栏的操作按钮过渡和侧栏运行指示器也遵循同一规则。契约 `interface-motion.contract.test.tsx`，热点 `appearance.interface-motion`。

2026-12-04 手机显示当前对话，桌面按分屏各记一个对话。切换时释放旧的空闲页面，正在回复或排队的会话可继续执行。手机新启动从普通入口进入新建对话页，刷新和切回前台保留当前对话，指定会话链接优先。桌面恢复上次选择与分屏。升级时移除旧后台标签表。契约 `conversation-local-selection.contract.test.ts`，热点 `conversation.window-local-selection`。

独立设置页的「返回应用」回到工作台，内嵌设置则返回原会话。桌面设置沿用工作台的 MaxCode 标识、侧栏底色和线性图标，底部集中展示版本和更新操作。14 个设置页共用标题和操作区，侧栏分类按用途分组。表单按可用宽度排列，宽屏左侧为分组名，右侧为控件和保存操作，窄屏改为上下排列。日志查看器与分栏编辑器保留整行空间。


2026-11-24 功能栏新增独立的「实验对话」，与其他视图共用原侧栏顶栏。实验区与对话视图分别记忆时间筛选。实验区可选择不限时间，选择范围时按会话最后更新时间筛选列表。置顶会话不受该时间范围限制。默认按更新时间展示，工具栏可切换为按项目分组，选择保存在本机。按时间排列时先显示标题，下方显示项目名与英文短时间（如 9m、2h）。无项目时省略重复的「聊天」。按项目仅分组普通会话，工作树归入根项目，无项目会话归入「聊天」。各组按最近一次更新排列，组内为单行标题和短时间。项目组可以独立折叠。分组标题和紧凑行保留 12px 灰色线框文件夹或气泡图标。按时间排列和按项目分组时，会话行均不显示智能体图标，也不为它留空，悬停或键盘聚焦时同样如此。当前会话用中性灰底标出，鼠标移开后仍可辨认。会话标题统一使用普通字重，未读和运行中也不加粗；分组标题使用加粗字重。「运行中」栏头的图标、文字和数量沿用会话行的蓝色（#1677FF），平时与悬停时均无底色，「已收尾」用中性灰归档图标。运行中展开时，首行紧接栏头。数量紧跟组名，折叠后仍显示状态图标。执行完成后，会话按更新时间回到普通列表或所属项目，置顶会话留在置顶区。未读结果用右侧绿点（#52C41A）替代时间，查看后原位恢复时间。其他视图的蓝色未读点不变。置顶会话集中在顶部，末尾用浅分隔线和少量留白区分。普通会话按最后更新时间排列，列表取消拖拽排序和拖放操作；会话列表和底部分组沿用原对话区贴边的滚动条和滚轮缓动。新会话顶栏的放大镜直接打开全局搜索，列表上方不再显示搜索框。点击「新对话」可选择聊天模式或工作区已打开的顶层项目，菜单不显示数字快捷键。建立连接时会话留在原列表，状态位置继续显示时间或原有提醒，开始执行后才进入「运行中」。运行中默认展开全部匹配会话，手动折叠时只保留组名和数量。早期手动「已完成」状态合入「已收尾」。升级时旧的已完成主会话迁入已收尾，保留已有的收尾和取消收尾记录。「已收尾」默认折叠，并记住手动展开或折叠的选择。手机端在零条匹配会话时也显示「已收尾」和数量。已暂缓支持折叠；暂缓支持预设和自定义时间，统一按北京时间计算和显示；今晚为 18:00，明天及下周一为 09:00。运行中的会话移入时保留状态和计时，行内不显示暂缓和收尾。其他会话悬停或打开暂缓菜单时显示行内操作。双行会话在第二行显示操作，保留标题、置顶、草稿和状态。单行会话用图标按钮替换短时间。Tab 跳过行内快捷操作。收尾与取消收尾保存在共享服务，电脑和手机同步。旧客户端升级后自动导入原有收尾记录，暂缓仍记录在本客户端。暂缓到期后显示可单独清除的「已唤醒」，手动唤醒直接取消暂缓。审批、新问题、子会话请求及新失败可提前唤醒；真实运行状态优先于唤醒和完成。运行中使用蓝色（#1677FF）10px 旋转亮弧。计时使用同色等宽数字，每秒更新，满一小时显示 H:MM:SS。自动任务沿用本次执行的开始时间。运行中分区内重复的运行状态文字仅供读屏，目标和等待状态保留名称。非当前会话可显示草稿笔标。右键操作及暂缓选项均显示图标。右键菜单支持收尾与取消收尾、关联已有待办、查看会话详情和确认删除。契约 `conversation-lab.contract.test.tsx`，热点 `sidebar.experimental-conversation-inbox`。

2026-11-19 首条消息发送失败：消息回到输入框，和等待期间的编辑一起保留，提示手动重试；已有会话记录用于重试。连接消失时明确报错。契约：`composer-connection-draft.contract.test.tsx`；热点：`chat.first-prompt-recovery`。

2026-11-19 「最近」分组图标未选中时与栏目文字使用同一浅灰色，悬停和选中时加深。沿用侧栏功能导航契约和热点。

桌面和手机点击「新建自动化」直接打开空白编辑页，模板保留在没有自动化时的引导页。契约：`automation-mobile.contract.test.tsx`。

2026-11-19 自动化列表顶部改用其他侧栏共用的 MaxCode 标识，移除可见的“自动化”标题；macOS 桌面标识与其他侧栏对齐，放在窗口工具栏下方。紧凑布局放在工具栏内，保留筛选和搜索。契约：`automation-mobile.contract.test.tsx`；热点：`sidebar.functional-navigation-preview`。

2026-11-18 手机和桌面的消息操作栏暂时隐藏“在新对话中打开”和“添加到待办”。已恢复已完成回复的“从此处分叉”，独立于上述两个入口。仅在支持分叉的 Codex（原生 App Server）、Claude Code 和 DeepSeek 主连接上显示；生成或分叉期间禁用，无法定位回复时不退回末尾分叉。原会话保留在列表中，当前标签切到新分支。操作栏仍提供复制、跳回提问和完成时间。契约 `chat-message-actions.contract.test.tsx`、`reply-actions-no-metadata.contract.test.tsx`，热点 `chat.optional-message-actions-hidden`。

2026-11-18 功能栏五图标统一：主页、会话、项目、待办、自动化共享 20px 图标框、24 单位网格与 1.75 单位圆头描边，选中态统一实心填充与圆角。沿用房屋、双对话气泡、文件夹、方框加勾与三条清单线、时钟造型，内部镂空间隔统一为 1.75 单位。契约：`sidebar-reference-icons.contract.test.tsx`、`sidebar-functional-navigation.contract.test.tsx`；热点：`sidebar.functional-navigation-preview`、`appearance.sidebar-reference-icons`。

2026-11-18 功能栏图标选中态：主页、会话、项目、待办、自动化均在选中时显示实心图标与浅灰底，未选中时显示灰色描边。会话沿用原有双对话气泡造型。契约：`sidebar-functional-navigation.contract.test.tsx`、`sidebar-reference-icons.contract.test.tsx`；热点：`sidebar.functional-navigation-preview`。

2026-11-09 手机功能区：移动端侧边抽屉增加窄图标栏和对应列表，共享会话日期筛选、项目、待办分组状态；切换列表保留抽屉，进入自动化与统计时关闭抽屉，选择会话后回到全屏内容。隐藏重复的新对话旁快捷入口、顶部设置与页脚工具。契约：导航工具及功能导航契约；沿用对应热点。

设置侧栏底部的简体中文更新提示使用「v{version} 已就绪」和「重启中…」，为窄侧栏留出空间。契约：`navigation-utilities.contract.test.tsx`。

2026-11-09 隐藏常驻版本图标：当前版本放在设置悬停提示与关于弹层，仅检测到更新或更新进行中时在设置上方显示临时更新入口，准备就绪后点击直接重启。沿用导航工具契约及热点。

2026-11-09 错误入口移至设置下方：仅有错误时显示，按钮尺寸、18px 线条图标和中性悬停样式与功能栏一致，红色数量移到右上角，保留原错误详情及清除操作，手机页脚保持原样。契约：`rail-alerts.contract.test.tsx` 和导航工具契约；沿用导航工具热点。

2026-11-09 版本图标直接更新：平时点击检查版本；有更新时显示更新箭头，下载就绪后点击直接调用重启更新，不再打开版本浮层，进行中禁用并显示加载图标。设置中的关于详情保留。沿用导航工具契约及热点。

2026-11-09 独立版本入口：设置上方增加版本图标，悬停显示当前版本，点击打开版本与更新操作；更新蓝点移到版本图标，点击入口不会自动安装。设置中的关于入口保留。沿用导航工具契约及热点。

2026-11-09 功能栏底部顺序：额度与统计对调，额度在统计上方，设置仍在底部。沿用导航工具契约及热点。

2026-11-09 额度环形图标：功能栏以细圆环显示剩余额度比例，中间只显示百分比数值，移除图标外的周期文字；Pro 取周额度，Plus 取 5 小时额度，悬停和点击继续显示完整详情。沿用额度契约及导航工具热点。

2026-11-09 功能栏选中态：参考图改为浅灰圆角方形底色，移除左侧短线和功能文字；保留图标、悬停名称和无障碍名称，额度数字继续常驻。沿用功能导航与导航工具契约及热点。

2026-11-09 功能栏额度：悬停使用与其他入口相同的中性底色；图标下方常驻显示 Pro 周额度或 Plus 5 小时剩余额度，缺少对应数据时显示破折号，点击保留完整详情。契约：`codex-quota.contract.test.tsx`；沿用额度与导航工具热点。

2026-11-09 会话置顶与日期入口：置顶独立显示在历史之前，不受日期和已完成筛选影响，日期历史中排除重复置顶；日期放在 MaxCode 标志右侧，以低对比文字显示“今日”或简短日期区间，点击直接修改；浮层始终显示开始与结束日期，同一天即单日，清除操作放入浮层。沿用功能导航契约及热点。

2026-11-09 统计页面与自动化一致隐藏桌面对话侧栏和会话顶部按钮，仅保留功能栏与统计内容；切回其他功能恢复已保存的侧栏状态。沿用功能导航、全局工具契约和热点。

2026-11-09 功能栏选中态：移除常驻大块浅蓝底，改为中性图标文字加深与左侧2px短标记；悬停保留淡灰反馈，键盘焦点保留焦点环，统计入口一致。沿用功能导航及全局工具契约。

2026-11-09 待办工作区内会话：打开关联会话保持待办导航及分组，右侧进入会话；“待办看板”及会话顶部返回按钮可回到管理页。看板隐藏期间保持挂载并禁止交互/浮层显示，保留搜索、筛选及编辑草稿。主页、项目及会话入口明确退出待办会话模式。契约：侧栏功能导航与 `task-entry-points.contract.test.tsx`。

2026-11-09 侧栏顶部省略号及其整份显示选项菜单仅主页显示，其他功能区不显示；桌面顶部设置齿轮移除，统一使用功能栏底部设置。手机保留设置及导航入口。契约沿用 `sidebar-tools.contract.test.tsx`、侧栏功能导航契约及热点。

2026-11-09 桌面主页移除重复的自动化与待办快捷按钮，仅保留新对话；统一通过功能栏进入。手机无功能栏，保留原快捷入口。主页待办分组及历史内容保持。沿用侧栏功能导航契约与热点。

2026-11-09 各功能侧栏标题统一为现有 MaxCode logo，替代功能名称和日期标题，保留会话日期筛选及清除操作。沿用侧栏功能导航契约与热点。

2026-11-09 待办与自动化导航：待办排在自动化前；自动化隐藏桌面列表侧栏且不改已保存的展开偏好，隐藏会话顶部操作；待办侧栏仅展示原待办分组和关联会话，移除会话/项目混合内容。沿用侧栏功能导航契约与热点。

2026-11-09 会话标题直接显示当前日期筛选（今日、昨日、最近3/7天、本周、本月或简短自选区间），取消重复日期胶囊。新对话入口样式见下方功能表。沿用侧栏功能导航契约及热点。

2026-12-12 普通和全屏 Markdown 表格纵向滚动时表头吸顶，横向滚动时表头跟随对应列。末列预留 16px，避免滚动条盖住右对齐的数字。契约 `codex-markdown-presentation.contract.test.tsx`，热点 `chat.codex-markdown-presentation`。

2026-12-12 表格操作区改成右上角的圆角浮条。上一段末尾为浮条留出空间，文字较长时自动换行，避免挡住正文和表头。复制、下载、全屏依次独立显示。下载菜单提供 CSV 和 Markdown。契约 `codex-markdown-presentation.contract.test.tsx`、`table-plain-text-copy.contract.test.tsx`。

2026-11-09 会话分页：独立会话入口首批、更多和收起统一按50条；主页最近与项目分页保持原值。沿用侧栏功能导航契约及热点。

2026-11-09 桌面全局工具收纳：移除列表底栏，统计、额度详情、告警和设置更新提示放入功能栏底部；版本及更新操作进入设置“关于 MaxCode”。手机保留原底栏。契约：`navigation-utilities.contract.test.tsx`；热点：`sidebar.rail-utilities`。

2026-11-09 会话入口合并：移除独立最近入口，会话统一按最后更新时间筛选；本地记忆单日、区间或相对日期快捷选择。快捷项为今日、昨日、最近3天、最近7天、最近15天、本周（周一开始）、本月，相对日期随当天滚动。最近 3、7、15 天均包含今天，选中后外层按钮分别显示「3天」「7天」「15天」。沿用侧栏功能导航契约和热点。

2026-11-09 最近日期筛选收纳：控件放入标题右侧筛选浮层；默认今天不显示日期，选择其他日期或区间后显示可清除条件，清除恢复今天。沿用侧栏功能导航契约与热点。

2026-11-09 最近入口：原“今日”改为“最近”，默认当天；可选择单日或起止日期区间，包含起止两天，按最后更新时间倒序。沿用 `sidebar-functional-navigation.contract.test.tsx` 与热点 `sidebar.functional-navigation-preview`。

2026-11-09 桌面功能区预览：固定六入口（主页、今日、会话、项目、自动化、待办）；主页保留原全功能侧栏，今日按本地日期与会话最后更新时间筛选、倒序展示，支持选日期与回到今日；会话和项目采用独立栏目，自动化与待办复用已有页面。手机保留现有抽屉。契约：`sidebar-functional-navigation.contract.test.tsx`；热点：`sidebar.functional-navigation-preview`。

2026-11-06 会话提供商恢复：Codex 历史会话引用的提供商配置被移除时保留原会话 ID，恢复与加载均不自动新建空会话；十种语言提示恢复原提供商配置后重载。契约：`session-provider-recovery.contract.rs`；热点：`chat.session-provider-recovery`。

2026-11-05 macOS 公证票据网络恢复：Apple 接受公证后，stapler 68 且明确临时网络错误时仅重试附加票据，30/60/120/240 秒退避；不重新提交公证，不跳过签名、公证和 Gatekeeper 验证。契约：`macos-notarization-retry.contract.test.ts`；热点：`desktop.electron-release-pipeline`。

2026-11-04 智能体运行时选择性集成：Pi 文件名 UUID 回退保持 ACP 身份；Claude ACP 0.100.0 启动拒绝分类和 MCP 命令去重；Codex ACP 2.5.0 原生补充指令、文件引用回读和预测提示，保留旧 2.2.2 私有兼容及手机采纳按钮，审批期间排队、无人值守关闭预测；Antigravity 1.4.5 单独放宽读取到 16 MiB；Grok 1.0.70 上下文窗口继承；ZCode 0.82.0 继续 ACP 历史与上游运行时发现。独立契约入口：`agent-upstream-20261104.contract.test.ts`；热点：`agents.reviewed-runtime-20261104`。

2026-11-27 桌面和手机输入框的建议采纳按钮：建议末尾统一显示一个弯箭头，按建议文字的行高居中。点击图标或在空输入框按 Tab 即可填入。建议文字用 65% 不透明度的主题灰色，按钮用主题灰色。点击灰字只聚焦，采纳只填入并聚焦，不发送、不覆盖已输入草稿。契约：`composer-touch-suggestion.contract.test.tsx`；热点：`chat.touch-prompt-suggestion`。

2026-11-02 待办看板列宽不小于 320px，大屏继续均分可用空间；小屏在看板内部横向滚动，不撑宽工作区。加载占位沿用相同列宽。契约：`todo-board-responsive.contract.test.tsx`；热点：`todos.readable-board-columns`。

2026-10-29 Codex 模型恢复：已有会话的模型和思考强度通过进程级 `CODEX_CONFIG` 在恢复前传入，避免先按全局默认模型恢复再切换。不修改全局配置，保留原有警告弹窗。契约和热点沿用 `chat.conversation-model-memory`。

2026-10-28 侧栏滚动动效：纵向滚轮输入（包括系统合并的小数位移、连续触控板输入）统一按帧推进，保留速度和小数位置，采用临界阻尼平滑收尾；不再用设备猜测在一次手势中切回原生跳动，横向手势和缩放保持原生；手动拖动、键盘、主动定位、虚拟列表校正和卸载会取消缓动。手动展开分组后，仅当新增首行被底边遮挡时平滑露出，同时保留标题上下文；定位当前会话使用平滑滚动，收起前的虚拟列表即时定位保持。契约：`sidebar-scroll-motion.contract.test.tsx`；热点：`sidebar.scroll-motion`。

2026-10-27 回复自然结束：移除流式回复完成后临时出现的尾部对号，只对已有状态标题做轻微淡入，不重放正文动画；保留实时观察与虚拟列表去重约束。契约：`interaction-feedback.contract.test.tsx`；热点：`appearance.interaction-feedback`。

2026-10-27 输入框统一滚动：图片、文件附件与文字共用一个浮层滚动区域，图片采用正常流布局并自动换行，避免独立横向图片栏与文件卡片重叠；聊天和待办输入框共用布局，底部操作区保持固定；内容溢出时显示中性 4px 浮动滑块，轨道上下留 12px 内边距、距侧边 6px，并在圆角内裁切，避免组件重置顶端位置造成外冒；隐藏原生回退滚动条。滚动条按高度动画开始前的最终布局判断溢出，前几行换行扩高时不因临时溢出闪现；其他共用滚动区域保留原有默认行为，编辑器和文档状态保持。契约：`composer-unified-scroll.contract.test.tsx`；热点：`chat.composer-unified-scroll`。

2026-10-27 附件与文字分区：输入框文件原子节点映射到文字上方的独立换行托盘，提供本地化移除按钮和选中反馈；仅隐藏原来的文件节点视图及插入空白，保留编辑器文档、提示词顺序、复制和历史记录。移除按最新文档位置执行，可撤销，退出卡片立即禁用交互。本地文件上传时托盘先显示文件名和「上传中」，成功后换成普通文件卡片，失败时移除上传状态卡片并提示错误。桌面端通过文件选择器添加图片时，用临时对象 URL 预览原图，同时上传原文件和准备草稿，两者完成后才能发送，不压缩图片。网页端选择图片后，托盘先显示文件名与移除按钮，若系统选择器交回文件时页面仍隐藏，则从聊天页可见时开始等候首次绘制，再分批读取图片并在原位显示预览。文件状态和图片预览均在上传前获得绘制机会。契约：`composer-picker-return.contract.test.tsx`、`composer-attachment-layout.contract.test.tsx`、`upstream-second-batch.contract.test.tsx`；热点：`chat.composer-attachment-layout`。

2026-10-27 输入框文件附件卡片：文件引用改为中性圆角卡片，按文件类型显示图标，文件名截断、扩展名作次级标签，悬停显示完整路径，多文件之间留出间距；正文文件链接及其他引用类型保持原样，沿用引用原子节点，发送内容、复制和编辑语义不变。契约：`composer-file-card.contract.test.tsx`；热点：`chat.composer-file-cards`。

2026-10-27 面板与附件动效：辅助面板和终端内容随已有尺寸过渡淡入滑入、淡出收回，辅助面板关闭期间保留内容，隐藏面板即时不可交互；图片附件卡片进出场并平滑补位，退出卡片即时禁用交互，上传遮罩淡出时不替换图片节点，末张附件删除时整行平滑收起。对话和任务输入框共用附件托盘。在触屏上首次展开时直接占好高度，随后输入多行文字仍保留高度过渡。契约：`panel-attachment-motion.contract.test.tsx`、`refined-interface-motion.contract.test.tsx`；热点：`appearance.panel-attachment-motion`。

2026-10-27 侧栏分组展开收起：文件夹、文件夹分组、待办分组及顶层栏目在显式切换时，以 260ms 显现新行并平滑移动后续行；收起的可见内容以不可交互、辅助功能隐藏的临时快照淡出 180ms。保留虚拟行尺寸、收起前滚动定位、焦点及即时点击语义；初始加载和状态刷新不播放，滚动、连续切换及卸载清理动画。契约：`sidebar-disclosure-motion.contract.test.tsx`；热点：`sidebar.group-disclosure-motion`。

2026-10-27 发送就绪反馈：由实际发送禁用条件统一驱动，输入可发送内容时箭头以 3px 上提起始、2px 上冲回落（380ms），外沿蓝色光晕扩散淡出一次（480ms），按钮背景和前景以 280ms 过渡；继续打字不重播，恢复草稿和生成结束不弹起，清空取消动效；后台页面跳过空间移动。契约：`send-ready-motion.contract.test.tsx`；热点：`chat.send-ready-motion`。

2026-12-13 生成按钮动效。停止按钮内沿的半透明白色短弧每 2 秒转一圈，隐藏会话时暂停。蓝色圆形和白色方块保持大小不变，停止与插话按钮等大、垂直居中。Codex 插话键用浅蓝底和实心蓝色闪电，深色模式下提亮闪电。保留发送按钮的悬停和按压反馈，以及图标之间的 160ms 淡入淡出。契约 `generation-button-motion.contract.test.tsx`，热点 `chat.generation-button-motion`。

2026-10-27 会话切换正文淡入：仅消息阅读内容从 0.15 透明度过渡到正常，280ms，并在首帧绘制前启动以避免先亮后暗；输入框和工具栏保持稳定，滚动仍即时定位。等待内容就绪后播放，缓存会话重新激活也生效，流式增量不重播。契约：`conversation-content-fade.contract.test.tsx`；热点：`chat.conversation-content-fade`。

会话底部定位：打开会话后，正文高度或阅读区高度变化时，如果静态会话正跟随底部，就在当帧绘制前保持最新消息可见。用户上滚阅读时保留当前位置。契约：`conversation-entry-mount.contract.test.tsx`。热点：`conversation.instant-history-position`。

2026-10-27 输入框底部选择器：权限、模式、模型等配置菜单使用非模态点击，一次点击直接从旧菜单切换到下一个，兼容可搜索模型浮层；打开时抑制悬停提示。修正 Radix 下拉菜单和浮层的状态动画选择器，底部配置浮层进入 180ms、退出 120ms，退出期间不拦截点击。保留 Esc 焦点恢复和嵌套弹窗。契约：`composer-selector-switching.contract.test.tsx`；热点：`chat.composer-selector-handoff`。

2026-10-27 交互动效细化：侧栏选中背景以 320ms 平滑移动并提高明暗对比，提升选中虚拟行层级以防相邻行遮挡移动路径，文件/会话标签下划线平滑移动，输入框高度过渡保留编辑器与焦点，待办位置补位不动画首屏且滚动后丢弃旧坐标；工具状态、思考折叠、骨架交接与复制反馈统一短淡入，新消息进入缩短到 4px/200ms。契约：`refined-interface-motion.contract.test.tsx`；热点：`appearance.refined-interface-motion`。

2026-10-27 新增流式正文，2026-12-04 调整手机表现，2026-12-12 合并同帧动画。新增文字按积压量分批显示，连续增量共用已排定的下一帧。电脑上同一批新字一起淡入 350ms，每个连续文本节点只保留最近 12 批，先前的文字不重复淡入。手机浏览器和移动 App 直接显示每批文字，横竖屏一致。历史消息、内容替换、结束或停止、后台页面仍立即展示完整内容，并保留 Unicode 字素边界和 Markdown 格式。由契约 `adaptive-streaming-text.contract.test.tsx` 和热点 `chat.adaptive-streaming-text` 覆盖。

2026-12-12 流式渲染复用已确认的完整代码行和普通表格行，保留高亮偏移、单一表格、列对齐和现有淡入。修订前文或遇到复杂格式时按原逻辑解析。契约 `streaming-markdown-work.contract.test.tsx` 对照完整解析结果。正文增长沿用当前跟随动画，虚拟行缩小或输入框改变高度时仍保持原有定位（`chat.adaptive-streaming-text`、`chat.streaming-scroll`）。生成统计按工具调用分段增量计数，其他会话的更新不重复统计未变化的轮数。数字变动保留本地宽度测量，跳过文档滚动条的重复计算（`messages.generation-stats`、`workspace.scroll-only-scrollbars`）。

2026-10-27 选择性吸收 `b36508601`、`0db3d7218`、`6f05d30ed`、`2acd5d1a4`：
修复中文和重命名 Git 文件的统计与 Diff；回答中途压缩保留单条回复、摘要及跨来源一对一去重；
Claude ACP 升到 0.97.0，恢复 advisor 历史结果，保留前台 fork 保护、七智能体目录、
隐藏后台任务条和现有 AIR 能力边界。独立契约：`upstream-fixes-20261027.contract.test.ts`、
`git-real-filenames.contract.rs`、`claude-097-advisor.contract.rs`。

2026-10-26 输入框加号菜单：选择命令或快捷消息后关闭菜单，将焦点恢复到插入后的光标位置，可立即继续输入；支持鼠标、键盘选择及搜索回车，取消菜单仍回到加号按钮。选择附加本地文件时先立即关闭菜单，再打开系统选图器，避免关闭动画和触摸拦截残留在输入框上。契约：`composer-add-menu-focus.contract.test.tsx`；热点：`chat.composer-add-menu-focus`。

2026-10-26 发布检查：Codex 2.2.2 私有适配补丁在匹配前统一 CRLF/LF 换行，兼容 Windows 检出及包文件；保留全部锚点唯一性检查，未知或已转换适配器仍不声明原生插话能力。契约：`codex-native-steering.contract.rs`。

2026-10-26 发布草稿：发布重跑分页查找并复用唯一的同标签草稿，多个草稿或已发布标签明确失败；附件检查和最终发布使用同一个 release ID。保留 Electron 构建、签名和安装包校验，不恢复旧 Tauri 发布链路。契约：`release-draft.contract.test.ts`。

2026-10-26 智能体同步：Claude ACP 0.94.0、Grok 1.0.62、Antigravity 1.4.1、ZCode ACP 0.76.2。同步取消后工具状态、后台中间结果、预测提示、Remote Control 与 fork 子智能体计费修复；保留七智能体目录、托管安装优先级、分组空闲回收及隐藏后台任务条。契约：`agent-updates-20261026.contract.test.ts`、`claude-fork-accounting.contract.rs`。

2026-10-25 依赖安全：CI 在推送、PR 和每周定时扫描前端全部依赖及 Rust 锁文件。`scripts/audit-rust.mjs` 仅在全平台、全 feature 的依赖树均不含 RSA 时，豁免 SQLx 可选 MySQL 锁文件依赖的 `RUSTSEC-2023-0071`（无修复版本）；一旦 RSA 变为可达依赖，CI 必须失败。已知不健全依赖同样阻断 CI，停止维护告警继续显示。

2026-10-25 安全边界：待办附件上传（含 MinIO）限制单文件 100 MiB、元数据大小、请求总量、并发数及读取时间；服务器页面添加 CSP、防嵌入及无引用来源响应头，Office 预览在直接打开时仍强制沙箱。契约：`todo-upload-bounds.contract.rs`、`server-security-headers.contract.rs`。

2026-10-23 手机工作区下载：票据在原有 60 秒有效期内允许 HEAD 探测和重复 GET，兼容浏览器向系统下载器交接；备份仍使用一次性票据。契约：`mobile-download-retries.contract.test.ts`。

2026-10-23 回复操作栏移除模型信息和 Token 统计图标，保留消息操作、完成时间及跳回提问功能。契约：`reply-actions-no-metadata.contract.test.tsx`；热点：`chat.reply-actions-no-metadata`。

2026-10-23 操作反馈：新发送/首次非空回复在进入视口后播放 360ms、12px 入场，完成播放后去重，取消的动画允许重试，等待文案交接淡出，已观察到的回复结束时淡入标题并在末尾短暂显示淡入淡出的 ✓（不显示结束文案）；回到底部按钮淡入淡出，侧栏关闭保留内容至过渡结束，侧栏/终端内容跟随原尺寸动画淡入淡出；复制对勾及已确认的保存成功提示增加轻量反馈。保留执行区层级。契约：`interaction-feedback.contract.test.tsx`；热点：`appearance.interaction-feedback`。

2026-10-23 起精简执行状态栏，先移除文件变更计数，后移除输出速度及计时图标。底栏显示粒子球、状态文字和总耗时。用细竖线隔开文案与耗时，并补偿粒子球画布自带的留白。独立契约见 `live-turn-no-file-stats.contract.test.tsx`，热点见 `chat.live-turn-no-file-stats`。

2026-10-23 等待响应动效：首条回复前采用上游样式的三个灰点，间隔 0.2 秒闪动；保留无障碍等待文案及明确的确认提示，回复到达时淡出同一组三点。隐藏会话暂停；实时状态栏保留文字流光。独立契约：`waiting-response-motion.contract.test.tsx`；热点：`chat.waiting-response-motion`。

2026-10-23 统一界面动效：弹窗、菜单、页签、工作台及设置切换采用轻量过渡，按钮提供按压反馈，普通折叠内容平滑展开；保留草稿、滚动位置及会话挂载，不对流式消息/虚拟列表逐行施加动画。独立契约：`interface-motion.contract.test.tsx`；热点：`appearance.interface-motion`。

2026-10-23 Tab 聚焦输入框：固定定位的工作区可能使 html 高度为零，根元素 overflow 按视口判断，避免将可见输入框误判为已裁切；继续保留编辑区、终端、弹窗和菜单的键盘行为。独立契约：`tab-to-composer.contract.test.tsx`；热点：`chat.tab-to-visible-composer`。

2026-10-20 会话详情文本选择：详情内容显式允许选中复制，覆盖辅助侧栏外层的禁止选择样式，支持标题、模型、分支、用量与时间。独立契约：`session-details-selection.contract.test.ts`。

2026-10-16 手机文本选择：触屏或触控笔长按仅保留浏览器原生菜单和选择手柄，避免与 MaxCode 选区工具栏重叠；混合设备切回鼠标后恢复快捷工具栏。独立契约：`mobile-selection-menu.contract.test.tsx`。

会话标题的三个点、实验区右键和对话列表右键共用同一菜单组件。菜单移除「新建会话」「添加到会话」「恢复上次未发送的草稿」，将「添加到待办」「关联已有待办」收进「待办」子菜单。桌面和手机的会话标题菜单将「搜索当前对话」放在「待办」之后。不可用的操作置灰，删除固定在末尾。列表中的操作以被点击的会话为目标。独立契约：`conversation-menu-parity.contract.test.tsx`。

单条会话删除成功后打开新的对话草稿。已打开的会话在原窗格内替换为草稿。有项目时使用原项目，无项目时进入聊天模式。独立契约：`pane-close-replace.contract.test.ts`。

已完成待办的看板和列表显示本地完成时间，独立字段不随编辑改变；重新打开时清空，再次完成时重记。旧记录未知时间显示“—”。契约：`todo-completion-time.contract.test.tsx`、`todo-completion-time.contract.rs`。

本清单以 `upstream/main` 为上游基线，综合检查 `upstream/main..HEAD` 的非发布提交
以及当前工作区改动。机器可读、决定合并阻塞范围的权威版本是
`config/maxcode-upstream-hotspots.json`；本文用于评审和维护。

最近审计：2026-08-31。已先执行 `git fetch upstream --prune`；上游基线为
`769610c626f1`，下游 `HEAD` 为 `d2ac1390c974`，相差 81 个下游提交、425 个已提交
差异文件，另将当时工作区中的新增功能一并纳入。审计时没有尚未合并的上游提交。

2026-10-13 待办恢复：已拉取上游 `aff1e6c2`，运行 `pnpm upstream:impact`
并逐项评审工作台路由、导航及 Forge 任务入口差异。按上游接回保留的待办看板、
列表、任务设置与 Issue/PR 任务操作，不进行全量上游合并。沿用当前任务执行后端、
七智能体目录、Electron/HTTP 运行方式、侧栏样式和消息新开对话草稿行为。


2026-10-14 独立待办：个人版/团队版仅切换待办范围；旧 AI 待办与 Forge 任务操作重新隐藏，旧数据和执行实现保留。新待办采用独立表和组件，团队由创建者本机托管，通过含公网地址的团队码加入，成员填写名称和头像且对待办同权。领取、分配和手动完成替代 AI 执行状态，消息悬浮操作与会话标题菜单可转待办，会话分享快照由团队宿主托管。

待办新建对话默认沿用上一次主动新建会话的文件夹；查看历史和启动恢复不会覆盖该记录，已删除目录回退到当前有效目录或聊天模式。只有已完成待办按服务端每页 20 条分页，搜索覆盖全部已完成记录，个人和团队均适用；其他状态完整查询，翻页或断线不借用其他页、搜索条件或范围的数据。独立契约：`todo-last-new-folder.contract.test.tsx`、`todo-completed-pagination.contract.test.tsx`。

侧边栏新增可排序、隐藏及折叠的“按待办”栏目，按已指定或领取的待办标题归组本机对话。待办入口每次打开独立未发送草稿，正文和来源分别保存；绑定分屏替换旧草稿时沿用草稿归档恢复能力。草稿保留当时的个人/团队范围，首次保存对话时写入独立本机关联表，普通新建对话仍沿用现有草稿复用行为。已有对话也可从“更多 → 待办”搜索并关联已有待办，支持解除关联，目标会话和范围在打开时固定。关联弹窗以单行标题和文字按钮展示已领取的待办。团队范围仅含当前成员领取的待办，个人范围也按已领取状态筛选，筛选后再分页。旧宿主兼容跨页筛选，已有的其他状态关联仍可查看及解除。对话标题的来源按钮直接打开对应待办详情，可编辑及完成，已完成分页或当前范围不同不影响定位。普通对话和分享链接不会自动推断关联。团队宿主只收到待办查询及操作数据，不收到本机会话 ID 或正文。独立契约：`sidebar-todo-groups.contract.test.tsx`、`todo-conversation-origin.contract.test.tsx`、`todo-conversation-groups.contract.rs`、`todo-conversation-links.contract.test.tsx`、`todo-source-navigation.contract.test.tsx`、`todo-conversation-sources.contract.rs`。

2026-10-16 待办 Markdown 与对象存储：编辑器支持 Markdown 和实时预览，粘贴图片/文件先上传再在光标处插入 URL；团队创建者配置 MinIO 的 S3 API、Bucket、访问密钥、Region 及带 Bucket/CDN 映射的可匿名读取文件地址。密钥仅通过宿主凭据存储保存；成员上传由成员令牌确定团队范围。个人附件保存在上传目录的 `todo-attachments/` 下，数据库只记文件元信息，链接为随机 ID 的读取地址。个人本地文件引用合计限制 100 MiB；团队 MinIO 附件取消应用层大小限制。启动迁移会删除旧数据库内嵌附件，保留待办正文及现有 Markdown URL；不再读取或转换旧附件，并拒绝旧客户端写回该格式。旧文件 URL 不随 MinIO 配置变化重写；未引用的已上传对象不自动删除，可由存储管理员按保留策略维护。独立契约：`todo-attachments.contract.test.tsx`、`todo-attachments.contract.rs`、`todo-minio-settings.contract.test.tsx`、`todo-minio.contract.rs`。

## 2026-10-20 选择性上游集成与 ZCode 替换

评审固定上游 `a86f7a11a`。在 `main` 建立临时分支前保存原工作区快照，
恢复原有待办、分享、DeepSeek 与 Office 改动后执行影响扫描；逐块移植选定提交，
保留 Electron、七智能体范围与其他 MaxCode 交互。详见
[本轮评审](./upstream-review-20261020.md)。

| 范围 | 当前行为 | 保护项 |
| --- | --- | --- |
| 手机返回 | 等本批全部提示与回复落盘再补齐结束回复，保留排队后续、去重、耗时与计费 | `runtime.unseen-reply-accounting-20261020` |
| 长会话统计 | 按提示边界对应耗时与用量；Claude 后台回合不计入此前空闲，恢复重复历史只读取一次。回复统计缺失且最近一段历史对不上时，完整读取一次并用原有逻辑回填 | `runtime.unseen-reply-accounting-20261020` |
| 委托临时目录 | socket 避开所有 scratch 清理范围，处理别名和继承路径，清理保留当前采用的临时目录及原有权限防护 | `runtime.upstream-socket-ask-20260919` |
| 安装状态与 Pi | npm 命令消失即清除幽灵安装状态；临时版本探测失败仍保留可启动安装；Pi 项目 MCP 配置纳入代码执行信任检查 | `runtime.install-detection-pi-trust-20261020` |
| 前端依赖与渲染 | 更新编辑器、Markdown、公式、图表依赖及 Vitest/Vite，保留统一代码卡片与紧凑动作按钮，覆盖真实 Streamdown 输出 | `chat.unified-code-card` |
| ZCode | 完整改用上游社区适配器 0.72.0、官方运行时/Node 发现、模式确认、独立 ACP 历史与 MCP 存储；移除旧原生数据库、别名、默认关闭和模型重映射；2026-10-21 起侧栏标题重新与 Codex/Grok/Pi/DeepSeek/Claude Code 一致走结构化自动生成（`supports_dedicated_auto_title`） | `agents.zcode-upstream-20261020`、`agents.acp-compatibility-and-titles` |

`agents.zcode-community-acp-adapter` 已按用户要求退役。旧版描述仅作历史记录，
不得恢复对应定制。历史文件保留在用户磁盘，本轮只移除旧解析代码，不清除外部数据。

## 2026-10-15 上游 v0.35.2 选择性集成

评审上游 `e2a7d3d77`，从 `main` 建立临时集成分支，并在修改前运行
`pnpm upstream:impact`。相对上次记录的 `aff1e6c27`，新增 81 条提交记录
（66 条非合并提交）、225 个变化文件，其中 125 个与下游定制重叠。保留工作区
原有待办、表单焦点、分享和搜索改动，按提交块评审和适配，不做全量合并。

| 范围 | 吸收结果与下游边界 | 保护项 |
| --- | --- | --- |
| ACP 与连接 | 反馈防空轮询、结构化继续指引、大图伴随回合去重、握手取消和终端清理；草稿启动中允许切换智能体，最后选择生效，错误与配置归属所选智能体；保留发送队列、会话模型记忆、暖连接和 ZCode 门控 | `runtime.selected-upstream-20261015`、`chat.startup-agent-switch-20261015` |
| 历史目录 | 按保存的环境变量读取六种维护智能体的数据目录；ZCode 同时保留自定义目录、原生数据库与别名兼容 | `runtime.selected-upstream-20261015` |
| 协议与版本 | Claude ACP 0.90.0、Codex ACP 2.2.2、Grok 1.0.52、Antigravity 1.4.0；补审中间适配，失败回合以系统行进入实时、历史及导出，原生问答支持完整多选标签 | `runtime.selected-upstream-20261015`、`chat.reviewed-acp-rendering-20261015` |
| PDF 与下载 | 现有文件栏和抽屉内只读查看 PDF，资源随静态导出打包，保持安全链接路由；预览头可下载工作区外产物，其他二进制产物仍可系统打开 | `files.pdf-office-download-20261015` |
| Office | 切换标签保留预览、阅读位置和租约；冷启动有界等待，退出同步终止已经启动和尚在启动的进程；沿用 Electron HTTP 与 opaque sandbox | `files.pdf-office-download-20261015` |
| 会话导航 | 现有左侧横条覆盖全历史，校验 outline 与分页指纹后加载跳转；保留问答摘要、溢出显隐和手机隐藏，不恢复旧导航卡片；向上跳转解除自动跟随底部。已渲染的消息平滑滚动，远处消息直接定位，快速连点可跨页跳转。未加载的历史仅请求问题文本及定位信息。旧客户端仍可获取工具信息，新客户端兼容旧服务端。分页校验只复用同一次响应的中间结果 | `chat.full-history-rail-20261015` |
| PWA 与手机 | 唯一 SW 注册入口按 frontend build ID 隔离缓存，缓存启动页，失败安装不破坏活动缓存，Electron 排除；返回手势按层关闭现有查看器 | `web.offline-mobile-provider-groups-20261015` |
| 委托默认模型 | 按提供商分组并在默认值提示中标出渠道，目录仅显示七种维护智能体 | `web.offline-mobile-provider-groups-20261015` |

本次不吸收 Forge 自动扫描/入队、维护范围外智能体专属更新、旧 Tauri
浏览器和原生远程工作区实现，也不引入新的待办执行入口。Pi、DeepSeek、ZCode
保持已审版本与现有适配器；发布版本号不随上游 Codeg 版本改变。

## 智能体维护范围

维护 Claude Code、Codex、Grok、Pi、DeepSeek、Google Antigravity 和 ZCode。
2026-09-26 将 ZCode 切换为社区 ACP 适配器，并恢复设置与新会话入口。
2026-10-20 起 ZCode 完整跟随上游集成，旧的默认关闭约定已退役。当前说明见 [ZCode](../agents/zcode.md)。
其他智能体保留历史数据、解析器和适配代码，但不出现在设置或新会话目录中，
不执行后台自动更新，也不吸收其专属上游变更。新增自定义智能体入口隐藏。
下方早期版本目录记录仅作为历史来源，不代表当前维护范围。

ZCode 专属模型注册表重映射已于 2026-10-20 删除，模型与思考选项直接遵循上游 ACP 配置更新。

2026-09-30 版本评审依据：[Claude ACP 0.84.0](https://github.com/agentclientprotocol/claude-agent-acp/releases/tag/v0.84.0)、[Codex ACP 2.0.1](https://github.com/agentclientprotocol/codex-acp/releases/tag/v2.0.1)、[Pi ACP 0.0.34](https://github.com/svkozak/pi-acp/releases/tag/v0.0.34)、[Grok 1.0.44 npm 元数据](https://registry.npmjs.org/@xai-official/grok/1.0.44)、[ZCode ACP 0.53.2](https://github.com/william0wang/zcode-acp/releases/tag/v0.53.2)。已比较发布包并检查五个新版的真实 ACP 初始化响应；初始化检查不涉及付费模型请求。ZCode 分叉响应仍使用 `forkedSessionId`，Plan 修复尚未经过原生运行时端到端验证，因此保留相关门控。Pi 0.0.33 的补丁继续按实际安装版本触发，新版不改写包文件。Claude/Codex 的 AIR 目标、审批、子智能体与压缩标记映射到现有消费者；Claude 稀疏更新保留工具身份而不重复终端输出。

## 活跃功能

| 领域 | 功能 | 来源 | 保护项 |
| --- | --- | --- | --- |
| Markdown 表格操作区 | 鼠标移入表格、键盘聚焦按钮或打开菜单时，右上角依次显示复制、下载和全屏三个独立按钮。触屏常显。浮条在表格滚动区外，显隐时内容保持原位。复制菜单保留四种复制格式，下载菜单保留 CSV 和 Markdown。 | `worktree-2026-12-12` | `chat.codex-markdown-presentation`、`chat.table-plain-text-copy` |
| 控件尺寸 | 桌面单行控件共用 24、28、32、40px 四档高度，图标为 12、14、16、18px。手机和主要通过触屏操作的设备保留较大点击区域。详见[控件尺寸规范](#控件尺寸规范)。 | `worktree-2026-12-12` | `appearance.control-sizes` |
| 菜单与分段控件 | 普通菜单、选择列表和分段控件四周默认留 4px，带边框的聊天选择菜单留 6px。贴边选项的圆角从外圆角扣除留白和边框，最小为零。分组不再重复留白，竖排标签按竖向布局和导航。详见[间距规范](#菜单与分段控件的间距规范)。 | `worktree-2026-12-12` | `appearance.concentric-controls` |
| 预览时底部悬浮对话 | 桌面文件预览分栏中，对话栏不足 360px 时，预览铺满工作区，对话框悬浮在底部，不提供拖动或缩放。宽度恢复后自动回到分栏。 | `worktree-2026-12-22` | `workbench.floating-preview-chat` |
| 桌面工作区精简 | Electron 继续加载本地 Web 工作区。文件只读预览，保留选中引用和 Git 差异。移除内置终端、个人助理及其调度和 Docker 发布。旧库保留历史过滤和任务合并保护。 | `worktree-2026-12-16` | `workbench.desktop-scope` |
| 11 月 23 日稳定性与依赖 | Next.js 16.4.6。每个连接同时只发一次定期探活，冷连接只读。Codex ACP 2.8.0 带 GPT-6.2 模型与 hook 失败原因，提供商不匹配时保留原会话并显示两个提供商。Claude ACP 0.109.0 从历史中恢复已确认的任务计划 | `2b2abab7d`、`1359725db`、`848beb4ef`、`dfd93db02`、`6fb15321b`、`1874fd9e1` | `runtime.selected-upstream-reliability-20261123`、`chat.session-provider-recovery` |
| 文件夹选择 | 新建会话内的目录切换、画布、自动化、任务、待办、技能设置、仓库面板和会话筛选共用圆角下拉菜单。可用的「聊天模式」「聊天」「全部文件夹」或「所有项目」固定在顶部，分隔线下方是无图标的搜索框和可滚动列表。桌面打开时聚焦搜索框。手机或触屏端点搜索框后才弹出键盘。支持按别名、目录名和路径查找，同名项显示路径。当前选择在右侧打勾。新会话仅在创建时使用项目选择菜单，省略快捷键提示和对应操作。 | `worktree-2026-11-24`、`worktree-2026-12-12` | `composer.compact-project-picker` |
| 侧栏文件夹菜单 | 右键和更多按钮共用带左侧操作图标的一级菜单，文字左对齐，保留二级箭头、分隔线和红色移除操作。二级内容溢出时与输入框加号菜单共用主题细滚动条 | `worktree-2026-11-19` | `sidebar.folder-menu-appearance` |
| 输入框加号菜单 | 一级菜单收窄，文字左对齐，二级入口保留右侧箭头。二级列表溢出时使用主题细滚动条，斜杠命令搜索框固定在列表上方 | `worktree-2026-11-19` | `chat.composer-add-menu-appearance` |
| 会话通知 | Codex 自动审批通过时不弹窗、不显示警告横幅。仅当前会话弹出通知，后台会话的拒绝、警告和错误保留在对应会话内。 | `worktree-2026-12-13` | `chat.session-notice-isolation` |
| 对话模型记忆 | 模型与思考等级按对话保存在 SQLite；历史恢复自身配置，旧对话优先原生会话值，新对话沿用最近默认值，配置确认后持久化且不改变最近排序；重开时立即展示按对话缓存的已确认选项，连接完成前只读，最多缓存 32 个对话，仅保存已选值和名称，按对话单独读写以避免同步处理完整模型目录；缓存缺失时从对话摘要中的 SQLite 配置显示模型与思考等级，Codex 的等级名保持首字母大写 | `worktree-2026-10-12` | `chat.conversation-model-memory` |
| 对话权限记忆 | 权限、沙箱和 ACP 会话模式与模型一起按对话保存，覆盖选择项和布尔开关；只保存已确认配置，不改变最近排序；恢复旧会话不带入其他会话的权限，缺少快照时保留原生恢复值，新会话沿用最近默认值；冷启动预览优先使用对话数据库中的权限，保留权限分类与布尔值；Codex 用已保存的权限启动恢复，选择器等适配器确认后再显示新权限 | `worktree-2026-11-25` | `chat.conversation-permission-memory` |
| 设置选项搜索 | 搜索设置项名称、说明与关键词。分类结果只显示一次名称并标记当前页，具体设置项显示所属栏目。支持一键清除并继续输入，零匹配时显示提示。手机在当前页面搜索，选中后清空查询，桌面侧栏保留查询。懒加载后定位高亮，保留草稿、远程参数与移动导航，不修改设置值或恢复隐藏入口 | `worktree-2026-10-11` | `settings.option-search` |
| 全局会话搜索 | 默认搜索所有文件夹，标题旁的紧凑文件夹下拉框可缩小范围。标题只用于筛选，结果按最后更新时间倒序，右侧显示最后更新时间。 | `worktree-2026-10-15`、`worktree-2026-11-19`、`worktree-2026-11-23` | `search.global-default-scope` |
| 会话状态常驻 | 悬停和打开操作菜单时保持运行中、未读及时间提示；置顶收进独立菜单，支持键盘与触屏且不误选会话。手机双行会话的运行图标独占右侧位置，可从行菜单打开操作。 | `worktree-2026-10-11` | `conversations.persistent-sidebar-status` |
| Codex 聊天设置 | 桌面和手机都使用新版选择器。两端均按思考等级数量自动增高，空间不足时整体滚动。左栏默认最多显示七行模型，更多模型可滚动查看。滚动条位于列表末端的留白中，避开选中行和勾选标记。面板上限为 480 像素（默认字号），手机端按屏幕宽度缩放。聊天框底栏的摘要显示当前会话的模型短名（如 6.2 Sol）和推理强度，沿用旧版选择器的灰色和中字重。权限从模型面板里的按钮打开浮层，只显示权限名、旧版 Full access 图标和选中勾，展开时不撑高外层面板，空间不足时仅滚动权限列表。点开摘要后，顶部切换智能体，左侧选择模型，右侧选推理强度。底部以紧凑间距排列无边框的速度和权限控件，桌面端底栏上下留白相等。模型、推理档位和推荐标签沿用原选择器文案；模型和推理档位的选项行无边框，选中时显示浅底和勾标。历史模型直接列出，左列滚动条默认隐藏，滚动时出现。速度保留 Standard 和 Fast 横排选择，Fast 选项带细线闪电图标，选中后底栏摘要仅用同样的闪电表示 Fast。Standard 仅在选择器内显示。Codex 提供 Ultrafast 时，聊天选择器将其放在 Fast 右边，并按适配器支持的值切换速度。Ultrafast 选项和选中后的聊天框摘要共用一个双闪电图标，左下是大闪电，右上是小闪电。单独切换 Fast 或 Ultrafast 时，收到确认后同步更新速度选项和输入框摘要。恢复旧对话时区分速度和思考等级，兼容旧版开关值。新草稿按最近选择显示速度，避免同时选中 Fast 和 Ultrafast。 | `worktree-2026-11-26`、`worktree-2026-12-10`、`worktree-2026-12-11` | `composer.unified-selector-menus` |
| 七种智能体的聊天模型选择器 | Claude Code、Grok、Pi、DeepSeek、Google Antigravity 和 ZCode 在桌面和手机上复用 Codex 的聊天选择器。按会话提供的配置显示推理、速度和权限；只有模型时显示单栏列表。聊天面板顶栏由智能体选择器取代搜索和重复的当前模型名称。保留提供商、原始模型名和配置值，长列表支持虚拟滚动和键盘选择。仅 Codex 缩写 GPT 模型名。 | `worktree-2026-12-15` | `composer.maintained-agent-model-picker` |
| 思考等级统一入口 | 聊天、自动任务、普通任务和任务默认设置共用分组规则。有模型选择器时，思考等级只在模型菜单里显示。Pi 不重复保存同一等级的旧模式，旧任务仅保存模式时沿用仍可用的等级。 | `worktree-2026-12-28` | `composer.shared-thinking-picker` |
| 自动化模型和权限 | 所有自动任务的新建和编辑页复用聊天模型选择器，在选择器内按智能体支持情况显示推理强度、速度和权限。仅在没有模型选择器时单独显示权限。自动化不展示 Codex 协作模式，也不写入其聊天默认值，保留旧任务已有配置。智能体单独提供的模式可与模型同时选择。Codex 的 Fast 和 Ultrafast 互斥。仅修改权限时保留原提示词块。打开时显示任务已保存的值，未设置的选项显示智能体当前默认值。自动化和任务编辑器按当前目录识别旧版 Fast 名称和开关值，保存时与界面一致。 | `worktree-2026-11-28` | `composer.unified-selector-menus` |
| Codex 新对话预热 | 同一项目和启动配置最多保留一个备用官方 CLI。备用进程只执行 App Server 的 `initialize`。前台会话和备用握手都成功后才可独占领用，领用后发送 `initialized` 和创建线程请求。备用进程尚未就绪时最多等 100 毫秒。无文件夹聊天跳过预热，空闲清理按现有设置执行。 | `runtime.codex-draft-standby` |
| 连接中提交 | 欢迎页或会话中按发送，正文和附件立即出现在对话里。智能体选择栏只显示在新建会话的欢迎页。点击发送满 2 秒仍在等待时居中显示「正在连接中」和持续旋转的图标，慢连接和失败提示也在会话栏内居中，待发送气泡下方不显示操作按钮，慢连接或失败时可重连。智能体、工作目录和模型就绪后按顺序发送一次。回复期间可在输入框选择排队，预览标签自动固定 | `worktree-2026-10-10`、`worktree-2026-12-04` | `chat.connection-submit-queue` |
| 设置加载 | 七种智能体并发检查版本，卡住的 npm 元数据命令会超时终止。打开对话和设置同时检查同一 CLI 时共用一次结果。探测成功后按程序修改时间复用，失败结果在 5 秒后过期。Electron 安装包冒烟验证设置子窗口加载智能体目录。 | `worktree-2026-10-10`、`worktree-2026-12-04` | `settings.agent-probe-deadline` |
| 文件标签 | 桌面 Word 等文件标签菜单提供“在访达中打开”，定位并选中文件；Windows/Linux 使用对应文件管理器文案，网页及无路径标签隐藏入口，失败显示提示 | `worktree-2026-10-08` | `files.tab-file-manager` |
| 10 月 8 日八项修复 | 线性历史读取、手机聚焦、任务保存所示智能体、Grok 目录广播、Claude 0.86/Codex 2.1.1 兼容、插话保留编辑及搜索管道无匹配；保留 Electron、七智能体、Codex 插话门控和不确定投递保护 | `f0e6a520` 至 `3b29d2f4`，详见本次评审 | `runtime.selected-upstream-20261008` |
| 9 月 30 日上游稳定性 | Claude/Codex AIR 稀疏更新、Read/审批/插件提示，Codex 搜索上下文与历史思考、压缩摘要，Grok 后台跟进；保留完整工具输入、全部 hunk 和权限门控 | `9d9ce6b0`、`2db8a81b`、`b35282c6`、`757bd8e0`、`58f0fd0e`、`9243c7df` | `runtime.upstream-recommended-20260930`、`history.claude-compaction-compatible` |
| Codex 模型目录 | GPT-6.2 Sol、GPT-6.2 Astra 及官方优先级；安装和托管更新刷新自有目录，保留用户目录、默认、自定义和排除模型 | `155916e6`、`worktree-2026-09-30` | `agents.codex-catalog-refresh-20260930` |
| Pi 运行时与思考 | 离线能力、实际 profile 和原生 selector；保留七档偏好、自定义映射、旧 .33 补丁及托管 CLI | `9cbd5b96` 至 `b9d9e6b6` | `agents.pi-runtime-thinking-20260930` |
| Pi Fast | 启动时按 Codex 缓存与内置目录中的模型 ID 分别识别 Fast 和 Ultrafast，同名模型跨供应商共享能力。新会话沿用最近选择，已有会话恢复自身速度。适配器原生速度选项优先，切换到不支持所选速度的模型时恢复 Standard。关闭临时目录隔离时不注入扩展。 | `worktree-2026-12-28` | `agents.pi-runtime-thinking-20260930` |
| HTML/visualize | 内联预览、延迟提及、会话相对资源，隔离 origin/CSP 与每文件信任，会话内预览脚本默认关闭；打开 HTML 文件默认运行脚本，可手动关闭；公开分享只读 | `20687bb4` 至 `0e5ac772` | `chat.upstream-html-preview-20260930`、`files.html-scripts-default` |
| Recent 筛选 | 分类先于十条分页，记忆筛选并准确显示余量，保留独立分页、折叠和新建聊天 | `e36c8ed4` 至 `caca52f6` | `sidebar.recent-filters-20260930` |
| 会话通知 | 关闭窗格后按持久会话命名，保留 MaxCode 隐私、静默重放和 owner 登录动作限制 | `09d74bce`、`d2e86448`、`2db8a81b` | `runtime.session-notifications-20260930` |
| 设置页版本入口 | 底栏一行显示版本状态和更新动作。常态显示当前版本和检查更新，下载时显示新版本和下载状态，下载完成显示待生效版本和重启更新。 | `worktree-2026-11-17` | `settings.about-inline-version` |
| 设置页视觉统一 | 14 页共用可换行页头，桌面侧栏分组，当前分类使用中性底色，开关与主题预览沿用工作台强调色。常规、外观、系统、版本控制等按内容区宽度切换双栏和单栏，快捷键按工作区、标签页、消息输入和外观分组，保留搜索定位。系统、浅色、深色预览可用方向键切换。日志保留整行宽度，智能体、技能、MCP、快捷消息用侧栏底色区分列表和详情。桌面按行显示帮助、触屏保留入口。功能说明支持悬停、聚焦或点按问号查看，权限、警告与错误直接显示。配色卡按实际深浅模式预览工作台。窄面板中资源名称、账号操作和办公工具路径可换行，MCP 上下分栏，技能矩阵可横向查看所有开关。日志正文独占下一行，展开字段可折行。快捷消息区分未创建和搜索无匹配，快捷键录制按钮读出操作名和当前值 | `worktree-2026-09-26`、`worktree-2026-12-26` | `settings.reference-grouped-style` |
| 上游第二批集成 | Antigravity 1.2.1、Grok 1.0.41；共享服务更新目录权限预检且保留 Electron 安装器；聊天/任务图片附件编号框和箭头标注，上传成功原子替换 URI，失败恢复原图 | `f773185a`、`d8c3d54e`、`f0b5bfc5`、`ab8e4fd4` | `runtime.upstream-second-20260926` |
| 上游稳定性集成 | 草稿绑定后跨分栏移动保留运行时，Codex 回退历史、ACP 撤销/断连、Claude 工具参数和附件去重、文件链接、代理本机直连；保留 Electron、标题模型与公开分享策略 | `81163947`、`1a347230`、`6aaac6f9`、`94a17675`、`dd13b595`、`b18fa74d`、`0a802c9e` | `runtime.upstream-priority-20260926` |
| Antigravity 品牌图标 | 共用智能体图标采用 Google 官方彩色 SVG，本地离线加载，保留原始蒙版和色彩滤镜 | `worktree-2026-10-23` | `appearance.antigravity-color-icon` |
| Pi 品牌图标 | 共用智能体图标采用 pi.dev 官方三色 SVG，与 CC Switch 一致，保留原始比例及粉红、蓝、金黄配色，移除旧黑底白色版本 | `worktree-2026-10-23` | `appearance.pi-official-icon` |
| 外观主题 | 设置中可选择默认或 HBuilderX 暖黄；暖纸色画布、蓝灰正文、绿色强调色及编辑器背景同步，选择持久化并在首帧生效，其他高级外观设置继续隐藏 | `worktree-2026-09-24` | `appearance.hbuilderx-warm-theme` |
| Claude 命令审批 | ACP 0.79、PowerShell 归一化、特殊 Shell 命令完整展示，保留显式拒绝优先和独立 CLI 更新 | `afdcfe0b` | `agents.claude-079-command-approval` |
| Pi 上下文容量 | 按 provider/id 读取 models.json，支持默认值、重复声明及覆盖层，保留历史计时和用量 | `07653466`、`7d74c791`、`29e435ef` | `history.pi-declared-model-window` |
| Office 预览清理 | 同步发出终止信号、异步回收，关闭时不依赖任务调度 | `65588b03` | `runtime.office-watch-immediate-reap` |
| 待回答提问卡 | 正常布局中折叠，保留选择；新问题和提交失败自动展开，沿用现有问题卡视觉 | `d3c3ecd6`、`3d81d7cc` | `chat.pending-question-collapse` |
| 模型显示名称 | 按连接所属智能体记录名称，历史回复与会话详情统一；只改显示，不改原始模型 ID 和费用 | `78c9313b` | `chat.agent-model-display-labels` |
| 操作按钮颜色 | 发送、两种运行中停止和正常更新按钮恢复统一使用 `#216AE4`，深浅色一致，白色图标及 90% 不透明度悬停；停止保留方块图标与无障碍标签，保留禁用与错误状态 | `worktree-2026-09-18`、`worktree-2026-09-26`、`worktree-2026-10-11`、`worktree-2026-10-12`、`worktree-2026-10-13` | `appearance.send-button-brand-color` |
| 六种智能体上游适配 | Codex 1.12 / Claude 0.78 协议与推荐值、Grok 1.0.30、DeepSeek 代际恢复、草稿与连接提示、临时目录及缓存迁移；保留现有布局、计时和独立 CLI 自动更新 | `39506eb5`、`bd9b6038`、`d74eec45`、`b84e76c6`、`50fff85f`、`51ded76b`、`86b4bb7a`、`e4c38963`、`594024db`、`worktree-2026-09-17` | `agents.six-agent-upstream-20260917` |
| 智能体维护范围 | 设置、选择器、旧缓存与自动更新保留七种（新增 ZCode），隐藏自定义新增入口 | `worktree-2026-09-17`、`feat/zcode-agent` | `agents.maintained-catalog` |
| ZCode 智能体 | 跟随上游 `zcode-acp-server@0.96.4`，支持 Arch `zcode-bin` 发现。桥接器发出失败通知且回合结束时没有用量，MaxCode 将该回合标为失败并保留通知。模式和模型走原生 ACP 配置，会话历史与 MCP 继续使用现有入口 | `610b2a36d` 至 `d08c488a1`、`worktree-2026-10-20`、`71e8618fc` | `agents.zcode-upstream-20261020` |
| 科学技能状态 | 保留历史智能体状态，同时为维护范围内有技能目录的 Grok、DeepSeek、Antigravity 补齐状态行；ZCode 跟随上游不声明共享技能目录；不引入其他智能体的新入口 | `45b9a7ec`、`b66f35eb`、`worktree-2026-09-23` | `skills.science-maintained-status` |
| 会话代码块 | 标题与正文统一中性底色、无中间分隔线，缩小语言标签和操作图标；适配深色与工作区背景 | `worktree-2026-09-16` | `chat.unified-code-card` |
| 工具卡片 | 带 `query` 参数的 MCP 调用保留真实工具名；仅在标题/类型明确为网页搜索（含 Codex `web search`/`open page`/`find in page`）时归类为 WebSearch，普通 `kind: "search"` 仍为本地 grep | `fc8cad0c`、`a47c68a9`、`worktree-2026-09-14` | `chat.query-bearing-mcp-names` |
| 消息图片 | 回复里的本地 Markdown 图片接近屏幕时加载，大截图先显示缩略图，打开、复制或下载时读取原图，文件链接徽章与自动路径链接保持不变 | `402d8b09`、`049ef608`、`worktree-2026-09-14`、`worktree-2026-12-04` | `chat.local-markdown-images` |
| 图片查看器 | 对话图片打开时适应屏幕，支持双指、滚轮和按钮缩放，放大后可拖动。旋转按钮每次顺时针转 90° 并重新适应屏幕。点击倍率恢复适应屏幕并保留方向。 | `worktree-2026-11-24`、`worktree-2026-11-27` | `chat.image-preview-zoom` |
| 输入框右键 | 右键先选中指针下的词，剪切/复制可用；链接/邮箱/本地路径多一行打开，沿用现有打开器白名单 | `06a2a503`、`0ebad4aa`、`worktree-2026-09-14` | `chat.composer-token-action` |
| 文件徽章 | 网页/远程工作区的文件名右键可下载；本机桌面仍用打开/显示/复制路径 | `f39ff3e2`、`worktree-2026-09-14` | `chat.file-badge-download` |
| DeepSeek 聊天恢复 | 恢复已绑定的聊天时使用保存的聊天目录；目录不可用或原生会话恢复失败时提示错误，不自动新建同名会话 | `worktree-2026-12-17` | `history.deepseek-chat-resume` |
| DeepSeek 模型目录 | 设置页保留 Key/URL 面板，并编辑 Harness 模型列表；适配器 0.15.0（Node ≥ 22.19.0）。v3 历史与首 token 计时保留 | `5a20a569`、`193046cb`、`worktree-2026-09-14` | `settings.deepseek-model-catalog` |
| 图片 Diff | PNG/JPEG/WebP/GIF/BMP/ICO 等二进制图片在工作区、提交、推送和恢复暂存评审中显示有界的前后对比；缺失、过大与读取失败分别呈现，非预览桌面产物仍交给系统应用 | `504fc279`、`worktree-2026-09-15` | `workspace.binary-image-diffs` |
| 命令颜色 | Agent 命令默认不强制 ANSI；用户可在通用设置显式开启完整颜色环境，保存时不覆盖默认 Shell，Agent 自定义环境仍优先 | `1d4d0074` 至 `c9e25be7`、`worktree-2026-09-15` | `settings.command-color-opt-in` |
| Antigravity 账号 | 使用官方 CLI 登录和退出。个人账号可粘贴授权码或完整回调地址。退出前取消正在进行的换码、阻断新连接并停止存活进程 | `7861d6ed`、`de096bb4`、`c5650de28` | `agents.antigravity-sign-out` |
| 12 月 1 日运行时升级 | Codex ACP 2.12.1 保留提供商绑定并识别消费上限。Claude ACP 0.113.0 显示启动时的 Remote Control。Antigravity 使用带下载校验的原生 CLI 1.5.20，读取两个历史目录，续聊时复制旧会话 | `14df5029e`、`db1747018`、`b7be22871`、`0985791fe` | `runtime.selected-agent-upgrades-20261201` |
| Antigravity 错误和历史 | 额度、登录和 MCP 启动等失败在实时会话、重新连接及历史中显示为错误行。历史按每次调用读取回复模型，并使用 Antigravity 的上下文窗口大小 | `fe17c5e16`、`b4b5326e7`、`66a192b23`、`0c3c78b82` | `runtime.antigravity-failures-and-history` |
| Codex 子智能体 | 原生子智能体胶囊显示真实结束状态和最终报告，可打开子会话；`list_agents` 还原为协作胶囊，保留 MaxCode 费用、耗时、上下文过滤与既有会话查看器 | `34b0f7fb`、`worktree-2026-09-15` | `chat.codex-native-subagent-results` |
| 9 月 30 日智能体更新 | Claude ACP 0.84.0、Codex ACP 2.0.1、Pi ACP 0.0.34、Grok 1.0.44、ZCode ACP 0.53.2；恢复 Claude AIR 文件输入、保留 Codex 同文件全部 Diff 片段并同步卡片与行数统计。ZCode 分叉/Plan 限制继续保留，等待原生运行时模式转换验证 | `worktree-2026-09-30` | `agents.release-file-changes-20260930` |
| 2026-11-11 定向集成 | Codex 分叉保留 MCP、异步提问与提供商历史保护；Grok 跨回合后台进度；共享高亮限额与请求取消；Claude 0.106.0 / Codex 2.6.0 / ZCode 0.83.3；保留本地下游行为 | `9a565b2d0`、`0fe09eb34`、`6ee6f1fe5`、`598451b8d`、`dbcbbb61d`、`80fd043f6` | `runtime.selected-upstream-20261111` |
| 智能体版本目录 | 内置安装及强制自动更新目标采用已评审版本；OpenCode 1.18.30 的六个平台资产继续要求独立 SHA256 | `8c461154`、`1055edc4`、`e588125b`、`25882257`、`worktree-2026-09-15` | `agents.reviewed-version-catalog`、`agents.opencode-verified-distribution` |
| 智能体自动更新 | 维护范围内已启用且已安装的智能体强制后台更新，支持 npm（含 ZCode 社区适配器）、二进制、Python，无独立开关；独立目录下载验证，空闲时原子切换，失败保留旧安装。pi-acp 通过 ACP 握手核对版本，Pi 本体通过 `--version` 独立核对。 | `worktree-2026-09-14`、`feat/zcode-agent`、`worktree-2026-09-26` | `settings.agent-auto-updates` |
| 智能体安装 | 手动 npm 安装、升级、重试及自定义包查询使用 npm.aifalao.net；在线版本检测与自动安装使用官方 registry.npmjs.org，适配器与 CLI 独立检测 | `worktree-2026-09-14` | `settings.agent-npm-mirror` |
| 自动化 | MCP 创建支持显式 `target: "chat"`，无需项目；省略时保持项目解析，聊天任务继承调用会话智能体，拒绝项目路径和看板排队冲突 | `worktree-2026-11-11` | `automation.mcp-chat-target` |
| 自动化 | 支持挂载个人/团队待办；运行时读取最新内容并关联执行会话；MCP 支持查询、修改、启停、立即运行、删除和运行记录管理，调用时复查开关 | `worktree-2026-10-29` | `automation.todo-mount-and-mcp` |
| 自动化 | 空白及模板新建默认不勾选「每次运行新建 worktree」，使用所选文件夹；编辑保留已保存的隔离设置，允许手动勾选 | `worktree-2026-09-11` | `automations.worktree-opt-in` |
| 暂缓跨端记忆 | 暂缓截止时间、唤醒及取消状态保存在服务端。列表更新时复用已订阅的状态和后续事件，重连、重新聚焦或存储变化时重新获取。按会话 ID 一次匹配，跳过未变的空记录。旧本机记录仅导入一次，自动唤醒按版本校验。 | `worktree-2026-11-25`、`worktree-2026-12-26` | `conversations.cross-device-snooze` |
| 收尾后收到新消息 | 发送新消息成功、收到新回复或重新导入收尾后的新增消息时，自动取消收尾并同步各端列表与计数，保留置顶。查看历史、重连、改名、重复完成通知或未能投递的消息不会触发。 | `worktree-2026-12-14` | `conversations.cross-device-read` |
| 跨端已读 | 手机与桌面共享服务端持久化的完成待查看及已读状态，实时广播、重连及恢复前台时补同步。并行会话用条件写入判断状态变化，同一轮只生成一次未读标记，重复手动完成保留原收尾时间。按完成批次确认已读，防止旧请求清除新结果 | `worktree-2026-09-10`、`worktree-2026-12-12` | `conversations.cross-device-read` |
| 手机设置 | 工作台内和独立设置页都为手机状态栏和底部手势区留出空间，并以单行展示全部可用分类。分类栏保留原生横滑并隐藏滚动条，点分类直接切换，当前页有选中标记。搜索框常驻，输入后在页内列出结果，选中即清空手机查询并定位对应设置。版本与检查更新入口位于「系统」页底部。返回工作台时恢复草稿和原有抽屉，独立页切换分类时保留远程连接参数 | `worktree-2026-09-10` | `settings.mobile-category-navigation` |
| 移动端 | 恢复前台及网络重连后检查并恢复当前会话，连接中、未连接、连接错误均持续 3 秒才显示；状态或会话变化重新计时，已连接立即恢复，持续掉线保留红色提示 | `worktree-2026-09-10` | `chat.mobile-session-recovery` |
| 手机消息恢复 | 唤醒复用会话时补齐遗漏事件及已完成回复；服务器断联覆盖滞留的智能体“已连接”状态，重连只恢复消息链路。连接及应用就绪均有超时，唤醒缩短心跳期限，服务器控制响应不等待自身负责排空的事件队列。重连只补发缓存内缺失的事件。支持解压的客户端分块接收大快照，下载进度可确认连接存活，完整还原后再应用后续事件 | `worktree-2026-10-02`、`worktree-2026-12-27` | `web.mobile-live-recovery` |
| 会话 | Pi 启动横幅（pi 版本 / Context / Skills）不进入对话：实时流直接丢弃，与完成后的持久化转写保持一致，不再先显示后消失 | `worktree-2026-09-11` | `chat.pi-startup-banner-suppressed` |
| 对话选择 | Codex 参考样式：加重问题标题、浅灰选项底色与细边框、选中加深描边及反色编号、底部操作分隔；保留显式提交与键盘选择 | `worktree-2026-09-10` | `chat.reference-question-picker` |
| 消息超链接 | 可点击的 Markdown 超链接显示小手光标，聊天中的网址和文字超链接旁显示复制图标，点击只复制完整网址。流式生成中未完成的链接保持不可点击样式 | `worktree-2026-09-15` | `chat.markdown-link-cursor` |
| 回复中的会话引用 | 无法跳转的会话引用显示为普通正文，兼容新旧会话 ID | `worktree-2026-11-24` | `chat.session-reference-text` |
| 会话列宽 | 桌面会话内容列右缘提供拖宽抓手，悬停热区才浮现发丝线与 grip；拖动居中列实时对称伸缩，钳制 40–80rem，防抖持久化并预水合应用，跨窗口同步，双击或 Enter 恢复默认 48rem；手机端不参与，列始终满宽。权限确认卡片与输入框左右对齐，并随会话列宽缩放 | `worktree-2026-09-15`、`worktree-2026-12-16` | `chat.column-width-drag` |
| 消息文件链接 | 文件名按容器宽度完整换行，兼容手机；按真实路径、特殊文件名和复合扩展名匹配 VSCode Icons 原生彩色图标，离线资源支持明暗主题，保留紧凑输入框徽标 | `worktree-2026-09-11` | `chat.file-link-presentation` |
| 消息 | Codex 后续建议标记渲染为按钮，点击追加到当前输入框；只读页面显示标签，代码示例保持原文 | `worktree-2026-09-11` | `chat.codex-followup-controls` |
| 聊天操作栏 | 左右和底部内边距统一为 8px，右下角的发送和停止按钮到右边、底边的距离相等 | `worktree-2026-12-04` | `chat.desktop-composer-layout` |
| 功能栏底部 | 浅色模式下额度圆环与数字、未选中的统计和设置统一使用 `#A0A0A0`，悬停时使用 `#404040`。统计选中态和深色模式保持原样。 | `worktree-2026-12-14` | `sidebar.rail-utilities` |
| 会话操作菜单 | 移除「新建会话」「添加到会话」「恢复上次未发送的草稿」，将添加和关联待办放入「待办」子菜单 | `worktree-2026-12-14` | `sidebar.conversation-menu-parity` |
| 会话标题栏 | 桌面会话菜单右侧的空白支持拖动窗口，双击交由系统处理 | `worktree-2026-12-09` | `chat.desktop-composer-layout` |
| 聊天输入框 | 下一句建议先去掉末尾的中英文句号再去重，保留省略号和句中标点，展示与采纳内容一致。预测建议用 65% 不透明度的主题灰色显示。长建议和网址自动换行，输入框随内容增高，超过高度上限可滚动查看全文。多条回复建议按前三条换行后的最大高度预留空间，悬停切换时按钮位置不变，输入或采纳后恢复按草稿内容调整高度。工具栏高度保持不变。桌面和手机的采纳箭头与最后一行对齐。点击灰字聚焦，点采纳按钮将全文填入草稿。 | `worktree-2026-11-20`、`worktree-2026-11-25`、`worktree-2026-11-27`、`worktree-2026-12-08`、`worktree-2026-12-13` | `chat.touch-prompt-suggestion`、`chat.composer-suggestion-height`、`chat.composer-typography` |
| 消息 | 最后一条回复显示下一句建议时，操作栏及完成时间无需悬停即可看到。鼠标移入或移出回复、建议及输入框时，最后一条回复的虚拟行层级保持不变；仅对有内容的建议列表请求独立合成层，悬停底色即时切换，减少回复区域闪白。历史回复正文到操作按钮保持连续悬停区域，悬停/键盘聚焦时抬高实际虚拟行层级（悬停优先），按钮不被下一条消息的透明间距遮挡，提示气泡打开时保持操作区可见及层级，保留原消息间距 | `worktree-2026-09-10` | `messages.action-hover-continuity` |
| 消息 | 消息的新对话操作带入原文草稿并保留项目和智能体，不自动发送；相邻的独立待办操作可另行创建待办 | `worktree-2026-09-10` | `messages.new-chat-from-message` |
| 待办入口 | 侧栏和快捷菜单打开独立的新待办；旧 AI 待办、Forge 任务按钮和新自动化入队入口隐藏，历史数据保留；导航显隐偏好及手机收起行为保留 | `worktree-2026-10-14` | `tasks.workbench-entry-points` |
| 团队待办 | 个人/团队范围隔离并记忆，创建者本机托管，团队码加入、头像名称、成员同权、领取/指定/完成、空标题自动生成及对话双向联动；待办新对话沿用上次新建目录，已完成服务端分页与跨页搜索；独立成员凭据与分享快照，离线不串数据 | `worktree-2026-10-14` | `todos.personal-team-collaboration` |
| 旧版对话按文件夹分组（已隐藏） | 对话页可在「最近」标题行最右侧通过分组列表图标切换并记住分组视图，按项目或聊天归类，支持独立折叠，保持置顶、日期过滤及最近活动顺序。 | `worktree-2026-11-18` | `sidebar.functional-navigation-preview` |
| 新对话启动与模型缓存 | 从普通会话打开新对话时复用未变化的侧栏列表和会话索引，先显示欢迎页和可编辑输入框，再准备聊天目录、连接智能体。恢复历史和已有提交不等首帧。已确定智能体的草稿可在其他 CLI 检查期间启动，直接复用本轮列表已确认的安装状态。无文件夹草稿等工作目录创建后启动。连接期间持续显示已缓存的模型和思考等级，拿到新会话编号时仍可选择。就绪的新会话更新目录，旧会话快照只补缺项。遇到选项名称或分组损坏时，跳过受影响的智能体缓存，保留其他智能体的目录。首条消息在选中的智能体和工作目录就绪后投递。 | `worktree-2026-11-24`、`worktree-2026-12-04`、`worktree-2026-12-29` | `chat.draft-selector-cache` |
| 旧版文件夹分组新对话（已隐藏） | 对话页的「最近」按文件夹分组时，文件夹行最右侧的新增图标在鼠标悬停或键盘聚焦时显示，在无法悬停的设备上常显。点击后在对应文件夹打开新对话草稿，保持原有展开状态。 | `worktree-2026-11-19` | `sidebar.recent-folder-new-conversation` |
| 桌面与手机工作区微冷一体配色 | 默认浅色功能栏为 `#EEF1F5`，不显示右分隔线。会话列表和主区圆角背衬为 `#F6F7F9`，对话区为白色。功能入口选中为 `#E3E7ED`，会话选中为 `#E8ECF2`。手机抽屉与桌面共用这些色值。深色与其他主题保持原样。 | `worktree-2026-12-14` | `sidebar.reference-gray-selection`、`workspace.rounded-conversation-surface` |
| 对话侧栏新对话 | 侧栏「新对话」直接沿用上次主动新建或切换草稿时选择的文件夹（包括工作树）或聊天模式，不弹出选择器。查看历史和启动恢复不覆盖记录。无记录或目录已删除时回退到当前活动文件夹，再回退到聊天模式。 | `worktree-2026-12-15` | `sidebar.experimental-conversation-inbox` |
| 会话搜索 | 顶栏只保留一个放大镜，点击或使用原有快捷键直接打开全局搜索。搜索范围不受侧栏日期、折叠和分页影响。手机点击后收起抽屉。Web 端的标志和日期与放大镜同排，macOS 桌面端保留窗口控制区和拖动区，标志和日期另起一行。 | `worktree-2026-12-12` | `sidebar.experimental-conversation-inbox` |
| 在项目中新建会话 | 按项目分组时，鼠标移到文件夹标题或用键盘聚焦时，右侧显示「＋」，不支持悬停的触屏设备常显。点击直接在该分组的根目录新建会话，保留分组展开或折叠状态。工作树归入根项目，「聊天」组不显示此按钮。 | `worktree-2026-12-12` | `sidebar.experimental-conversation-inbox` |
| 会话可选时间范围 | 优先使用新版已保存的时间范围，首次使用时沿用旧版的选择。选择「不限时间」或清除筛选后，顶栏只保留日历图标，列表和底部分区不再受日期限制。重新选择预设或自定义范围后恢复筛选，置顶始终不受限。 | `worktree-2026-12-12` | `sidebar.experimental-conversation-inbox`、`sidebar.functional-navigation-preview` |
| 长会话列表 | 按时间排列和按项目分组时，长列表只渲染可见区域附近的普通会话，保留置顶区、选中行和键盘焦点。项目可折叠，滚动仍可访问全部会话。 | `worktree-2026-12-26` | `sidebar.experimental-conversation-inbox` |
| 会话按需加载已收尾 | 即使选择「不限时间」，收起「已收尾」时也只查数量，展开时查最近收尾的 10 条，每次「更多」再查 25 条。全局搜索和智能体筛选独立查询，未展开的历史会话仍可查找和打开。 | `worktree-2026-12-12` | `sidebar.experimental-conversation-inbox`、`search.global-default-scope` |
| 会话置顶折叠 | 有置顶会话时，列表顶部显示「已置顶」和数量，默认展开。点击标题可收起全部置顶行，包括当前会话。切换视图和重新打开后保留本机选择。全局搜索仍能找到折叠的置顶会话，最后一条取消置顶后隐藏标题和分隔线。 | `worktree-2026-12-12` | `sidebar.experimental-conversation-inbox` |
| 手机会话侧栏 | 「新对话」沿用主页和项目的 32px 高度、13px 半粗体、文字颜色和位置。右侧视图切换按钮保留 40px 高的点击区域，「已置顶」分区标题仍为 40px 高。 | `worktree-2026-12-13` | `sidebar.experimental-conversation-inbox` |
| 会话视图切换 | 列表上方左侧为「新建会话」，右侧为视图切换图标。时钟表示按时间排列，文件夹表示按项目分组。点击直接切换，悬停提示和读屏名称说明当前视图与切换方向。默认按时间，本机记住选择。切换只重排普通会话，置顶与底部各分区保持原位。项目按根目录 ID 分组，可单独折叠。打开已完成会话会展开对应项目。 | `worktree-2026-12-12` | `sidebar.experimental-conversation-inbox` |
| 会话时间筛选 | 顶栏按钮在所有预设和自定义范围下默认使用透明底色，悬停和展开时显示反馈。 | `worktree-2026-11-25` | `sidebar.functional-navigation-preview` |
| 桌面侧栏对齐 | macOS 桌面端保留顶部窗口拖动区。普通侧栏和自动化侧栏的 MaxCode 标识与左侧首个功能图标水平对齐，默认首项为主页。 | `worktree-2026-12-12` | `sidebar.web-compact-header` |
| 侧栏标志 | 普通和紧凑侧栏的 MaxCode 标志保持静止。有会话运行时，斜杠显示固定的蓝青紫渐变，全部结束后恢复蓝色。 | `worktree-2026-12-15` | `sidebar.product-wordmark` |
| 项目文件夹会话 | 「项目」按原顺序和分页展示置顶、已收尾会话。会话和子会话不显示智能体图标，悬停时也不显示。文件夹名加粗。电脑端文件夹名与常规字重的会话标题左对齐，图标与状态标记共用一列。手机端顶层文件夹图标相对栏头缩进 8px（默认缩放），与待办列表项一致，分组和工作树保留层级，会话状态标记位置不变。置顶图钉位于标题左侧，与子会话展开箭头分开。已收尾会话保留灰色标题，标题前的归档图标仅表示状态，可与置顶图钉同时显示。图钉和收尾盒在 12px 图标框内等宽等高，统一使用 1.75 单位描边和圆角。右侧显示相对时间、运行中或未读状态，保留原有更多菜单。主页仍单列置顶并沿用已收尾显示偏好，「会话」页仍按需加载已收尾记录。 | `worktree-2026-12-12`、`worktree-2026-12-13` | `sidebar.project-folder-history` |
| 侧栏新对话 | 桌面和手机的主页、会话、项目共用左对齐的「新对话」按钮。默认高度 32px，图标 16px，文字 13px 半粗体，背景透明。主页和项目沿用当前文件夹，会话保留聊天模式和项目选择菜单，右侧图标独立切换按时间或按项目排列。 | `worktree-2026-12-13` | `sidebar.lightweight-primary-actions`、`sidebar.neutral-action-backgrounds`、`sidebar.experimental-conversation-inbox` |
| 会话导航入口 | 默认顺序为主页、会话、项目、待办、自动化。桌面和手机只保留带消息线的单气泡入口。上次停在旧版的用户直接进入新版，已收尾会话仍按需加载。自定义排序优先保留新版位置，只有旧入口时沿用旧位置。 | `worktree-2026-11-27`、`worktree-2026-12-12` | `sidebar.functional-navigation-preview`、`appearance.sidebar-reference-icons`、`ui.workspace-navigation-order`、`workspace.navigation-reentry` |
| 会话列表 | 双行会话先显示标题，第二行显示项目与英文短时间（如 9m、2h）。默认缩放下，按时间排列的普通会话每条高 48px，上下各留 5px。置顶和运行中会话仍为 52px。按项目分组时，普通会话只显示单行标题与短时间。按时间排列和按项目分组时，会话行均不显示智能体图标，也不为它留空，悬停或键盘聚焦时同样如此。主列表和底部分区保留贴边滚动条和滚轮缓动。「运行中」保留蓝色旋转亮弧和本轮计时。取消「已完成」分区。执行结束的会话按更新时间排列，置顶会话留在置顶区。未读结果用右侧绿点代替时间，悬停时不显示暂缓和收尾按钮，绿点保持原位。查看后恢复时间与悬停操作，项目折叠状态不变。「已暂缓」「已收尾」保留紧凑行和原有操作，分区标题悬停时使用中性灰底。置顶和普通会话保留运行状态文字。 | `worktree-2026-11-25`、`worktree-2026-12-02`、`worktree-2026-12-12`、`worktree-2026-12-13` | `sidebar.experimental-conversation-inbox` |
| 会话标题 | 实验区、详情、顶部标题及悬浮提示、搜索结果等位置只显示主题。所有侧栏会话省去标题日期，保留相对时间。 | `worktree-2026-11-19`、`worktree-2026-11-20` | `conversation.date-topic-titles`、`sidebar.mobile-title-topic-only` |
| 工作区启动语言 | 静态网页共用语言包，先用本机保存的语言或系统语言打开，后台同步设置时保留当前输入 | `worktree-2026-12-04` | `workspace.language-startup` |
| 待办同步 | 待办变动后通知对应团队，成员重新读取待办和侧栏分组。重连补刷，通知连接不可用时每分钟兼容刷新一次。安卓同一次回到前台只刷新一次。待办页右上角可手动刷新待办和侧栏分组 | `worktree-2026-11-18`、`worktree-2026-12-04` | `todo.live-team-sync` |
| 待办递归收起 | 收起“待办”分区时同步收起各待办及其对话、子对话；单个待办收起时清除其下各层子对话展开状态，再展开或刷新保持紧凑视图，保留无关对话与其他分组状态 | `worktree-2026-10-30` | `todos.sidebar-recursive-collapse` |
| 待办会话分组 | 侧边栏按已分配待办归组从待办新建的本机会话；草稿来源记忆及首次保存关联、个人/团队范围切换、独立于已完成分页、复用现有会话卡片与手机导航 | `worktree-2026-10-14` | `todos.sidebar-conversation-groups` |
| 浏览器稳定性 | 跨客户端详情同步合并重复通知，每轮最多五次退避请求，阻断元信息事件反馈造成的请求堆积 | `worktree-2026-09-09` | `chat.viewer-sync-request-bounds` |
| 会话费用刷新 | 回复结束后同步累计计费用量；定价目录缓存 6 小时，前台定时检查、回到前台补查，离线保留旧价格，无需切换会话即可更新输入框底部金额 | `worktree-2026-09-10`、`worktree-2026-09-30` | `composer.conversation-cost` |
| 上下文用量详情 | 参考式大号百分比、已用/容量横条、关闭按钮和彩色累计 Token 明细；累计统计与当前上下文分开标注，未知分类不伪造，窄屏自适应并限高滚动 | `worktree-2026-10-09` | `composer.usage-popover` |
| 会话指标 | 中文回合数显示为「回合2」；状态栏美元费用有金额后才显示，并固定显示两位小数；无金额时隐藏费用及分隔符，详情保留更高精度 | `worktree-2026-09-09` | `composer.metric-layout`、`composer.conversation-cost` |
| 桌面角标 | macOS Electron Dock 显示侧栏可见会话的未读数，读完清除 | `worktree-2026-09-09` | `desktop.electron-dock-badge` |
| 会话状态 | 参考图样式：执行中为 12px 灰色细环，未读为 8px 实心蓝点 | `worktree-2026-09-09` | `conversations.reference-status-indicators` |
| 分隔线 | 面板拖动分隔线默认 1px，悬停和拖动时 2px，保留宽鼠标命中范围 | `worktree-2026-09-09` | `workspace.subtle-resize-handles` |
| 会话标题 | 桌面标题旁的三个点默认隐藏并保留位置，鼠标移入顶栏、键盘聚焦按钮或菜单打开时显示。仅触屏的桌面布局常显。重命名收进菜单，移除独立铅笔按钮 | `worktree-2026-09-09`、`worktree-2026-12-12` | `conversations.title-overflow-menu` |
| 设置 | 智能体初始顺序固定为 Codex、Grok、DeepSeek、Pi、Antigravity、Claude、Gemini、OpenClaw、OpenCode、Cline、Hermes、CodeBuddy、Kimi、Cursor、Qoder；保留已保存的手动排序 | `worktree-2026-09-08` | `settings.default-agent-order` |
| 手机导航 | 单行会话标题和操作共用顶部导航，长标题在两侧按钮之间用省略号截断。左上角侧栏按钮的矩形点击区与顶栏等高，四角也能点开。次要操作收进工具菜单。右上角三点菜单和侧边栏均可打开系统设置。手机和桌面的顶部标题在仅有自动生成的原始网址时先显示域名。同一会话的自动标题更新时淡入淡出，切换会话、手动改名时直接显示 | `worktree-2026-09-08`、`worktree-2026-11-19`、`worktree-2026-12-27` | `workspace.mobile-header` |
| 桌面会话标题栏 | 默认缩放下顶栏高 48px，会话标题使用 16px 半粗体。项目会话单行依次显示标题、细竖线、文件夹图标和 13px 灰色项目别名或名称。普通聊天只显示标题。桌面和手机都在输入框的模型名称左侧显示当前智能体原色图标，在 14px 的位置内居中，默认 12px，宽形的 DeepSeek 图标用 14px，使图案与文字视觉等高，悬停显示名称，草稿和分屏跟随各自标签。标题和项目名各自截断，项目区域宽度不超过可用宽度的 32% 和 16rem，更多菜单在右侧。点击项目或会话标题都在该会话所属的文件夹内打开草稿。顶栏移除独立的新建会话图标。手机标题保持居中 | `worktree-2026-11-24`、`worktree-2026-11-30`、`worktree-2026-12-12` | `chat.centered-header` |
| 消息 | 宽屏工作区有输入框时，铅笔与复制按钮同时可用，无需等待智能体连接。宽屏触摸设备可直接看到铅笔。点击后将原文填入已就绪的输入框并请求聚焦，同时请求停止正在生成的回复。输入框仍在恢复草稿或退出队列编辑时，待它能接收文本后填入。修改后由用户发送 | `worktree-2026-09-08`、`worktree-2026-12-02`、`worktree-2026-12-07` | `messages.edit-sent-message` |
| 侧边栏 | 主页和对话页的“最近”标题不显示新建按钮。顶部“新对话”和“聊天”分区的新建入口仍可创建独立聊天 | `worktree-2026-09-08` | `conversations.recent-new-chat` |
| 侧边栏 | 收起“文件夹”分区时同步收起所有文件夹的对话列表并重置分页，再展开分区时保留文件夹折叠状态 | `worktree-2026-09-08` | `conversations.folders-section-collapse` |
| 侧边栏 | 保留新对话（简体中文固定文案）、自动化、待办任务及会话列表，仓库面板不加入侧栏；待办和自动化支持显隐设置；待办导航及文件夹、最新、聊天新增入口统一在手机/触屏导航后收起侧栏 | `worktree-2026-09-08`、`worktree-2026-10-13` | `workspace.sidebar-navigation` |
| 发布 | Electron 原生架构安装包、打包后启动验证、完整产物与签名门禁；[主分支三项 macOS 测试按任务使用一次性副本，PR 留在云端；受保护标签可用独立 Mac 非管理员桌面构建，支持免注册预检、云端发布及备用打包](../releasing/local-mac.md)；Mac 发版控制器独立于启动会话运行；旧 Tauri 壳与兼容 CI 已退役 | `worktree-2026-09-08`、`worktree-2026-12-27` | `desktop.electron-release-pipeline` |
| 桌面更新 | Electron 稳定版差分下载、完整包回退、跨窗口进度与后端退出后安装；更新响应错误及多段差分断流交给下载失败处理，允许完整包和备用源回退，避免主进程未捕获异常；Windows 强制退出有超时，未确认退出时提示错误并重新启动应用；架构独立清单和 blockmap；GitHub 过慢或不可达时走 maxcode-update.aifalao.net | `worktree-2026-09-08`、`worktree-2026-12-02` | `desktop.differential-updates` |
| 桌面 Web 服务 | Electron 独立对外监听供手机 URL 访问，保留端口、Token、自动启动，关闭对外服务不影响桌面连接 | `worktree-2026-09-09` | `desktop.electron-web-service` |
| P2P 文件传输 | HTTPS 授权，附件及工作区上传复用原 multipart 校验、配额和暂存，文件及目录下载复用票据。上传双方支持时每次放行最多两个 512 KiB 块，逐块校验 SHA-256，兼容旧版单块或双块，下载维持单块。双方支持且公网直连上传至少 8 MiB 时，连续两个完整批次各耗时至少 550 毫秒（扣除本地读取和校验）且还剩至少 4 MiB，后台尝试一条仅绑定本次上传的副连接。主连接传首块和次块摘要，副连接传次块，按序校验并只提交一次。每三个双连接批次平均耗时未缩短至少 10% 就恢复单连接。副连接断开或主连接传完后等 5 秒仍未收齐时，主连接仅补发未确认的次块。上传可提前触发已安排的重试，等待直连恢复最多 4 秒，遇读取繁忙另等最多 4 秒，服务端按帧空闲 20 秒、单块上限 60 秒。心跳内记录最近完成的上传路径、耗时、回退代码及已确认直连字节（不重复计费），不记录文件名。浏览器使用 OPFS 暂存下载，不支持时沿用浏览器下载；发送末块后若结果不明不重传。心跳仅计成功上传及已接收的直连下载，不推测原生浏览器下载字节数。 | `worktree-2026-12-21`、`worktree-2026-12-27` | `web.p2p-files` |
| P2P 自动局域网直连 | HTTPS 鉴权后先尝试服务器私网 IPv4，保留公网候选及原 HTTP 回退。仅在心跳详情按 ICE 实际选中的远端地址标识内网或公网；浏览器隐藏地址时不推断。首次加载、鉴权及其他非直连业务仍经原域名。 | `worktree-2026-12-21` | `web.p2p-lan-priority` |
| 心跳网络诊断 | 保持心跳按钮外观和智能体状态逻辑不变。仅在 HTTPS 网页端展开弹窗后显示本页支持直连的读取及文件传输次数、有效字节及读取回退原因。最近直连上传可展开查看平均速度、连接使用情况、等待首批、读取校验和服务端处理耗时。至少 1 MiB 时尽可能显示两端 UDP 发收包估计值，统计区间有差异，不直接换算丢包率。手动短时测速每条可用线路各下行、上行 1 MiB，测速不计入读取流量，关闭中止；重新直连不重启智能体。 | `worktree-2026-12-21`、`worktree-2026-12-27` | `web.heartbeat-network-probe` |
| Web 服务 P2P 直连加速 | 默认关闭。在路由器为每台电脑映射不同的 UDP 端口（内外一致），在 Web 服务设置填写同一端口并启用，刷新远端 HTTPS 页面。已认证浏览器通过 HTTP 协商，服务端用公共 STUN 发现公网 IPv4。除独立文件传输外，加速 32 KiB 至 16 MiB 的会话详情、ACP 快照及工作区文件 Base64 响应，失败回退 HTTP；命令与实时事件不迁移。并发读取最多排队 1.2 秒，文件优先。响应合并后释放分片，HTTP 回退按解码后的字节数统计。关闭后停止监听，路由器映射需手动移除。 | `worktree-2026-12-18` | `web.p2p-direct-reads` |
| Web 服务访问地址 | 无有效手动选择时默认局域网 IP，无局域网地址时回退本机；手动选择跨设置页面和端口变更保留，复制、二维码及打开使用当前地址 | `worktree-2026-11-18` | `settings.web-service-lan-default` |
| 手机侧栏 | 搜索、定位当前对话、更多设置与侧栏标题同排，移除独立工具行；44px 触控区域，展开/折叠收进更多菜单，打开搜索时收起侧栏 | `worktree-2026-09-09` | `sidebar.search-tools` |
| 手机侧栏开关 | 默认关闭。顶栏按钮由侧栏抽屉直接处理，点一次只开关一次。右滑打开，返回或点外部关闭，重复收到同一操作也保持目标状态。首次加载就准备滚动区域和滑动样式，无数据时先显示占位，刷新时保留现有列表。关闭后在屏幕外保留列表尺寸和滚动位置，禁止交互和聚焦。仅开关抽屉时，列表和只负责触发侧栏操作的组件不跟着重新渲染。打开时直接滑入。手机和桌面侧栏的重命名、删除弹窗均在首次使用时创建。 | `worktree-2026-12-26`、`worktree-2026-12-27` | `sidebar.mobile-content-retention` |
| 手机布局 | 浏览器由工作区预留底部安全区；Android APP 由原生层避让导航栏/键盘，注入样式取消新旧网页外壳的重复底部安全区（所有机型），输入框仅保留 8px 间距 | `worktree-2026-09-09` | `mobile.composer-bottom-gap` |
| 桌面 | Electron 默认入口、安全原生桥接、认证本机后端、偏好保留、退出清理与安装包更新归属。偏好未变化时跳过重复序列化，仍同步删除和离开页面前的修改，并排除登录凭据 | `worktree-2026-09-08` | `desktop.electron-runtime` |
| 会话 | Codex AGENTS 指令兼容无路径标题和 Windows CRLF，过滤历史消息、标题与计数，保留普通提问 | `worktree-2026-10-22` | `chat.codex-agents-context-filter` |
| 会话 | 隐藏 Codex 恢复会话时建议切回旧模型的提示，保留其他告警 | `worktree-2026-11-26` | `chat.codex-resume-notice` |
| 会话 | Codex 插件推荐上下文不显示为聊天消息，不参与标题或计数 | `worktree-2026-09-07` | `chat.codex-plugin-context-filter` |
| 会话 | 所有聊天顶部不显示后台任务栏，后台任务执行与对话内命令记录继续保留 | `worktree-2026-09-07` | `chat.no-top-background-task-strip` |
| 会话 | 底部工作状态栏显示 16 像素粒子球、状态文字和总耗时。状态和耗时之间用浅灰色中点，左右各留 8 像素。刚发消息和工具执行完等待下一步都显示“处理中”。收到思考、调用工具、压缩上下文、输出或重试事件时切换文案和动效。显示结束状态时，粒子球播一次短动效后停住。待确认时显示静态画面 | `worktree-2026-09-21`、`worktree-2026-11-23` | `chat.live-turn-status-text-only`、`chat.compact-live-status`、`chat.live-turn-no-file-stats` |
| 模型选择 | 更改模型或思考等级后，点一次面板外的空白处或聊天记录中的文件标签即可关闭选择器。Fast 开关保留在滚动区外。分隔线位于 Fast 与模型列表之间，窄栏在 Fast 下方，宽栏在 Fast 上方。长列表及多行模型说明在菜单内独立滚动。 | `worktree-2026-11-18`、`worktree-2026-11-19`、`worktree-2026-12-26` | `composer.unified-selector-menus` |
| Pi 思考等级 | 选择器和底栏摘要去掉 `Thinking:` 前缀，等级首字母大写，协议值不变。 | `worktree-2026-12-16` | `composer.localized-model-history` |
| 模型描述 | 中文模型列表翻译 Codex 内置目录及已知实时目录描述（含 GPT-6.2 系列），保留模型名称和协议值。历史模型按原规则折叠，未知自定义描述显示原文。 | `worktree-2026-11-18` | `composer.localized-model-history` |
| 思考 | 流式思考默认单行折叠，手动展开后限高滚动，更新及完成时保留手动选择 | `worktree-2026-09-08` | `chat.compact-reasoning` |
| 对话工作状态 | “处理中...”保留扫光。收到首条内容后，原位切换为静态的“正在工作中...”。命令、搜索、思考等计数实时更新，文字保持静态。 | `worktree-2026-12-13` | `chat.thinking-working-handoff`、`chat.live-activity-label-motion` |
| 活动摘要 | 摘要使用文字和箭头，展开后命令、工具标题和思考文字使用较小字号。 | `worktree-2026-10-26`、`worktree-2026-11-23` | `chat.activity-summary-no-divider` |
| 会话 | 回复运行时摘要展示、完成后折叠过程、保留最终答案及手动偏好 | `108154e4`、当前工作区 | `chat.reply-folding` |
| 会话 | 按文件夹或聊天范围记住智能体，新会话按优先级跳过已禁用或不可用的默认项，确认当前选择可用后再连接 | `dc86bec0`、`16941c88`、`worktree-2026-11-19` | `conversations.agent-defaults` |
| 会话 | 未读检测、可见会话消除未读、全部已读、状态颜色和状态操作开关 | `53144985`、`06bb8457`、`c283e981`、`8d9cb933`、`1a4a3532` | `conversations.unread-and-status` |
| 会话 | 分享入口仅保留在三个点菜单内，顶部不显示独立分享按钮；以可撤销能力链接分享不含本地元数据路径的只读会话快照，显式公网地址优先、Web/局域网/本机地址依次回退；公开 Markdown 仅开放外部链接，正文中的本地目标保持只读 | 当前工作区 | `conversations.read-only-sharing` |
| 侧边栏 | 完成会话默认隐藏、分区/工作树/分页、文件夹拖动稳定性、新建及重开文件夹排序 | `108154e4`、`bae6751c`、`9eaecc27`、`2245d322`、`7ca7b5b3`、`16941c88`、当前工作区 | `conversations.sidebar-folder-interactions` |
| 导航 | 固定宽度可滚动标签、触控板拖动阈值、移动端导航收起、正文原生选择 | `7a445edf`、`f60fecca`、`eb9cee07`、`7ca7b5b3` | `navigation.tabs-touch-and-selection` |
| 消息 | 普通本地路径自动变成文件引用，安装包等二进制产物可打开或在文件管理器显示；Codex 来源和产物引用显示文件名及工作表/单元格位置 | `7ca7b5b3`、`06bb8457`、`c283e981` | `messages.local-paths-and-artifacts` |
| 消息 | 系统字体默认值及代理未提供耗时时的“提示到完成”耗时推导 | `d61af64a` | `messages.system-font-and-duration` |
| Web | 同步事件/回放/快照处理失败后更换订阅并拉取完整快照，隔离旧帧；连续失败退避重试，清理时取消定时器；恢复允许修复相同序号状态，拒绝更旧快照 | `worktree-2026-09-26` | `web.event-handler-snapshot-recovery` |
| Web | 断线不清凭证、健康探测退避重连、恢复订阅、仅有凭证的 401 判定会话过期 | `352bc868`、`2c859b2a` | `web.auth-and-session-recovery` |
| Web | 服务器 可安装 PWA，Electron 环境不注册 Service Worker | `cbd85449`、`bddabc51` | `web.pwa-installation` |
| 更新 | MaxCode 更新源、状态栏更新体验、发现/忽略持久化、打开面板时关闭遮挡 Toast | `b558e9bb`、`ba09a7b5`、`dceb62ac`、当前工作区 | `updates.maxcode-channel-and-ui` |
| 会话侧栏 | 主动取消后不显示红色 X，正常显示时间，保留运行中与未读提示 | `worktree-2026-09-08` | `conversations.cancelled-without-error-badge` |
| 会话标题 | 会话菜单在「重命名」下一行提供「重新生成标题」。复用自动命名提示词，只为最近一个明确任务起名，中文建议 6～12 字，最多参考最近五轮可见正文理解追问；失败或并发改名时保留原标题，不影响首次自动命名 | `worktree-2026-09-10` | `conversations.manual-title-refresh` |
| 会话标题 | 只生成主题（兼容历史前缀），重试无效响应；打开会话时按首条用户消息补生成，纯图片消息使用首轮助手文字回复，不跨后续用户轮次、不发送图片载荷；5 分钟冷却、保护锁定名称，失败日志不含凭证 | `worktree-2026-09-07` | `conversations.structured-title-recovery` |
| 智能体 | ACP 注册/预检，Codex、Grok、Pi、DeepSeek Harness、Claude Code 专用模型生成主题标题，Grok 历史 plan/图片读取兼容 | `108154e4`、`53144985`、`bb6949f5`、`16941c88` | `agents.acp-compatibility-and-titles` |
| 智能体 | 设置页对已开启智能体联网检测发布版本，结果写入侧栏徽标和详情里的「版本状态」分类（不另设更新卡片）；npm 查询实际 ACP 包，其余受支持智能体查询 ACP 注册表；缓存 6 小时并支持在版本状态中强制检查，失败和未知版本不误报最新，npm 新版在版本状态中点升级即按该版本安装，自定义版本仍走输入对话框 | `worktree-2026-09-10` | `settings.agent-online-updates` |
| 智能体 | OpenCode 六个平台的固定版本下载均保留 SHA256 校验；1.18.30 的六个摘要直接从官方 GitHub Release 资产流式计算，不能采用上游空摘要 | `1bf8a772`、`25882257`、`worktree-2026-09-07`、`worktree-2026-09-15` | `agents.opencode-verified-distribution` |
| 智能体 | 运行中、已完成未读的已打开界面与连接持续保留，已读切走后保留 30 分钟，手动收尾后立即关闭该对话界面、释放运行时缓存并断开关联连接；其余最近 10 个空闲连接保温 10 分钟（切换或替换面板后仍保留）、冷连接只读探测、繁忙保护、Connecting 看门狗和后台空闲页面卸载；备份恢复读取实际会话状态，保护锁定会话与未退出进程 | `2c859b2a`、当前工作区 | `agents.bounded-connection-lifecycle` |
| 设置 | Pi `max` 思考级别及十种语言标签 | `e1fda1d3` | `settings.pi-maximum-thinking` |
| 附件 | 单文件上传与拖放上限 100 MiB，HTTP multipart 额外预留开销，图片回填支持一张满额图片 | 当前工作区 | `attachments.hundred-mib-upload` |
| Android | 多服务器连接、安全令牌存储、健康检查、WebView 引导、OPPO 状态栏安全区和列表细节；本地附件兼容单 URI 与 ClipData 多选返回 | `bddabc51`、当前工作区 | `android.webview-client` |
| Android 桌面图标 | 普通和圆形自适应图标使用同一份终端图案，四边按比例留白，在不同桌面图标大小下保持可辨认 | `worktree-2026-12-09` | `android.adaptive-launcher-icon` |
| iOS | 独立 WKWebView 壳：与安卓一致的连接页布局/文案/主题、无原生顶栏工作区、固定竖屏/1倍视口、键盘隐藏后恢复底部安全区、冷启动连接选择、原生多连接、设备专属 Keychain、健康检查、同源 Token 注入、内存会话隔离、键盘安全区和前后台恢复 | `worktree-2026-09-14` | `ios.webview-client` |
| 品牌 | MaxCode 名称、图标、文档、安装器和个人仓库链接 | `9eaecc27`、`dc86bec0`、`c7a21a24` | `branding.maxcode` |
| 发布 | 平台白名单、Electron 安装包完整性、服务器签名更新、macOS 签名公证及 MaxCode 产物名 | `dceb62ac` 等发布提交 | `release.signed-multiplatform-artifacts` |
| 维护 | 上游影响扫描、热点清单和独立契约 CI | 当前工作区 | `maintenance.upstream-integration-guard` |

消息导航仅保留左侧横条，移除旧卡片入口（`chat.message-tick-rail`）。滚动位置变化只通知导航条。长历史按可见范围渲染刻度，保留当前阅读位置、键盘焦点、问答预览和跨页跳转。窄于 768px 时不挂载导航条，也不请求导航用的历史摘要。
Electron 图片粘贴在浏览器数据不可用时读取原生剪贴板，并保留普通文字粘贴
（`chat.attachment-paste-during-ime`）。

Electron 从 Finder 启动时恢复登录 shell 的 PATH，并兜底标准 Node 安装目录；
安装包启动验证使用精简 PATH（`desktop.electron-runtime`）。
2026-12-12 起，取得单实例锁后并行准备桌面环境和本地服务，服务启动时准备隐藏窗口。
通过本机认证检查并安装原生桥接和安全策略后，桌面直接打开 `/workspace`。
只有当前桌面服务的 `/_next/static/` 资源跳过压缩。

### 会话标题格式

模型按界面语言提炼对话主题，只输出标题正文。当前标题只传主题。
普通会话只保存主题，自动化会话使用任务名称。简短问题、问候、感谢和闲聊也应提炼具体主题。
仅缺少可理解内容或生成失败且没有已有合规标题时，使用 `未命名`。

旧标题保留原有存储格式。会话详情、顶部标题及悬浮提示、搜索结果等位置只显示主题，
所有侧栏会话也只显示主题，保留相对时间。
两个重命名入口只编辑主题，手动锁定的名称继续受保护。
对应契约为 `conversation.date-topic-titles`。

## 已退役功能

| 功能 | 来源 | 处理 |
| --- | --- | --- |
| 旧 Tauri 桌面壳及未迁移功能 | `worktree-2026-09-16` | 删除旧壳、透明桌宠浮窗、原生远程工作区连接管理及旧开机启动实现；Electron 开机启动另行通过原生登录项 API 实现。保留共享 Rust、历史数据和服务器签名工具。上游合并不得恢复。保护项：`desktop.tauri-retirement`。 |
| Teambition 任务看板 | `16f8bbbb`、当前工作区删除 | 路由、组件、设置、API、Rust handler 和翻译均已删除。它不再作为活跃功能保护；上游合并不得把它意外恢复。 |

## 与上游比较的结论

这些能力均来自 `upstream/main` 之后的 MaxCode 提交或尚未提交的工作区改动，并非
当前上游的产品契约。部分实现文件上游也在持续修改，Git 即使能无冲突合并，仍可能
改变行为。因此所有活跃项都进入热点清单；上游碰到任一路径时，影响扫描退出码为
`2`，要求人工看对应提交差异并运行独立契约。

纯前端行为由 Vitest 直接验证；Rust、Android、PWA、品牌和发布配置还通过独立
源/配置契约检查关键接线，同时保留各自原有 Rust/Java/组件测试作为更深一层验证。

桌面会话的更多操作按钮紧跟标题。智能体选择保留原来的胶囊平铺样式，位于欢迎页输入框上方；空间足够时展示全部已启用智能体（`chat.desktop-composer-layout`）。

运行过程中保留所有中间说明文字，直接展示命令组胶囊与独立思考入口，不再套一层步骤摘要；思考详情保留限高滚动（`chat.live-progress-summary`）。

手机顶栏的新对话入口收进右侧工具菜单首项，为标题腾出一个按钮的宽度；新建行为沿用当前文件夹上下文。

手机侧栏底部状态区透出抽屉背景，移除独立灰色背景和顶部分隔线，与列表保持同一画布。

输入框底部的权限、模式、模型、推理强度等选择器统一靠左连续排列，不再将模型推到右侧（`src/maxcode-contracts/reference-chat-style.contract.test.ts`）。

当前对话通过标题操作菜单或 Ctrl/Cmd+F 打开搜索，移除右上角悬浮入口，按匹配消息前后跳转，显示高亮片段并逐页搜索历史；失败时可手动重试（`chat.conversation-find`）。

### 浏览器会话同步请求上限（2026-09-09）

`syncViewerDetail` 将同一会话的重复 WebSocket 通知合并到正在进行的同步，
每轮共享最多五次请求及退避等待，避免读取详情触发元信息广播后反复启动请求。
请求期间的新通知会安排有上限的后续读取，以补齐稍后落盘的回复。
契约：`src/maxcode-contracts/viewer-sync-request-bounds.contract.test.ts`。

手机顶栏工具菜单内在“打开设置”之后提供“刷新界面”，不占用标题栏宽度，只重载当前地址，不清除登录或连接配置，也不额外保存未发送内容。每次前端构建生成独立编号并导出 `/frontend-version.json`；手机在回到前台、恢复页面或 WebSocket 重连时读取它，发现与当前页面不同则提示点击刷新。HTML、版本文件与 service worker 脚本使用 `Cache-Control: no-cache`，带内容哈希的 Next.js JS/CSS 保留一年 immutable 缓存（`web.frontend-refresh`）。

手机顶栏在默认缩放下，左侧栏按钮的点击区为 48×56px，按下时在内部显示直径 48px 的淡色圆形反馈。轻点四角或在按钮内轻微移动手指后松开也能打开侧栏。左侧栏图标为 22px，右侧三个点为 20px，右侧按钮保持 48×48px。标题仍居中，长标题可用宽度不变。会话操作收在右侧菜单中。契约见 `mobile-header-new-conversation.contract.test.ts`。

手机端最右侧三个点的工作区菜单提供“分享会话”，复用桌面分享弹窗和公开地址、复制链接、停止分享流程；只针对当前已保存会话，草稿和无会话时禁用，其他工作台页面隐藏。请求按窗格 tabId 定位，多个窗格挂载时只打开目标会话的弹窗；弹窗打开后切换会话不改变分享或撤销的目标。契约：`mobile-conversation-sharing.contract.test.ts`；热点：`conversations.read-only-sharing`。

分享前先预览并选择全部或指定轮次，再主动创建链接；工具日志和思考过程各自默认关闭，后端在写入快照时过滤，旧快照也在公开读取时按默认范围过滤。系统消息、内部消息 ID、工具元数据和图片本地 URI 不进入公开响应，工具结果中的图片仍作为正文图片保留。已存在的链接可直接停止分享，无需先重新发布。公开页面按提问轮次合并助手片段，每轮只显示一次身份，复制的会话信息折叠在提问之后，执行详情按需展开，长会话每次加载十轮。完整性契约：`conversation-share-content.contract.test.tsx`、`conversation-share-content.contract.rs`；热点：`conversations.read-only-sharing`。

### 回复文件变更汇总卡片

- 来源：`worktree-2026-09-11`；热点：`chat.reply-artifacts-summary`。
- 新增、修改、删除统一汇总，默认显示三行相对路径与增删统计，可展开剩余文件；审核包含全部文件差异，保留打开文件和定位操作。
- 路径放不下时从左侧省略目录，优先保留文件名。同名文件保留足以区分的上级目录，折叠行也参与判断。
- 明确失败或被拒绝的写入不计入回复/会话变更统计、文件索引和差异；保留缺少状态的旧历史及成功重试。
- 契约：`src/maxcode-contracts/reply-artifacts-summary.contract.test.tsx`、`src/maxcode-contracts/failed-file-writes.contract.test.ts`。

## 2026-09-11 功能移植补充

在 `main` 的隔离集成分支选择吸收上游 v0.30.7 之前的功能修复，评审见
[upstream-functional-20260911.md](./upstream-functional-20260911.md)。未整体合并上游历史。

| 领域 | 功能及保留项 | 保护项 |
| --- | --- | --- |
| Codex 历史 | 恢复 MCP 工具身份与结果；保留现有卡片、费用、耗时和上下文过滤。重新打开切换过模型的会话时，补读出的回复仍用各轮实际模型计费 | `history.codex-semantic-mcp` |
| 工作树导入 | 同批导入也归属仓库，拒绝循环/悬空/多层父节点，保留当前侧栏分组 | `history.import-worktree-grouping` |
| Claude | 0.75.1 分叉定位、压缩历史和实时摘要；沿用现有分隔线及回复折叠 | `history.claude-compaction-compatible` |
| 运行时 | Pi 历史、Cline 解析、进程回收、Antigravity 登录、Pi MCP 扩展配置；保留扩展字段与现有界面 | `agents.functional-upstream-runtime` |


## 2026-09-19 选择性上游吸收

范围与逐项评审见 [upstream-review-20260919.md](./upstream-review-20260919.md)。

| 范围 | 保留的下游行为 | 保护项 |
| --- | --- | --- |
| Codex 限流重试可见性 | 当前 Codex prompt 内只读跟踪原生日志中本会话、本轮开始后的重试记录，弥补 app-server 等待 Retry-After 时不发事件的缺口。显示限流原因、HTTP 状态、次数与绝对截止时间倒计时；刷新可恢复，输出恢复或轮次退出清除；不因等待时间猜测重试、不重发消息、不写原生日志。来源：`worktree-2026-10-26`。 | `chat.codex-retry-status` |
| Codex 官方 App Server | 完整轮询确认后台终端仍在运行时续期，不重复通知界面。查询失败不续期，结束后恢复正常空闲回收（来源 `worktree-2026-12-27`）。桌面和服务器均由 Rust 后端通过标准输入输出直连官方 `codex app-server`。每个连接独占进程，使用原生模型、权限、流式消息、审批、目标和分叉协议。恢复先读取原线程的提供商，核对线程与提供商后才可继续。恢复失败保留原会话。核验成功后，同一 CLI、账号、配置及提供商的完整模型列表在后端复用 10 分钟。并发加载合并为一次，过期后优先显示一小时内的旧列表并后台刷新。每个会话独立选择模型和思考等级。托管版首次连接复用安装时验证的版本，其他路径仍执行版本检查。首次加载模型列表最多等 75 毫秒，剩余分页和未返回的目标转入后台，首条消息只发送一次（来源 `worktree-2026-12-14`）。未指定权限预设时沿用 Codex 配置。思考等级首字母大写（如 Xhigh），提交给 Codex 的值保持小写。原生轮次因额度耗尽等原因失败时，持久化结束状态并移出侧栏「运行中」，会话仍可继续（来源 `worktree-2026-12-18`）。来源 `worktree-2026-12-13`。 | `runtime.codex-app-server` |
| 统一插话策略 | `src/lib/steering-policy.ts` 统一 Codex、Pi、Claude Code、DeepSeek、ZCode 的独立开关、发送和队列动作，分别默认开启。确认原生通道后按发送快捷键或点闪电追加，菜单可排队。Claude ACP ≥ 0.65.0、DeepSeek ACP ≥ 0.15.0、ZCode ACP ≥ 0.105.0 且握手声明支持才开放。ZCode 仅追加纯文本，`queued` 由适配器接管，客户端不重发。Grok 和 Antigravity 默认排队。 | `chat.shared-native-steering` |
| Pi 原生插话 | `pi-acp@0.0.36` 要求 Pi ≥ 0.99.0。仅当运行中的适配器 ≥ 0.0.36 且声明 Steering 时开启原生通道。`feedback.pi_enabled` 独立默认开启，回复时按发送快捷键或点闪电使用 `_session/steering`，菜单可选加入队列。关闭、通道不可用或返回 `promptRequired` 时排队；投递不明时保留草稿。 | `chat.pi-native-steering` |
| Codex 原生插话 | `feedback.codex_enabled` 默认开启，独立于其他智能体。无论是否开启，回复时空输入框均显示「Codex 正在响应...」。回复中确认原生通道后，发送快捷键和闪电按钮使用 `turn/steer` 追加文字与附件，菜单可选择「加入队列」。回合刚结束或有权限待确认时转入队列。投递结果不明时保留草稿，不自动重发。 | `chat.codex-native-steering` |
| 实时反馈回执 | 运行中通过原生通道送达的补充指令在刷新、重连和跨端打开时按快照原位置恢复为用户消息，手机和 PC 均不显示「已收到」回执，旧快照也不例外。输入框上方只显示未读留言，回合结束后仍可重发。状态与留言摘要靠左显示在同一行，无底色和边框。悬停摘要可查看全文。 | `composer.feedback-receipt` |
| 排队发送 | Pi 等支持排队的会话在回复期间有可发送内容时，即使没有实时干预通道，也能点击停止按钮旁的上箭头加入队列，不打断当前回复。Codex 原生插话优先级不变。 | `composer.queued-message-card` |
| 排队消息恢复 | 已有会话将排队消息、附件、模式和顺序保存到工作区。刷新或手机重新进入后可继续发送。多个客户端同时就绪时，同一条消息只由一个客户端投递。发送结果待确认时保留原文，供核对和编辑。重新进入会话仍向服务端核对，空队列没变化时跳过重复写入。异常响应按递增间隔重试。 | `conversation.queued-task-retention` |
| 队列追加 | 统一策略中的五种智能体启用并确认原生通道时，「调整方向」直接追加到当前轮次。ZCode 带附件的消息只保留排队、编辑和删除，不提供插话或中断操作。其余智能体或未启用原生通道时沿用停止后优先发送。投递期间锁定队列操作。完整附件和队列持有的在途状态禁止降级为待读备注、重复发送或面板卸载丢失。 | `chat.claude-native-queued-steering` |
| 输入历史 | 文档整体首尾的 ↑/↓ 召回当前会话提示词；保留草稿徽标、附件、IME、菜单及队列编辑。 | `chat.sent-prompt-history` |
| 流式更新 | 按连接独立自适应刷新，断连丢弃旧增量、迁移前完成刷新；保留唤醒恢复、归属、实际到达时间及费用统计。 | `runtime.connection-streaming-cadence` |
| 运行时 | 私有短临时目录与 socket 路径限额、精确识别自带提问工具的一次授权、Grok 1.0.34。 | `runtime.upstream-socket-ask-20260919` |


### 自动化复用聊天与消息触发（2026-10-13）

自动化编辑器支持“每次新建会话”和“继续同一聊天”。复用限定于聊天目标，
通过持久化绑定恢复同一原生智能体会话；历史配置保持每次新建的默认行为。
“钉钉新消息”使用 `dws event +listen-im` 实时事件进程，可立即处理或从首条
待处理消息起按选定分钟数合并处理。无消息或聊天正忙时不创建运行记录。

消息在 SQLite inbox 按自动化、监听范围和稳定消息 ID 去重，并以事务认领到
运行记录；失败或中断批次不自动重放，避免重复业务操作。存在待处理消息时
不得更换监听范围或触发方式。订阅失败需要显式重新连接；关闭服务、禁用或
删除自动化时干净停止事件进程。监听依赖服务主机已安装并登录 `dws`，仅在
服务运行期间接收事件，不承诺停机期间的历史消息补齐。

契约：`automation-reuse-messages.contract.test.ts`、
`automation-reuse-messages.contract.rs`、`automation-chat-editor.contract.test.tsx`、
`automation-message-listener-ui.contract.test.tsx`；热点：`automation.reuse-message-listener`。

待办截止日期和优先级（`todos.deadlines-priority`）：新建与编辑均可选填截止日期、低/普通/高/紧急优先级，个人和团队同样支持。截止日期按查看者本地日历当天结束计算，已完成不标逾期。看板和列表支持今天到期、逾期、紧急筛选；已完成筛选先在宿主数据库执行再统计及分页，离线缓存不混用不同筛选条件。来源待办详情保持相同编辑及版本冲突规则。独立契约：`todo-schedule.contract.test.tsx`、`todo-schedule.contract.rs`。

待办创建确认（`todos.confirmed-compose`）：消息“一键添加待办”和整个对话的分享待办入口在当前对话上打开预填的创建弹窗，不跳转看板；用户可调整内容、标题、指定人、截止日期及优先级。整个对话入口先生成或复用所选范围的分享链接，并以“详情见对话：链接”（随界面语言翻译）预填待办内容；单条消息仍填入消息原文。仅点击保存后创建待办，取消不创建待办。分享失败或关闭后的迟到响应不会打开错误的创建弹窗。弹窗由工作区常驻组件承接，重复打开重新初始化草稿。独立契约：`todo-compose-confirmation.contract.test.tsx`、`todo-message-handoff.contract.test.tsx`。

待办对话分享弹窗限制网格与子项最小宽度，分享范围选项及底部按钮可换行，长文件名预览限制为两行；窄窗口与放大字号时保持纵向滚动且不产生横向裁切。单条消息入口直接预填原文，不进入对话分享范围选择。验证：`todo-share-options.contract.test.tsx`、`todo-compose-confirmation.contract.test.tsx`，并使用实际浏览器检查内容宽度和按钮可达性。

整段对话创建待办时，原标题默认带入待办标题，并在待办内容首行保留原标题，空行后附“详情见对话：分享链接”；使用打开分享窗口时固定的会话标题，切换会话不串标题。用户可修改或清空标题再保存；单条消息入口仍只预填消息原文。

普通新建对话、聊天及消息转新对话，不再复用带待办来源的草稿，避免将旧待办关联误带入普通会话。原待办草稿内容与来源继续保留；只有指定 `draftTabId` 的目录/聊天模式选择器才重定向同一草稿。取消创建待办不会写入会话关联，既有合法关联也不会被取消操作清除。回归契约：`todo-conversation-origin.contract.test.tsx`。

侧边栏待办分组标题旁支持直接新建独立会话草稿，沿用该待办下最近活跃关联会话的有效文件夹；无有效关联会话时必须先选择文件夹，确认后才创建草稿，取消不创建。选择不受侧边栏排序、已完成显示开关或当前焦点文件夹影响。任务正文与来源写入独立未发送草稿，首次发送后才保存会话及待办关联。

待办新会话首次创建数据库记录后，同时清理原草稿键的文本与富文本版本、内存缓存和待落盘内容；包括异步创建完成时原面板已卸载的情况。输入框草稿键切换时取消旧键的延迟保存，避免旧草稿清理后又被计时器写回。其他未发送草稿和已保存对话的来源关联保留。独立契约：`todo-conversation-origin.contract.test.tsx`、`composer-focus-draft.contract.test.tsx`。

手机待办验收：触屏或粗指针设备无需悬停即可看到用户消息的“添加到待办”、回复操作行及待办分组的“＋”（含横屏宽度）；历史回复为操作行保留高度，避免被后续虚拟列表条目遮挡。桌面鼠标继续悬停显示。独立契约：`message-action-hover.contract.test.tsx`。

手机对话适配：用户消息的复制、转新对话及图片下载按钮在触屏上直接显示；回复操作行可换行并占据实际高度。工作区与通用弹窗跟随 VisualViewport 的键盘可视高度和偏移，关闭键盘恢复原布局；双指缩放和已处理键盘的原生壳不重复调整。保留移动端隐藏消息编辑与会话内搜索的既定规则。契约：`mobile-conversation-layout.contract.test.tsx`、`mobile-chat-viewport.contract.test.tsx`。

待办创建信息（`todos.creation-metadata`）：看板卡片、列表及看板/来源详情均展示创建人和创建时间；创建人与指定人独立匹配，成员资料缺失时显示创建人 ID。时间按界面语言与查看者时区显示。独立契约：`todo-creation-metadata.contract.test.tsx`。

待办 Codex 会话迁移（`todos.codex-session-import`）：从对话菜单点击“添加到待办”即分享全部轮次、图片和附件，并把链接填入待办草稿。单独打开“分享会话”时仍可选轮次。分享完整 Codex 对话时，待办编辑器提供默认关闭的成员导入选项。完整工具调用、思考及原生恢复记录保存在团队宿主，使用成员凭据读取，不进入公开分享快照。接收方在待办卡片、看板详情或来源详情点击“导入并继续”，选择本机项目后以新 UUID 保存到当前 Codex 配置的会话目录，并自动关联指定来源待办；同一待办与目录重复导入打开已有会话。只映射执行目录及身份，不替换消息正文内的路径，不迁移项目文件、凭据配置或正在运行的命令。迁移前会展开 fork/revert 引用历史，缺少依赖时拒绝导出；旧待办及未勾选的分享保持只读查看。契约：`todo-codex-import.contract.rs`、`todo-codex-import.contract.test.tsx`。

2026-10-19 修正 Codex 待办导入的分享入口：普通“分享对话”和“添加到待办”均展示完整会话导入选项；生成公开分享链接后仍可勾选并创建带恢复数据的待办。公开链接仍只返回阅读快照，原有仅包含快照的待办需重新从源会话创建。集成验证覆盖普通分享直接创建待办及先生成链接后创建待办两条路径。

2026-10-19 分享页默认突出每轮用户提问和最后一条助手正文，较早的助手过程片段及明确的工作预告收进默认关闭的“过程说明”，展开后可阅读原文。旧快照没有消息阶段信息，采用消息边界兼容整理，不删除原文；图片继续直接展示。开头完整的 AGENTS 指令及环境包络默认折叠为会话信息，混合消息中的实际提问保持可见，不匹配未闭合标记或正文内普通提及。公开接口既有的思考/工具过滤和私有原生导入数据隔离继续生效。独立契约：`conversation-share-content.contract.test.tsx`。

发布会话时自动保存所分享轮次中 Markdown 引用的工作区文件、上传附件及 Codex 附件目录内的文件。重复引用共用一份副本。每次分享为引用文件预留 100 MB 原始数据；发布结果列出缺失、超限或无法读取的文件名。访客可放大图片，预览文本、PDF 和常用音视频，或下载原文件。刷新分享后原链接展示新快照。契约见 `conversation-share-content.contract.rs`，热点为 `conversations.read-only-sharing`。



2026-10-20 待办 MCP（`todos.mcp-operations`）：`maxcode-mcp` 新增独立 `todos` 工具组，MaxCode 管理且支持 MCP 的会话默认注入，不依赖多智能体委托或执行任务创建开关。提供范围列表、分页搜索、详情、创建、部分更新、领取、释放、完成、重开、删除及关联/取消关联当前会话。创建及搜索未指定范围时沿用当前个人/团队选择，显式范围覆盖但不改变界面选中项；创建必须携带 UUID `operation_id`，重试复用同一值；编辑和状态变更使用当前 `revision` 防止覆盖他人更新。远程团队通过成员凭据和新增 `team_todo_create` 接口创建，宿主需要升级到支持该接口的版本。会话 ID 仅由启动令牌解析。“把当前对话添加到待办”使用 `create_todo_from_conversation`，复用界面分享流程生成净化快照与 `source_url`，不导出原生 Codex 会话；`link_todo_to_conversation` 仅供显式本地关联，不可替代对话分享。团队缺失、离线或分享地址未配置时报错，不回退到个人或普通待办。待办变更通知可见看板刷新，保留五秒轮询恢复机制。新增工具需重启已有智能体会话并使用更新后的后端和 `maxcode-mcp` 二进制。契约：`todo-mcp.contract.rs`、`todo-mcp.contract.test.tsx`。


## 2026-10-26 选择性上游吸收

评审和滚动复现记录见 [upstream-review-20261026.md](./upstream-review-20261026.md)。
流式解析使用有界/弱引用缓存，保留现有消息语义；Grok 自定义模型可配置思考
等级且保留手写配置；ZCode 支持协商图片/资源、按提示累计统计和取消尾部保留。
聊天记录的滚动区域禁止纵向越界回弹。空闲会话重新测量消息时，只在已到达底部的情况下重新贴底，防止接近底部时突然跳动。
保护项：`runtime.streaming-parse-cache-20261026`、`chat.streaming-scroll-interaction`、
`agents.grok-reasoning-levels`、`agents.zcode-upstream-20261020`。


### 宿主统一侧栏偏好

侧栏导航入口显隐、分区顺序、会话排序和筛选等显式配置，
由 `workspace-preferences-store.ts` 统一读写宿主 `app_metadata`。
桌面端和连接同一后端的 Web 客户端共享这份设置，通过
`workspace-preferences://changed` 广播和重连补拉保持同步。
每个设置独立保存，不用整份旧快照覆盖其他客户端的修改。

左右侧栏开关和宽度、分区/文件夹/文件夹组/待办组/子会话展开状态属于本地界面记忆，
只写当前客户端 `localStorage`，不参与宿主同步或 Electron 旧配置迁移。
打开文件树、显示详情、聊天模式自动隐藏及拖动宽度均不会改变其他端。
手机及主指针为触屏的左侧栏默认收起，手动开合和导航收起仅影响当前页面；
切回鼠标/触控板的 PC 布局时恢复当前客户端保存的开合状态。
已存在的宿主布局旧值不再读取，不作为新客户端本地布局的默认来源。

首次升级仅 Electron 将仍需共享的旧 `localStorage` 设置按键迁移，使用原子仅插入操作，
已有后端值优先；成功后清理对应旧键，失败保留以便重试。
Web 不导入浏览器旧值。共享配置属于宿主工作区，并非按浏览器或账号隔离。

Codex 目标自动续跑（`chat.codex-goal-continuation`）：后台自主启动的目标轮次没有
`session/prompt` 响应，使用适配器 `_meta.codex.threadStatus` 的 active/idle
边界补齐运行状态，先通知前端进入运行态，再转发流式内容，结束时归档该轮。
暂停、清除、取消及新用户提示会收尾自主轮次，并在关闭交互卡片前清理待答问题和审批等待；仅历史目标 active 快照不启动动画。
目标卡片底部显示运行指示，避免长目标滚动到底部时误认为中断。
契约：`codex-goal-continuation.contract.rs`、`codex-goal-continuation.contract.test.tsx`。

### 发送消息落位（2026-10-28）

`chat.send-landing`：刚发送的用户气泡直接显示，移除气泡自身的缩放、位移与透明度动效，仅保留内容区平滑滚动；输入框收起延长为 320ms，发送滚动使用一次连续跟随。历史消息不重播。契约覆盖气泡静态显示、发送确认、历史静态及输入框高度变化。

气泡成形不叠加首条消息触发的整区淡入：内容区就绪跟随历史加载完成，而不是等到第一条消息出现。

发送滚动修正：显式发送、正文尺寸变化和视口尺寸变化在发送后的短暂窗口内共用平滑弹簧（stiffness 0.04、damping 0.7、mass 1.2），避免瞬间贴底覆盖动画；历史定位保持即时。

### 流式输出平滑跟随（2026-10-28）

`chat.streaming-scroll`：生成期间正文换行与视口高度变化共用滚动弹簧（stiffness 0.04、damping 0.7、mass 1.2），消除逐行即时贴底；触屏设备的键盘改变屏幕可视高度时，已贴底的消息列表在同一帧对齐输入框；只跟随已在底部的用户，手动上翻历史不拉回。发送和生成状态切换时连续监听视口高度，回复结束时统计栏收起引发的浏览器滚动位置调整不会中断跟随。历史首次定位、后台视图保持即时，发送滚动参数独立保留。回归契约：`conversation-entry-mount.contract.test.tsx`。

### 工具摘要出现过渡（2026-10-28）

`chat.activity-reveal`：只有生成期间新插入的工具摘要（含等待后收到的首条）在 320ms 内展开高度，不改变文字透明度；计数更新不重播。虚拟列表重新显示已有摘要时，即使该轮仍在执行，也直接按完整高度显示，避免滚回底部后消息反复上下抖动。点击或键盘操作立即结束过渡。契约：`activity-reveal.contract.test.tsx`。

### 首条响应等待反馈（2026-10-29）

`chat.thinking-working-handoff` 在首条内容到达前显示本地化“处理中...”和扫光动画。空内容阶段隐藏秒数和箭头，折叠按钮禁用，横线透明并保留占位。收到内容后，原状态节点切换为“正在工作中...”，停止扫光并恢复横线。即使两种状态的译文相同，扫光也会停止。契约见 `thinking-working-handoff.contract.test.tsx`。

### 等待提示扫光与静态计数摘要（2026-12-13）

`chat.live-activity-label-motion` 仅在“处理中...”上播放 1.8 秒循环扫光。扫光不改变透明度和布局，隐藏视图时暂停，强制颜色模式下关闭。待确认、正在工作、已完成和历史标题保持静态。

扫光中心沿用原 Shimmer 的主题背景色，覆盖 35%–65% 的渐变范围。不得替换为前景色，以免浅色主题仅剩灰黑变化。

命令、搜索、思考等计数摘要始终静态显示，包括回复末尾和正在执行的工具组。数字实时更新，点击仍可展开详情。契约见 `live-activity-label-motion.contract.test.tsx`。

### 新对话欢迎语打字机（2026-10-30）

`chat.welcome-typewriter`：欢迎语首次挂载后延迟 40ms，按完整字素依次显示，中文每字间隔 45ms，长译文的显示间隔总时长最多 900ms。提前保留完整文字布局，避免居中位置随文字增长移动。读屏读取完整标题；普通重渲染不重播。

2026-11-02 待办对话来源地址修正（`todos.canonical-conversation-reference`）：对话待办保留对话创建人生成的分享 URL，创建弹窗以独立字段传递，团队宿主不再替换为自己的域名。MCP 创建对话待办先在创建人的实例发布分享，再传给团队；团队范围未配置创建人的公网分享地址时明确报错。原生 Codex 导入数据仍由团队宿主保存。历史待办若正文保留生成的原始分享引用，展示、来源按钮和插入草稿均优先使用该引用，不修改存储正文；无法从现有数据恢复的原始链接不猜测。契约：`todo-conversation-reference.contract.test.ts`、`todo-mcp.contract.rs`。

2026-11-09：选择性吸收上游后台任务保活、DeepSeek v4 工具结果与缓存写入统计、
Grok npm 12 安装和卸载识别、Claude ACP 0.101.0 空闲压缩、Office 本轮写入
预览及时间戳容差，并更新 Grok 1.0.77 / ZCode 0.82.1。来源、权限模式评审与
验证记录见 [本轮记录](upstream-review-20261109.md)。

## 菜单与分段控件的间距规范

以默认字号下的像素值说明 Tailwind 间距。缩放时跟随当前区域的 `--spacing`，不锁定像素。

| 间距 | 用途 |
| --- | --- |
| 2px | 紧凑分段控件的留白、标题与紧邻的补充说明 |
| 4px | 普通菜单和分段控件四边的留白 |
| 6px | 带边框的选择菜单留白、紧密关联的图标与文字 |
| 8px | 色板菜单的留白、普通菜单图标与文字、同组控件 |
| 12px / 16px | 紧凑面板与常规面板的内边距 |
| 24px / 32px | 内容区分组与大模块间隔 |

每层容器只由一个位置提供四边留白。滚动列表由视口或列表负责，分组不再叠加。
使用 `ui-menu-frame`、`ui-selector-frame` 或 `ui-tabs-frame` 声明局部尺寸。
外框用 `rounded-(--frame-radius)`，内边距用 `p-(--frame-inset)`，贴边高亮用
`rounded-(--frame-inner)`。外描边不占布局空间，实际边框计入圆角。
文字按钮自身可以保留更宽的横向留白，远离容器边缘的独立按钮和圆形控件保留自身形状。

## 控件尺寸规范

按钮、单行输入框、组合输入框和选择器共用 [尺寸表](../../src/components/ui/control-size.ts)。
以下为默认缩放下的像素值。同一行的控件选用同一档，图标按钮的宽高相等。

| 档位 | 桌面高度 | 窄屏或主指针为触屏 | 默认图标 |
| --- | --- | --- | --- |
| XS | 24 | 24 | 12 |
| SM | 28 | 32 | 14 |
| MD（默认） | 32 | 36 | 16 |
| LG | 40 | 40 | 18 |

`Button` 和 `SelectTrigger` 使用 `size`，中档沿用 `default`。图标按钮用 `icon-xs`、`icon-sm`、`icon`、`icon-lg`。
`Input`、`InputGroup`、`ComboboxInput` 使用 `controlSize`，保留原生输入框 `size` 的字符宽度语义。
组合框内的独立按钮按自己的档位显示。多行编辑、独立触控按钮及显式设置的尺寸仍按各自布局处理。
