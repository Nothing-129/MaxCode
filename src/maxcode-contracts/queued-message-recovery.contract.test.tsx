import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { useMessageQueue } from "@/hooks/use-message-queue"
import {
  ConversationMessageQueue,
  type QueuedMessage,
} from "@/lib/conversation-message-queue"
import type { PromptDraft } from "@/lib/types"

const call = vi.hoisted(() => vi.fn())
vi.mock("@/lib/transport", () => ({ getTransport: () => ({ call }) }))
vi.mock("@/lib/platform", () => ({
  subscribe: async () => () => {},
  onTransportReconnect: () => () => {},
}))

const draft: PromptDraft = {
  displayText: "下一步请核对这张图",
  blocks: [
    { type: "text", text: "下一步请核对这张图" },
    { type: "image", data: "YWJj", mime_type: "image/png" },
  ],
}
const reply = (items: QueuedMessage[], applied = true) => ({ items, applied })
const stored = (id: string): QueuedMessage => ({
  id,
  draft,
  modeId: "plan",
  adoptSendTimeMode: true,
})

beforeEach(() => {
  call.mockReset()
  sessionStorage.clear()
})

describe("queued message recovery", () => {
  it("does not republish an empty queue on revisit but still reports remote changes", async () => {
    const store = new ConversationMessageQueue("conv:432", 432)
    const changed = vi.fn()
    const off = store.subscribe(changed)
    call.mockResolvedValue(reply([]))
    try {
      store.refresh()
      await Promise.resolve()
      const first = store.getSnapshot()
      expect(first.ready).toBe(true)
      store.refresh()
      await Promise.resolve()
      expect(call).toHaveBeenCalledTimes(2)
      expect(changed).toHaveBeenCalledTimes(1)
      expect(store.getSnapshot()).toBe(first)
      call.mockResolvedValueOnce(reply([stored("new")]))
      store.refresh()
      await Promise.resolve()
      expect(store.peekSendable()).toMatchObject(stored("new"))
      store.refresh()
      await Promise.resolve()
      expect(store.getSnapshot().queue).toEqual([])
      expect(changed).toHaveBeenCalledTimes(3)
    } finally {
      off()
    }
  })

  it("backs off malformed responses and resets only after a usable read", async () => {
    vi.useFakeTimers()
    const store = new ConversationMessageQueue("conv:433", 433)
    const off = store.subscribe(vi.fn())
    call.mockResolvedValue([])
    try {
      store.refresh()
      await vi.advanceTimersByTimeAsync(2999)
      expect(call).toHaveBeenCalledTimes(2)
      expect(store.getSnapshot().ready).toBe(false)
      call.mockResolvedValueOnce(reply([]))
      await vi.advanceTimersByTimeAsync(1)
      expect(store.getSnapshot().ready).toBe(true)
      store.refresh()
      await vi.advanceTimersByTimeAsync(1000)
      expect(call).toHaveBeenCalledTimes(5)
    } finally {
      off()
      vi.useRealTimers()
    }
  })

  it("restores the full draft in another client with no browser cache and removes it only after delivery", async () => {
    let rows: QueuedMessage[] = []
    call.mockImplementation(
      async (_command, { conversationId, operation: op }) => {
        expect(conversationId).toBe(35)
        if (op.type === "add") rows = [{ ...op.item }]
        if (op.type === "claim") rows = [{ ...rows[0], attempt: op.attempt }]
        if (op.type === "settle" && rows[0]?.attempt === op.attempt) rows = []
        return reply(structuredClone(rows))
      }
    )
    const desktop = renderHook(() => useMessageQueue("desktop", 35))
    await waitFor(() => expect(desktop.result.current.ready).toBe(true))
    act(() =>
      desktop.result.current.enqueue(draft, "plan", { adoptSendTimeMode: true })
    )
    await waitFor(() => expect(desktop.result.current.saveStatus).toBeNull())
    const id = desktop.result.current.queue[0].id
    desktop.unmount()
    sessionStorage.clear()
    const phone = renderHook(() => useMessageQueue("phone", 35))
    await waitFor(() =>
      expect(phone.result.current.peekSendable()).toMatchObject(stored(id))
    )
    await act(async () => {
      phone.result.current.beginSteering(id)
      expect(
        await phone.result.current.confirmDelivery(id, false)
      ).toMatchObject(stored(id))
    })
    expect(phone.result.current.queue[0].draft).toEqual(draft)
    expect(phone.result.current.peekSendable()).toBeUndefined()
    await act(async () => phone.result.current.finishSteering(id, true))
    expect(phone.result.current.queue).toEqual([])
    phone.unmount()
    expect(rows).toEqual([])
  })

  it("retains an uncertain delivery after a reload, with no automatic or native replay", async () => {
    const uncertain = { ...stored("pending"), attempt: "lost-response" }
    call.mockResolvedValue(reply([uncertain, stored("later")], false))
    const phone = renderHook(() => useMessageQueue("restored", 42))
    await waitFor(() => expect(phone.result.current.queue).toHaveLength(2))
    expect(phone.result.current.queue[0]).toEqual(uncertain)
    expect(phone.result.current.peekSendable()).toBeUndefined()
    expect(phone.result.current.beginSteering("pending")).toBeUndefined()
    expect(call.mock.calls.map(([, args]) => args.operation.type)).toEqual([
      "read",
    ])
    phone.unmount()
  })

  it("restores an unbound tab immediately and promotes its queue in order with the original claim", async () => {
    const a = new ConversationMessageQueue("draft:one", null)
    a.enqueue(draft, "plan")
    a.enqueue({ ...draft, displayText: "后续" }, null)
    const recovered = new ConversationMessageQueue("draft:one", null)
    expect(recovered.getSnapshot().queue).toEqual(a.getSnapshot().queue)
    expect(
      new ConversationMessageQueue("draft:other", null).getQueueLength()
    ).toBe(0)
    const id = recovered.peekSendable()!.id
    recovered.beginDelivery(id)
    const claimed = await recovered.confirmDelivery(id, false)
    expect(claimed?.attempt).toBeTruthy()
    const rows: QueuedMessage[] = []
    call.mockImplementation(async (_command, { operation: op }) => {
      if (op.type === "add") rows.push({ ...op.item, attempt: op.attempt })
      return reply([...rows])
    })
    expect(await recovered.bind(57)).toBe(true)
    await waitFor(() => expect(rows).toHaveLength(2))
    expect(rows[0].attempt).toBe(claimed?.attempt)
    expect(rows.map(({ draft }) => draft.displayText)).toEqual([
      draft.displayText,
      "后续",
    ])
    expect(
      new ConversationMessageQueue("draft:one", null).getQueueLength()
    ).toBe(0)
  })

  it("journals submissions synchronously while offline and reuses their ids after page reload", async () => {
    let finish!: (result: ReturnType<typeof reply>) => void
    call.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    const tab = new ConversationMessageQueue("conv:71", 71)
    tab.enqueue(draft, null)
    const original = tab.getSnapshot().queue[0]
    const reloaded = new ConversationMessageQueue("conv:71", 71)
    expect(reloaded.getSnapshot().queue).toEqual([original])
    expect(reloaded.peekSendable()).toBeUndefined()
    call.mockResolvedValue(reply([original]))
    reloaded.refresh()
    await waitFor(() => expect(reloaded.peekSendable()).toMatchObject(original))
    expect(call.mock.calls.map(([, args]) => args.operation.item.id)).toEqual([
      original.id,
      original.id,
    ])
    finish(reply([original]))
  })

  it("keeps valid drafts when an unrelated cached entry is damaged", () => {
    sessionStorage.setItem(
      "maxcode:message-queue:v1:draft:partial",
      JSON.stringify({
        items: [null, { id: "broken", draft: {} }, stored("kept")],
        changes: [null, { type: "unknown" }],
      })
    )
    const reopened = new ConversationMessageQueue("draft:partial", null)
    expect(reopened.peekSendable()).toEqual(stored("kept"))
  })

  it("allows editing a locally queued draft before the server becomes reachable", async () => {
    let finish!: (result: ReturnType<typeof reply>) => void
    call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const queue = new ConversationMessageQueue("conv:74", 74)
    queue.enqueue(draft, "code")
    const item = queue.getSnapshot().queue[0]
    expect(queue.beginDelivery(item.id, true)).toBeTruthy()
    expect((await queue.confirmDelivery(item.id, true, true))?.draft).toEqual(
      draft
    )
    queue.finishDelivery(item.id, true)
    expect(queue.getQueueLength()).toBe(0)
    call.mockResolvedValue(reply([]))
    finish(reply([item]))
    await waitFor(() =>
      expect(
        call.mock.calls.some(([, args]) => args.operation.type === "remove")
      ).toBe(true)
    )
  })

  it("never dispatches when another client won the claim", async () => {
    call
      .mockResolvedValueOnce(reply([stored("same")]))
      .mockResolvedValueOnce(
        reply([{ ...stored("same"), attempt: "other-client" }], false)
      )
    const view = renderHook(() => useMessageQueue("desktop", 85))
    await waitFor(() => expect(view.result.current.ready).toBe(true))
    await act(async () => {
      view.result.current.beginSteering("same")
      expect(
        await view.result.current.confirmDelivery("same", false)
      ).toBeUndefined()
    })
    expect(view.result.current.steeringItemId).toBeNull()
    expect(view.result.current.peekSendable()).toBeUndefined()
    expect(view.result.current.queue[0].draft).toEqual(draft)
    view.unmount()
  })
})
