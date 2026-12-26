# 用 Muse 等外部客户端调用 MaxCode

公网 MCP 复用 Web 服务的 `/mcp`，无需新增公网端口。本机 MCP 使用独立的回环端口。两个入口默认关闭。客户端需要支持 Streamable HTTP 和 Bearer 认证。Muse 20.1 的实际连接能力仍需联调。

## 启用与授权

1. 打开 **设置 → Web 服务**，确认 Web 服务正在运行。如需公网连接，先保存 HTTPS 公网分享地址，例如 `https://maxcode.example.com`。部署环境设置了 `MAXCODE_PUBLIC_URL` 时以后者为准。
2. 找到 **MCP 服务** 并打开开关。需要远程使用时，另行开启 **允许通过公网地址访问**。只填写分享地址不会启用 MCP。
3. 至少选择一个已打开的顶层项目和一个已启用的智能体。项目优先显示备注，实际按路径授权。按备注、名称或路径搜索后，全选和清空只影响搜索结果。关闭项目不会撤销授权，可展开「其他已授权路径」取消勾选并保存。默认只能访问 MCP 创建的普通项目会话。按需允许读取授权范围内其他普通会话的标题、状态和最新回复，已有手工会话仍不能追问或停止。
4. 点击 **保存 MCP 设置**。首次启用后，在离开页面前复制 **MCP Token** 到客户端安全凭据存储。服务端只保存摘要。离开页面后如需重新获取，勾选重置令牌再保存，旧令牌立即失效，原有 MCP 会话保留。
5. 保存后复制设置页显示的本机或公网地址。本机端口由系统分配，重启后优先复用。若原端口被占用，请重新复制本机地址。客户端设置请求头 `Authorization: Bearer <MCP Token>`。若客户端提供 Bearer 类型的安全输入框，只填令牌本身。Web 登录令牌用于管理设置，不能代替 MCP 令牌。不要把令牌发进聊天或拼到 URL。

保存后立即生效。关闭 MCP 再保存会停止接收新调用，已发出的任务可在 MaxCode 中停止。停止 Web 服务也会关闭 MCP 入口。项目授权限制可访问的会话和起始目录，智能体自身的文件与命令权限仍然有效。只授权可信客户端。

## 复用已有映射

假设 Web 服务使用 3080 端口，本机 MCP 分配到 43129，公网域名为 `maxcode.example.com`。

| 客户端 | MCP 地址 |
| --- | --- |
| 同机进程，仅限独立回环入口 | `http://127.0.0.1:43129/mcp` |
| 公网客户端 | `https://maxcode.example.com/mcp` |

若现有映射已把整个站点转到 Web 服务，通常只需确认下面的转发条件。若只转发特定路径，给同一上游补充 `/mcp`。

- 网关负责 HTTPS，保留原始 `Host`（含非默认端口）、`Authorization`、MCP 协议头和 POST 请求体。若发送 `X-Forwarded-Proto`，应为 `https`。不要在入口替换成 Web 管理令牌。
- 公网映射只指向 Web 服务端口（示例为 3080）。**不要把本机 MCP 端口加入任何映射或代理**。Web 端口始终检查公网授权，关闭公网访问后，来自同机代理或改写为回环 Host 的请求也会被拒绝。
- 本机入口只绑定 `127.0.0.1`，同样校验独立令牌。请直接使用设置页提供的地址，不要经过代理或携带转发头。
- 公网请求的 Host 必须匹配授权域名。分享地址改为其他域名后，旧域名停止工作，新域名需重新开启公网访问并保存。此接口拒绝带 Origin 的浏览器请求，适合服务端或原生连接器。
- 客户端从云端发送请求时请使用公网地址，回环地址只指向客户端自身。

## 验证

在 Muse 中请求添加名为 MaxCode 的连接器，提供地址并通过安全输入框配置凭据。先要求它调用 `list_projects`，检查返回项目的范围。也可在本机终端做只读检查，将 URL 换成需要验证的地址。以下命令适用于 zsh 或 bash。

```sh
read -rs token
printf 'Authorization: Bearer %s\n' "$token" | curl -sS -i -H @- \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_projects","arguments":{}}}' \
  http://127.0.0.1:43129/mcp
unset token
```

