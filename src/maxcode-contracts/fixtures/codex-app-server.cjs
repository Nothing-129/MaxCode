#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- standalone CommonJS CLI fixture */
// A deterministic Codex App Server peer. Never runs a shell, model or tool.
if (process.argv[2] === "--version") {
  console.log("codex-cli 0.177.1")
  process.exit(0)
}
if (process.argv[2] === "app-server" && process.argv[3] === "--help") {
  console.log("codex app-server --listen stdio://")
  process.exit(0)
}

const fs = require("node:fs")
const readline = require("node:readline")
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n")
const log = (message) =>
  fs.appendFileSync("wire.jsonl", JSON.stringify(message) + "\n")
log({ argv: process.argv.slice(2) })
let threadId = "parent"
let turnId
let sequence = 0
let terminal
let objective
let delayedSample
let lateCatalog
let lateGoal
let cancelAck
let provider = process.env.MAXCODE_TEST_CODEX_PROVIDER || "original"
let initialized = false
const notify = (method, params) =>
  send({ method, params: { threadId, ...params } })
const event = (method, fields) => notify(method, { turnId, ...fields })
const completed = (status = "completed", error = null) =>
  notify("turn/completed", { turn: { id: turnId, status, error } })
const item = (type, id, fields) =>
  event("item/completed", { item: { type, id, ...fields } })
