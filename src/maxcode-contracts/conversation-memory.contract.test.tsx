import { act, cleanup, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useConversationRetention } from "@/hooks/use-conversation-retention"
import {
  CONVERSATION_READ_GRACE_MS,
  isProtectedConversation,
  retainedPaneKeys,
} from "@/lib/conversation-tab-retention"
import type { DbConversationSummary } from "@/lib/types"
import { useConversationRuntimeStore } from "@/stores/conversation-runtime-store"
import {
  releaseSettledConversation,
  setPaneRetained,
  resetTabStore,
  useTabStore,
} from "@/stores/tab-store"
import {
  selectIdleWarmConnectionPlan,
  type ConnectionState,
} from "@/contexts/acp-connections-context"
import { useConversationUnreadStore } from "@/stores/conversation-unread-store"

afterEach(() => {
  cleanup()
  resetTabStore()
  vi.useRealTimers()
})

it("keeps one pane per visited conversation across churn, then releases every read background owner", () => {
  vi.useFakeTimers()
  resetTabStore()
  const open = (id: number) =>
    act(() => {
      useTabStore.getState().openTab(1, id, "codex")
    })
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  const statuses = new Map<number, string>()
  const unread = useConversationUnreadStore
  function Pane({
    id,
    tabId,
    visible,
  }: {
    id: number
    tabId: string
    visible: boolean
  }) {
    const isUnread = unread((s) => s.unreadIds.has(id))
    const retained = useConversationRetention(
      tabId,
      true,
      visible || isProtectedConversation(statuses.get(id), isUnread)
    )
    return retained ? <article data-testid={id}>{id}</article> : null
  }
  function Panes() {
    const tabs = useTabStore((s) => s.tabs)
    const active = useTabStore((s) => s.activeTabId)
    return tabs.map((t) => (
      <Pane
        key={t.id}
        tabId={t.id}
        id={t.conversationId!}
        visible={active === t.id}
      />
    ))
  }
  const ui = render(<Panes />)
  for (let id = 1; id <= 64; id++) {
    statuses.set(id, "in_progress")
    open(id)
  }
  const original = ui.getByTestId("1")
  for (let i = 0; i < 512; i++) open(1 + (i % 64))
  advance(86400000)
  expect(retainedPaneKeys.size).toBe(64)
  expect(ui.getAllByRole("article")).toHaveLength(64)
  expect(ui.getByTestId("1")).toBe(original)
  const connections = new Map(
    [...retainedPaneKeys].map((key) => [
      key,
      {
        connectionId: key,
        status: "connected",
        delegatedChildren: [],
        asyncTasks: [],
      } as unknown as ConnectionState,
    ])
  )
  const evictions = () =>
    selectIdleWarmConnectionPlan(
      connections,
      new Set(connections.keys()),
      null,
      new Map(),
      Date.now(),
      0
    ).evictions
  expect(evictions()).toHaveLength(0)
  act(() => {
    for (let id = 1; id <= 64; id++) {
      statuses.set(id, "pending_review")
      unread.getState().applyRemoteState(id, true)
    }
  })
  advance(86400000)
  expect(retainedPaneKeys.size).toBe(64)
  expect(evictions()).toHaveLength(0)
  for (let id = 1; id <= 64; id++) {
    open(id)
    act(() => unread.getState().applyRemoteRead(id))
  }
  advance(CONVERSATION_READ_GRACE_MS - 1)
  expect(retainedPaneKeys.size).toBe(64)
  open(1)
  expect(ui.getByTestId("1")).toBe(original)
  advance(1)
  expect(retainedPaneKeys.size).toBe(2)
  advance(CONVERSATION_READ_GRACE_MS)
  expect(ui.getAllByRole("article")).toEqual([original])
  expect(useTabStore.getState().tabs).toHaveLength(1)
  expect(evictions()).toHaveLength(63)
  ui.unmount()
  expect(retainedPaneKeys.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it.each([true, false])(
  "settles a retained pane immediately (active: %s)",
  async (active) => {
    const c = {
      id: 11,
      folder_id: 1,
      agent_type: "codex",
    } as DbConversationSummary
    const tabs = useTabStore.getState()
    const sessions = useConversationRuntimeStore.getState().actions
    const disconnect = vi.fn(async () => {})
    tabs.setSideEffects({
      acpDisconnect: disconnect,
      activateConversationPane: () => {},
    })
    tabs.openTab(1, c.id, "codex")
    const key = useTabStore.getState().activeTabId!
    setPaneRetained(key, true)
    tabs.openTab(1, 12, "codex")
    const other = useTabStore.getState().activeTabId!
    setPaneRetained(other, true)
    if (active) tabs.openTab(1, c.id, "codex")
    sessions.setDbConversationId(-21, c.id)
    sessions.setExternalId(c.id, "settled")
    sessions.setExternalId(12, "other")
    try {
      await releaseSettledConversation(c)
      expect(useTabStore.getState().rawTabs.map((t) => t.id)).toEqual([other])
      expect(useTabStore.getState().activeTabId).toBe(other)
      expect(retainedPaneKeys.has(key)).toBe(false)
      expect(disconnect.mock.calls).toEqual([[key]])
      const cached = useConversationRuntimeStore.getState().byConversationId
      expect(cached.has(-21)).toBe(false)
      expect(cached.has(c.id)).toBe(false)
      expect(cached.has(12)).toBe(true)
      tabs.openTab(1, c.id, "codex")
      expect(useTabStore.getState().activeTabId).toBe(key)
    } finally {
      sessions.reset()
    }
  }
)