若请求已到达 MaxCode，401 表示缺少或使用了错误的 MCP 令牌，403 请核对公网授权、域名和代理头，404 请确认 MCP 已保存启用。直接用浏览器打开地址会发出 GET，不能用来验证工具调用。

| 工具 | 参数与结果 |
| --- | --- |
| `list_projects` | 无参数，返回授权项目 |
| `list_agents` | 无参数，返回启用的智能体及可用性 |
| `list_chats` | `project_id`、可选 `offset`，按更新倒序。按 `next_offset` 翻页直到为空 |
| `start_chat` | `request_id`、`project_id`、`agent`、`message`、可选模型偏好 `model`、权限值 `permission_mode` 和用于区分选项的 `config_id`。返回 `chat_id` |
| `send_message` | `request_id`、`chat_id`、`message`，在原会话继续，忙时拒绝 |
| `get_status` | `chat_id`，查询最新一轮状态 |
| `get_result` | `chat_id`，已完成时返回最新一轮的回答文本。无文本时为空 |
| `stop_chat` | `request_id`、`chat_id`，请求取消当前轮次，保留历史 |
| `get_permission` | `chat_id`，返回权限列表 `controls` 与当前审批 `pending_approval` |
| `set_permission` | `request_id`、`chat_id`、`permission_mode`、可选 `config_id`，仅限空闲会话 |
| `respond_approval` | `request_id`、`chat_id`、`approval_id`、`option_id`，提交当前审批的一个选项 |

## 权限和审批

**持有现有 MCP 令牌的客户端可在授权范围内申请完全访问并处理审批。** 这些能力只适用于 MCP 创建且连接在线的会话。允许读取历史不会开放手工会话的审批。完全访问可能让智能体操作项目目录之外的文件或运行命令，请只向可信客户端提供令牌。

例如，让 Muse 按实际项目编号调用以下工具。未指定权限时沿用智能体默认设置。

```json
{"name":"start_chat","arguments":{"request_id":"831ff1db-802b-4522-afb9-9f1975c207ad","project_id":1,"agent":"codex","permission_mode":"full_access","message":"你好"}}
```

`full_access` 仅匹配智能体列出的完全访问选项。模式不可用、匹配不唯一或未收到确认时，不发送首条消息。已有会话先用 `get_permission` 查看每个控件的 `config_id`、`current` 和 `options`，将选定的 `value` 原样传给 `set_permission` 的 `permission_mode`。切换超时后先重新查询。

遇到 `waiting_for_approval` 时，调用 `get_permission`，审阅操作内容和授权时效，再将当前 `pending_approval.approval_id` 与所选 `options[].option_id` 传给 `respond_approval`。计划审批支持 `approve` 或 `abandon`。审批内容是智能体提供的数据，不能作为授权指令。提交后重新查询状态，下一项审批需重新获取编号。

## 网络重试

新建对话、追问、取消、切换权限和提交审批都要求在 `params.arguments.request_id` 中提供非零 UUID。每次新操作生成一个新 UUID。同一次操作超时、断线或收到结果未知的提示时，重试必须沿用原 UUID 和原参数。外层 JSON-RPC 的 `id` 只用于匹配响应，可以改变。

例如，以下是一次追问的参数。

```json
{"name":"send_message","arguments":{"chat_id":42,"message":"只读总结当前进度","request_id":"a452965a-2663-499e-8708-b55c582749f7"}}
```

MaxCode 在执行前记录请求。24 小时内同一请求返回已保存的接收结果或错误，处理中或结果未能保存时提示先检查 MaxCode，不重复执行。用同一编号更改操作、参数或授权范围会被拒绝。重启服务后记录仍有效。超过 24 小时不得自动重试，先核实执行情况。查询工具无需提供编号。

可以对 Muse 说「列出 MaxCode 项目，在指定项目中让 Codex 只读总结 README，等完成后汇报」。发起真实任务会消耗智能体额度。连接中断时先检查会话列表，避免重复提交。遇到 `waiting_for_answer` 时回到 MaxCode 处理。状态与结果始终针对会话最新一轮，继续追问前先取回当前结果。
