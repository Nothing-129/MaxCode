import { beforeEach, describe, expect, it, vi } from "vitest"
import { resetTabStore, setPaneWorking, useTabStore } from "@/stores/tab-store"
import { singleGroupLayout } from "@/lib/tab-group-layout"
import type { DbConversationSummary } from "@/lib/types"

vi.mock("@/lib/api", () => ({ getFolderConversation: vi.fn() }))

const key = "workspace:tab-groups:v1"
const store = () => useTabStore.getState()
const open = (id: number) => store().openTab(1, id, "codex")
const ids = () => store().rawTabs.map((tab) => tab.conversationId)
const restore = () => {
  resetTabStore()
  store().hydrate()
}

beforeEach(() => {
  localStorage.clear()
  restore()
})

describe("device-local pane selection", () => {
  it("compacts a legacy workspace with 878 assignments to its one visible conversation", () => {
    const layout = singleGroupLayout()
    const selected = "conv-1-codex-300"
    const assignments = Object.fromEntries(
      Array.from({ length: 878 }, (_, i) => [
        `conv-1-codex-${i + 1}`,
        layout.id,
      ])
    )
    localStorage.setItem(
      key,
      JSON.stringify({
        layout,
        assignments,
        selection: { [layout.id]: selected },
        activeTab: selected,
      })
    )
    restore()
    expect(ids()).toEqual([300])
    expect(JSON.parse(localStorage.getItem(key)!)).not.toHaveProperty(
      "assignments"
    )
    for (let id = 1; id <= 878; id++) open(id)
    expect(ids()).toEqual([878])
    expect(
      Object.values(JSON.parse(localStorage.getItem(key)!).selection)
    ).toEqual(["conv-1-codex-878"])
  })

  it("opens a fresh local draft on mobile startup and restores focus on refresh", () => {
    open(42)
    resetTabStore()
    store().hydrate(true)
    expect(ids()).toEqual([null])
    const draftId = store().activeTabId
    restore()
    expect(store().activeTabId).toBe(draftId)
    open(43)
    restore()
    expect(ids()).toEqual([43])
  })

  it("restores both sides of a desktop split and focus after replacing one side", () => {
    open(1)
    store().openConversationInGroup(
      { id: 2, folder_id: 1, agent_type: "codex" } as DbConversationSummary,
      singleGroupLayout().id,
      "right"
    )
    open(3)
    restore()
    expect(ids()).toEqual([1, 3])
    expect(store().activeTabId).toBe("conv-1-codex-3")
    expect(Object.keys(store().groupSelection)).toHaveLength(2)
  })

  it("retains ongoing work only until it finishes, without saving it as a pane", () => {
    open(1)
    const owner = store().activeTabId!
    setPaneWorking(owner, true)
    open(2)
    expect(ids()).toEqual([1, 2])
    expect(
      Object.values(JSON.parse(localStorage.getItem(key)!).selection)
    ).toEqual(["conv-1-codex-2"])
    open(1)
    expect(ids()).toEqual([1])
    open(3)
    setPaneWorking(owner, false)
    expect(ids()).toEqual([3])
  })
})
