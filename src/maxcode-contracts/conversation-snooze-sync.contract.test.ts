import { beforeEach, expect, it, vi } from "vitest"
import { subscribe } from "@/lib/platform"
import type { DbConversationSummary } from "@/lib/types"
import type { LabMark } from "@/lib/conversation-lab"
const wire = vi.hoisted(() => ({
  call: vi.fn(),
  event: null as null | ((value: unknown) => void),
  reconnect: null as null | (() => void),
}))
vi.mock("@/lib/transport", () => ({
  getTransport: () => ({ call: wire.call }),
}))
vi.mock("@/lib/platform", () => ({
  subscribe: vi.fn(async (_: string, cb: typeof wire.event) => {
    wire.event = cb
    return () => {}
  }),
  onTransportReconnect: (cb: () => void) => {
    wire.reconnect = cb
    return () => {}
  },
}))
import { createLabSnoozeSync } from "@/lib/conversation-snooze-sync"
const c = { id: 7, created_at: "2026-11-25" } as DbConversationSummary
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
beforeEach(() => {
  wire.call.mockReset().mockResolvedValue([])
})
function client(initial?: LabMark) {
  let mark = initial
  const sync = createLabSnoozeSync({
    conversations: () => [c],
    mark: () => mark,
    apply: ([[, next]]) => {
      mark = next
    },
  })
  return { sync, mark: () => mark }
}
it("refreshes a large list in one pass and applies only the latest server marks", async () => {
  const rows = Array.from({ length: 1_000 }, (_, id) => ({ ...c, id }))
  const conversations = vi.fn(() => rows)
  const apply = vi.fn()
  const sync = createLabSnoozeSync({
    conversations,
    mark: () => undefined,
    apply,
  })
  await sync.refresh()
  await sync.refresh()
  expect(apply).not.toHaveBeenCalled()
  wire.call.mockResolvedValue([
    { conversation_id: 999, mark: "woken", revision: 2 },
    { conversation_id: 999, mark: null, revision: 1 },
    { conversation_id: 700, mark: null, revision: 3 },
    { conversation_id: 1_001, mark: "woken", revision: 1 },
  ])
  await sync.refresh()
  expect(conversations).toHaveBeenCalledTimes(3)
  expect(apply).toHaveBeenCalledExactlyOnceWith([
    [rows[700], undefined],
    [rows[999], "woken"],
  ])
})

it("keeps later server marks current while an earlier legacy import is pending", async () => {
  const rows = [c, { ...c, id: 8 }, { ...c, id: 9 }]
  const apply = vi.fn()
  const sync = createLabSnoozeSync({
    conversations: () => rows,
    mark: () => "woken",
    apply,
  })
  let finish!: () => void
  wire.call
    .mockResolvedValueOnce([{ conversation_id: 9, mark: null, revision: 2 }])
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ conversation_id: 7, mark: "woken", revision: 1 })
        })
    )
  const stop = sync.start()
  await settle()
  expect(apply).toHaveBeenCalledWith([[rows[2], undefined]])
  wire.event?.({ conversation_id: 8, mark: null, revision: 4 })
  finish()
  await settle()
  expect(wire.call).toHaveBeenCalledTimes(2)
  expect(apply).toHaveBeenCalledWith([[rows[1], undefined]])
  expect(apply).toHaveBeenCalledWith([[c, "woken"]])
  stop()
})

it("joins a live snapshot and newer events to late rows without downloading them again", async () => {
  const rows: DbConversationSummary[] = []
  const apply = vi.fn()
  const sync = createLabSnoozeSync({
    conversations: () => rows,
    mark: () => undefined,
    apply,
  })
  wire.call.mockResolvedValue([
    { conversation_id: 7, mark: "woken", revision: 2 },
    { conversation_id: 8, mark: "woken", revision: 1 },
  ])
  const stop = sync.start()
  try {
    await settle()
    expect(apply).not.toHaveBeenCalled()
    wire.event?.({ conversation_id: 8, mark: null, revision: 2 })
    rows.push(c, { ...c, id: 8 })
    await sync.refresh("conversations")
    expect(apply).toHaveBeenCalledExactlyOnceWith([
      [c, "woken"],
      [rows[1], undefined],
    ])
    rows.reverse()
    await sync.refresh("conversations")
    expect(wire.call).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event("focus"))
    await settle()
    expect(wire.call).toHaveBeenCalledTimes(2)
  } finally {
    stop()
  }
})