const started = () => {
  turnId = "t-" + ++sequence
  const turn = { id: turnId, status: "inProgress" }
  notify("turn/started", { turn })
  return { turn }
}
function thread() {
  return {
    thread: { id: threadId, modelProvider: provider },
    modelProvider: provider,
    model: "one",
    sandbox: { type: "readOnly" },
    approvalPolicy: "on-request",
    reasoningEffort: "medium",
  }
}
function model(id) {
  return {
    id,
    model: id,
    displayName: id,
    supportedReasoningEfforts: [
      { reasoningEffort: "medium" },
      { reasoningEffort: "high" },
    ],
    defaultReasoningEffort: "medium",
    serviceTiers: [{ id: "priority" }],
  }
}
function approval(id, method, fields) {
  send({ id, method, params: { threadId, turnId, itemId: "cmd", ...fields } })
}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line)
  log(message)
  const { method, id, params } = message
  const ok = (result = {}) => send({ id, result })
  const fail = (message, code = -32602) =>
    send({ id, error: { code, message } })
  if (!method) {
    if (id === "permission" || id === "question" || id === "edit") completed()
    return
  }
  if (method === "initialize") return ok({ userAgent: "codex-cli/test" })
  if (method === "initialized") {
    initialized = true
    return
  }
  if (!initialized) return fail("missing initialized")
  if (cancelAck && (method === "turn/start" || method === "thread/fork")) {
    // Both replies race the foreground acknowledgement. Neither can become
    // the new turn's answer or break its RPC.
    send({ id: cancelAck, result: {} })
    send(delayedSample)
    cancelAck = delayedSample = undefined
  }
  switch (method) {
    case "thread/start":
      return ok(thread())
    case "thread/read":
      threadId = params.threadId
      if (threadId === "other-provider" || threadId === "slow-catalog")
        provider = "other"
      if (threadId === "missing") return fail("no rollout found")
      return ok(thread())
    case "thread/resume":
      if (threadId === "wrong-provider") provider = "wrong"
      if (threadId === "wrong-id") threadId = "new"
      return ok(thread())
    case "model/list":
      if (threadId === "broken-page" && params.cursor) return fail("offline")
      if (threadId === "slow-catalog" && !params.cursor) {
        lateCatalog = () => ok({ data: [model("one")], nextCursor: "p2" })
        return
      }
      return ok(
        params.cursor
          ? { data: [model("two")] }
          : { data: [model("one")], nextCursor: "p2" }
      )
    case "thread/settings/update":
      return ok()
    case "turn/start": {
      // A slow optional reply can arrive ahead of the first turn ack.
      lateCatalog?.()
      lateGoal?.()
      lateCatalog = lateGoal = undefined
      const text = params.input[0].text
      if (text === "rejected") return fail("Test rejection")
      if (text === "malformed") return ok({})
      // Notifications and server requests may precede the client acknowledgement.
      const turn = started()
      if (text === "approve") {
        approval(id, "item/commandExecution/requestApproval", {
          command: "example",
          availableDecisions: ["accept", "decline"],
        })
        approval("old", "item/fileChange/requestApproval", { reason: "stale" })
        approval("permission", "item/permissions/requestApproval", {
          reason: "Sync files",
          permissions: {
            network: { enabled: true },
            fileSystem: {
              read: ["/workspace"],
              entries: [
                { access: "write", path: { type: "path", path: "/output" } },
              ],
            },
          },
        })
        notify("serverRequest/resolved", { requestId: "old" })
        return ok(turn)
      }
      ok(turn)
      if (text === "background") {
        terminal = {
          itemId: "shell",
          processId: "proc-18",
          command: "dev server",
        }
        event("item/started", {
          item: { type: "commandExecution", id: terminal.itemId, ...terminal },
        })
        return completed()
      }
      if (text === "hold")
        return event("item/agentMessage/delta", {
          itemId: "m",
          delta: "waiting",
        })
      if (text === "crash") return process.exit(1)
      if (text === "failed")
        return completed("failed", {
          message: "Invalid login",
          codexErrorInfo: "unauthorized",
        })
      if (text === "question")
        return approval("question", "item/tool/requestUserInput", {
          questions: [
            { id: "a", header: "Name", question: "Who?", options: null },
          ],
        })
      if (text === "edit") {
        event("item/started", {
          item: {
            id: "cmd",
            type: "fileChange",
            changes: [{ kind: { type: "add" }, path: "a.txt", diff: "ok" }],
          },
        })
        return approval("edit", "item/fileChange/requestApproval", {
          reason: "write file",
        })
      }
      if (text === "plan") {
        item("plan", "plan", { text: "Proposed plan" })
        return completed()
      }
      event("item/agentMessage/delta", {
        threadId: "foreign",
        itemId: "m",
        delta: "foreign",
      })
      event("item/agentMessage/delta", {
        turnId: "other",
        itemId: "m",
        delta: "stale",
      })
      event("item/reasoning/summaryTextDelta", {
        itemId: "thinking",
        delta: "think",
      })
      item("reasoning", "thinking", { summary: ["think"] })
      event("turn/plan/updated", {
        plan: [{ step: "edit", status: "inProgress" }],
      })
      event("item/started", {
        item: { type: "commandExecution", id: "cmd", command: "example" },
      })
      event("item/commandExecution/outputDelta", {
        itemId: "cmd",
        delta: "log",
      })
      item("commandExecution", "cmd", {
        command: "example",
        status: "completed",
        aggregatedOutput: "logs",
      })
      item("fileChange", "file", {
        changes: [{ kind: { type: "add" }, path: "a.txt", diff: "ok" }],
      })
      item("commandExecution", "search", {
        command: "rg missing",
        commandActions: [{ type: "search", query: "missing", path: "." }],
        status: "failed",
        exitCode: 1,
        aggregatedOutput: "",
      })
      item("mcpToolCall", "mcp", {
        server: "maxcode-mcp",
        tool: "get_delegation_status",
        arguments: { task_id: "example" },
        result: {
          content: [
            { type: "text", text: "Done" },
            { type: "image", data: "YWJj", mimeType: "image/png" },
          ],
        },
      })
      for (const kind of ["started", "interacted", "completed"]) {
        item("subAgentActivity", "child-" + kind, {
          agentThreadId: "agent-1",
          agentPath: "/main/reviewer",
          kind,
        })
      }
      event("thread/tokenUsage/updated", {
        tokenUsage: { last: { totalTokens: 25 }, modelContextWindow: 100 },
      })
      event("item/agentMessage/delta", { itemId: "m", delta: "你好" })
      item("agentMessage", "m", { text: "你好!" })
      item("agentMessage", "m", { text: "你好!" })
      item("agentMessage", "m2", { text: " done" })
      completed()
      return
    }
    case "turn/interrupt":
      ok()
      return completed("interrupted")
    case "turn/steer":
      if (params.input[0].text === "stale") return fail("No active turn")
      if (params.input[0].text === "unknown") return fail("Other error")
      return ok({ turnId })
    case "thread/turns/list":
      return ok({
        data: [
          {
            id: "split-point",
            items: [
              { type: "agentMessage", text: "hello" },
              { type: "agentMessage", text: " world" },
            ],
          },
        ],
      })
    case "thread/fork":
      threadId = "child"
      return ok(thread())
    case "thread/unsubscribe":
      return ok({ status: "unsubscribed" })
    case "thread/goal/get":
      if (threadId === "slow-goal") {
        lateGoal = () =>
          ok({ goal: { objective: "remember", status: "active" } })
        return
      }
      return ok({ goal: objective ? { objective, status: "paused" } : null })
    case "thread/goal/set": {
      objective = params.objective || objective
      const goal = { objective, status: params.status }
      ok({ goal })
      notify("thread/goal/updated", { goal })
      if (params.status === "active") {
        started()
        item("agentMessage", "goal-reply", { text: "working on goal" })
        completed()
      }
      return
    }
    case "thread/goal/clear":
      objective = null
      ok({ cleared: true })
      return notify("thread/goal/cleared", {})
    case "review/start":
    case "thread/compact/start": {
      const turn = started()
      ok(method === "review/start" ? turn : {})
      item("contextCompaction", "compact", {})
      return completed()
    }
    case "thread/prediction/request": {
      if (threadId === "transient-suggestions" && sequence === 1) {
        fail("model unavailable")
        return notify("thread/name/updated", { threadName: "sample settled" })
      }
      if (["native-suggestions", "transient-suggestions"].includes(threadId)) {
        notify("thread/prediction/updated", {
          sourceTurnId: params.sourceTurnId,
          result: { type: "completed", text: "native next" },
        })
        return ok()
      }
      // The real 0.177.1 CLI advertises this method but rejects it.
      return fail(method + " is not implemented yet", -32601)
    }
    case "thread/sample": {
      if (params.expectedTurnId !== turnId) return fail("wrong turn")
      const result = {
        responseId: "sample",
        sourceTurnId: turnId,
        text: "next",
      }
      if (threadId === "no-suggestions") {
        fail("unknown method", -32601)
        return notify("thread/name/updated", { threadName: "sample settled" })
      }
      if (
        ["slow-suggestions", "expired-suggestions"].includes(threadId) &&
        sequence === 1
      ) {
        delayedSample = { id, result: { ...result, text: "stale" } }
        return notify("thread/name/updated", { threadName: "sample started" })
      }
      if (threadId === "invalid-suggestions") {
        if (sequence === 1) fail("temporarily unavailable")
        else if (sequence === 2) ok({ ...result, sourceTurnId: "stale" })
        else if (sequence === 3) ok({ ...result, text: null })
        else if (sequence === 4) ok({ ...result, text: "NONE" })
        else if (sequence === 5) ok({ ...result, text: "two\nlines" })
        else if (sequence === 6) ok({ ...result, text: "字".repeat(257) })
        else if (sequence === 7) ok({ ...result, text: "    " })
        else ok({ ...result, text: "  再跑一次测试  " })
        return notify("thread/name/updated", { threadName: "sample settled" })
      }
      return ok(result)
    }
    case "thread/sample/cancel":
      if (delayedSample && params.requestId === delayedSample.id) {
        if (threadId === "expired-suggestions") {
          send(delayedSample)
          ok()
          return notify("thread/name/updated", {
            threadName: "sample cancelled",
          })
        }
        cancelAck = id
        return
      }
      return ok()
    case "thread/backgroundTerminals/list":
      return ok({ data: terminal ? [terminal] : [] })
    case "thread/backgroundTerminals/terminate":
      if (params.processId !== terminal?.processId)
        return fail("Unknown terminal")
      terminal = null
      return ok({ terminated: true })
    default:
      return fail("Unexpected " + method)
  }
})
