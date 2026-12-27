import { readFileSync } from "node:fs"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { acpPrompt } from "@/lib/api"
import { ConversationMessageQueue } from "@/lib/conversation-message-queue"
import {
  getTimelineTurns,
  resetConversationRuntimeStore,
  useConversationRuntimeStore,
} from "@/stores/conversation-runtime-store"
import type { DbConversationDetail, MessageTurn } from "@/lib/types"
import { TurnBusyError } from "@/lib/turn-busy"

const call = vi.hoisted(() => vi.fn())
vi.mock("@/lib/transport", () => ({ getTransport: () => ({ call }) }))
beforeEach(() => call.mockReset())
const send = () =>
  acpPrompt("session", [{ type: "text", text: "go" }], 3, 8, "stable", "ticket")

it("sends a ready message directly without saving an uploaded image again", async () => {
  const panel = readFileSync(
    "src/components/conversations/conversation-detail-panel.tsx",
    "utf8"
  )
  const send = panel.slice(
    panel.indexOf("const handleSend = useCallback("),
    panel.indexOf("// Keep the auto-send timer")
  )
  expect(send).toContain("shouldQueueDirectSend(false, mqGetQueueLength())")
  expect(send.slice(0, send.indexOf("const releaseClaim ="))).not.toContain(
    "mqEnqueue("
  )
  expect(send).toContain("queueAttempt: queueItem?.attempt")
  const image = {
    type: "image" as const,
    uri: "file:///uploads/shot.png",
    mime_type: "image/png",
    data: "YWJj",
  }
  call.mockResolvedValueOnce(null)
  await acpPrompt("session", [image], 3, 8, "direct")
  expect(call).toHaveBeenCalledOnce()
  expect(call).toHaveBeenCalledWith("acp_prompt", {
    connectionId: "session",
    conversationId: 8,
    folderId: 3,
    clientMessageId: "direct",
    blocks: [{ ...image, data: "" }],
  })
  expect(image.data).toBe("YWJj")
})

it("checks a lost direct reply by ID and never auto-sends an uncertain draft", async () => {
  const queue = new ConversationMessageQueue(null, 8)
  const text = "check delivery"
  const draft = { displayText: text, blocks: [{ type: "text" as const, text }] }
  const id = "direct"
  call.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(false)
  await expect(acpPrompt("session", draft.blocks, 3, 8, id)).rejects.toThrow(
    "timeout"
  )
  expect(call.mock.calls[1][1]).toEqual({
    conversationId: 8,
    clientMessageId: id,
  })
  call.mockImplementationOnce(async (_, { operation }) => ({
    applied: true,
    items: [operation.item],
  }))
  queue.enqueue(draft, null, { id, flushBlocked: true })
  await Promise.resolve()
  expect(queue.getSnapshot().ready).toBe(true)
  expect(queue.getSnapshot().queue).toEqual([
    { id, draft, modeId: null, flushBlocked: true },
  ])
  expect(queue.peekSendable()).toBeUndefined()
  expect(call.mock.calls.map(([name]) => name)).toEqual([
    "acp_prompt",
    "chat_receipt",
    "conversation_message_queue",
  ])
})

it("binds an empty new conversation without an extra pre-send queue request", async () => {
  const queue = new ConversationMessageQueue(null, null)
  expect(await queue.bind(18)).toBe(true)
  expect(queue.getSnapshot().saveStatus).toBeNull()
  expect(call).not.toHaveBeenCalled()
  call.mockResolvedValueOnce({ items: [], applied: false })
  queue.refresh()
  await Promise.resolve()
  expect(queue.getSnapshot().ready).toBe(true)
  expect(call).toHaveBeenCalledOnce()
})

it("checks the durable receipt after a lost response without sending twice", async () => {
  call
    .mockRejectedValueOnce(new TypeError("connection reset"))
    .mockResolvedValueOnce(true)
  await expect(send()).resolves.toBeUndefined()
  expect(call.mock.calls.map(([name]) => name)).toEqual([
    "acp_prompt",
    "chat_receipt",
  ])
  expect(call.mock.calls[0][1]).toMatchObject({
    clientMessageId: "stable",
    queueAttempt: "ticket",
  })
  expect(call.mock.calls[1][1]).toEqual({
    conversationId: 8,
    clientMessageId: "stable",
  })
})
it("never equates an unknown outcome with successful delivery", async () => {
  const lost = new Error("timeout")
  call.mockRejectedValueOnce(lost).mockResolvedValueOnce(false)
  await expect(send()).rejects.toBe(lost)
  expect(call).toHaveBeenCalledTimes(2)
})
it("treats a busy rejection as a safe bounce", async () => {
  call.mockRejectedValueOnce({ code: "turn_in_progress" })
  await expect(send()).rejects.toBeInstanceOf(TurnBusyError)
  expect(call).toHaveBeenCalledTimes(1)
})

afterEach(() => resetConversationRuntimeStore())

const turn = (
  id: string,
  role: "user" | "assistant",
  text: string
): MessageTurn => ({
  id,
  role,
  timestamp: "2026-12-26T00:00:00Z",
  blocks: [{ type: "text", text }],
})
const detail = (turns: MessageTurn[]): DbConversationDetail => ({
  summary: {
    id: 8,
    folder_id: 3,
    title: "Test",
    title_locked: true,
    agent_type: "pi",
    status: "idle",
    kind: "regular",
    model: null,
    git_branch: null,
    external_id: "native",
    message_count: turns.length,
    child_count: 0,
    created_at: "2026-12-26T00:00:00Z",
    updated_at: "2026-12-26T00:00:00Z",
    pinned_at: null,
  },
  turns,
})
it("reconciles a completed local round only after it reaches disk, preserving a newer prompt", async () => {
  const { actions } = useConversationRuntimeStore.getState()
  const history = [
    turn("old", "user", "repeat"),
    turn("old-reply", "assistant", "done"),
  ]
  call.mockResolvedValueOnce(detail(history))
  actions.fetchDetail(8)
  await vi.waitFor(() => expect(getTimelineTurns(8)).toHaveLength(2))
  actions.appendOptimisticTurn(
    8,
    turn("submitted", "user", "repeat"),
    "submitted"
  )
  actions.completeTurn(8, {
    id: "live-reply",
    role: "assistant",
    content: [{ type: "text", text: "done" }],
    startedAt: Date.parse("2026-12-26T00:00:01Z"),
  })
  expect(getTimelineTurns(8)).toHaveLength(4)
  const reconnect = () =>
    actions.refetchDetail(8, { preserveLive: true, reconcileCompleted: true })
  call.mockResolvedValueOnce(detail(history))
  reconnect()
  await vi.waitFor(() =>
    expect(
      useConversationRuntimeStore.getState().byConversationId.get(8)
        ?.detailLoading
    ).toBe(false)
  )
  expect(getTimelineTurns(8)).toHaveLength(4)
  call.mockResolvedValueOnce(
    detail([
      ...history,
      turn("disk", "user", "repeat"),
      turn("disk-reply", "assistant", "done"),
    ])
  )
  reconnect()
  actions.appendOptimisticTurn(8, turn("new", "user", "next"), "new")
  await vi.waitFor(() =>
    expect(getTimelineTurns(8).map((x) => x.turn.id)).toEqual([
      "old",
      "old-reply",
      "disk",
      "disk-reply",
      "new",
    ])
  )
})