it("still fetches on list changes when the subscription or latest snapshot failed", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const { sync } = client()
  vi.mocked(subscribe).mockRejectedValueOnce(new Error("unavailable"))
  let stop = sync.start()
  try {
    await settle()
    await sync.refresh("conversations")
    await sync.refresh("conversations")
    expect(wire.call).toHaveBeenCalledTimes(2)
    stop()
    stop = sync.start()
    await settle()
    wire.call.mockRejectedValueOnce(new Error("offline"))
    await sync.refresh()
    await sync.refresh("conversations")
    expect(wire.call).toHaveBeenCalledTimes(5)
    expect(warn).toHaveBeenCalledTimes(2)
  } finally {
    stop()
    warn.mockRestore()
  }
})

it("restores snooze on a new device, reconciles reconnect, and ignores stale events", async () => {
  const mark = { until: Date.now() + 3600000, since: Date.now() }
  wire.call.mockResolvedValue([{ conversation_id: 7, mark, revision: 1 }])
  const device = client()
  const stop = device.sync.start()
  await settle()
  expect(device.mark()).toEqual(mark)
  wire.call.mockResolvedValue([
    { conversation_id: 7, mark: "woken", revision: 2 },
  ])
  wire.reconnect?.()
  await settle()
  expect(device.mark()).toBe("woken")
  wire.event?.({ conversation_id: 7, mark, revision: 1 })
  expect(device.mark()).toBe("woken")
  stop()
})
it("imports local snooze only when the backend has no saved state", async () => {
  const until = Date.now() + 3600000
  wire.call.mockImplementation(async (name, args) =>
    name === "get_conversation_snoozes"
      ? []
      : { conversation_id: 7, mark: args.mark, revision: 1 }
  )
  const device = client(until)
  const stop = device.sync.start()
  await settle()
  expect(wire.call).toHaveBeenCalledWith(
    "update_conversation_snooze",
    expect.objectContaining({
      conversation_id: 7,
      legacy: true,
      mark: expect.objectContaining({ until }),
    })
  )
  stop()
  wire.call
    .mockClear()
    .mockResolvedValue([{ conversation_id: 7, mark: null, revision: 3 }])
  const stale = client(until)
  const stopStale = stale.sync.start()
  await settle()
  expect(stale.mark()).toBeUndefined()
  expect(wire.call).not.toHaveBeenCalledWith(
    "update_conversation_snooze",
    expect.anything()
  )
  stopStale()
})
it("guards automatic wake and retains the mark when a save fails", async () => {
  const mark = { until: Date.now() + 3600000, since: Date.now() }
  wire.call.mockResolvedValue([{ conversation_id: 7, mark, revision: 4 }])
  const device = client()
  const stop = device.sync.start()
  await settle()
  wire.call.mockRejectedValueOnce(new Error("offline"))
  await expect(device.sync.save(c, undefined, true)).rejects.toThrow("offline")
  expect(device.mark()).toEqual(mark)
  expect(wire.call).toHaveBeenLastCalledWith("update_conversation_snooze", {
    conversation_id: 7,
    mark: null,
    expected_revision: 4,
  })
  stop()
})

it("shares a saved deadline and a later dismissal with a fresh client", async () => {
  let saved:
    | { conversation_id: number; mark: LabMark | null; revision: number }
    | undefined
  wire.call.mockImplementation(async (command: string, args) => {
    if (command === "get_conversation_snoozes") return saved ? [saved] : []
    saved = {
      conversation_id: args.conversation_id,
      mark: args.mark,
      revision: (saved?.revision ?? 0) + 1,
    }
    return saved
  })
  const desktop = client()
  const stopDesktop = desktop.sync.start()
  await settle()
  const mark = { until: Date.now() + 3600000, since: Date.now() }
  await desktop.sync.save(c, mark)
  stopDesktop()
  const phone = client()
  const stopPhone = phone.sync.start()
  await settle()
  expect(phone.mark()).toEqual(mark)
  await phone.sync.save(c, undefined)
  stopPhone()
  // Even a device with stale cached snooze data must respect the shared dismissal.
  const reopened = client(mark)
  const stopReopened = reopened.sync.start()
  await settle()
  expect(reopened.mark()).toBeUndefined()
  stopReopened()
})
