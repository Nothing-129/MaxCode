import { LabRow } from "@/components/conversations/conversation-lab-row"
import { useSettledHistory } from "@/components/conversations/use-settled-history"
import { LabProjectBadge } from "@/components/conversations/lab-project-badge"
import * as scrollArea from "@/components/ui/scroll-area"
import type { ConnectionState } from "@/contexts/acp-connections-context"
import { useTabStore as tabStore } from "@/stores/tab-store"
import { useConversationUnreadStore } from "@/stores/conversation-unread-store"
import * as api from "@/lib/api"
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { ConversationLabProvider } from "@/components/conversations/conversation-lab-state"
import { ConversationLab as LabView } from "@/components/conversations/conversation-lab"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import en from "@/i18n/messages/en.json"
import {
  labGroup,
  labKey,
  loadLabMarks,
  snoozePresets,
} from "@/lib/conversation-lab"
import {
  labConnectionSignal,
  preferLabSignal,
} from "@/lib/conversation-lab-status"
import { saveLastNewConversationContext } from "@/lib/last-new-conversation-context-storage"
import type { DbConversationSummary, FolderDetail } from "@/lib/types"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  DATE_FILTER_STORAGE_KEY,
  LAB_DATE_FILTER_STORAGE_KEY,
} from "@/lib/sidebar-navigation"
import { RecentDateFilter } from "@/components/layout/recent-date-filter"
import {
  NAVIGATION_IDS,
  SidebarNavigationProvider,
  useSidebarNavigation,
} from "@/contexts/sidebar-navigation-context"
import { source } from "./contract-source"
import { stubVirtualViewport } from "./fixtures/virtual-viewport"
import {
  buildConversationDraftStorageKey,
  clearMessageInputDraftV2,
  saveMessageInputDraftV2,
} from "@/lib/message-input-draft"

const snoozeBackend = vi.hoisted(() => ({
  values: new Map<
    number,
    { conversation_id: number; mark: unknown; revision: number }
  >(),
}))
vi.mock("@/components/agent-icon", () => ({
  AgentIcon: () => <span data-testid="row-agent-icon" />,
}))

vi.mock("@/lib/transport", () => ({
  getTransport: () => ({
    subscribe: async () => () => {},
    onReconnect: () => () => {},
    call: async (
      command: string,
      args: {
        conversation_id: number
        mark: unknown
        legacy?: boolean
        expected_revision?: number
      }
    ) => {
      if (command === "get_conversation_snoozes")
        return [...snoozeBackend.values.values()]
      if (command === "update_conversation_snooze") {
        const previous = snoozeBackend.values.get(args.conversation_id)
        if (
          (args.legacy && previous) ||
          (args.expected_revision !== undefined &&
            args.expected_revision !== (previous?.revision ?? 0))
        )
          return previous
        const value = {
          conversation_id: args.conversation_id,
          mark: args.mark,
          revision: (previous?.revision ?? 0) + 1,
        }
        snoozeBackend.values.set(args.conversation_id, value)
        return value
      }
      return []
    },
  }),
}))
beforeEach(() => snoozeBackend.values.clear())
const flushSnooze = async () => {
  await act(async () => {
    for (let i = 0; i < 15; i++) await Promise.resolve()
  })
}

function ConversationLab({ mobile = false }: { mobile?: boolean }) {
  return (
    <ConversationLabProvider>
      <LabView mobile={mobile} />
    </ConversationLabProvider>
  )
}

describe("experimental conversation inbox", () => {
  it("places the only chats destination second by default", () => {
    expect(
      source("src/components/conversations/conversation-lab.tsx")
    ).not.toContain("PanelLeftClose")
    expect(NAVIGATION_IDS).toEqual([
      "home",
      "lab",
      "projects",
      "tasks",
      "automations",
    ])
    expect(source("src/components/layout/sidebar.tsx")).toContain(
      "<ConversationLab"
    )
  })
})

it("wakes snoozed conversations into their live status and isolates reused ids", () => {
  const c = {
    id: 2,
    created_at: "2026-11-01",
    status: "in_progress",
  } as DbConversationSummary
  expect(labGroup(c, 1000, 999)).toBe("snoozed")
  expect(labGroup(c, 1000, 1000)).toBe("running")
  expect(labGroup({ ...c, status: "pending_review" }, undefined, 1010)).toBe(
    "main"
  )
  localStorage.setItem(labKey(c), "finished")
  const marks = loadLabMarks()
  expect(labGroup(c, marks.get(labKey(c)), 1010)).toBe("finished")
  expect(marks.get(labKey({ ...c, created_at: "2026-11-02" }))).toBeUndefined()
  localStorage.removeItem(labKey(c))
})

it("treats legacy completed sessions as settled until explicitly reopened", () => {
  const legacy = { status: "completed" } as DbConversationSummary
  expect(labGroup(legacy, undefined, 2000)).toBe("finished")
  expect(labGroup({ ...legacy, lab_settled_at: 0 }, undefined, 2000)).toBe(
    "main"
  )
  expect(labGroup({ ...legacy, lab_settled_at: null }, undefined, 2000)).toBe(
    "main"
  )
})

it("uses the server settlement on a device without local marks", () => {
  const c = { lab_settled_at: 1234 } as DbConversationSummary
  expect(labGroup(c, undefined, 2000)).toBe("finished")
  expect(labGroup({ ...c, lab_settled_at: 0 }, "finished", 2000)).toBe("main")
})

it("imports a desktop settlement and keeps the local copy until acknowledged", async () => {
  const previous = useAppWorkspaceStore.getState()
  const c = { id: 731, created_at: "2026-11-01" } as DbConversationSummary
  let acknowledge!: () => void
  const save = vi.spyOn(api, "updateLabSettlement").mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        acknowledge = resolve
      })
  )
  localStorage.setItem(labKey(c), "finished:1234")
  useAppWorkspaceStore.setState({ conversations: [c] })
  try {
    render(<ConversationLabProvider>{null}</ConversationLabProvider>)
    expect(save).toHaveBeenCalledWith(c.id, 1234, true)
    expect(localStorage.getItem(labKey(c))).toBe("finished:1234")
    await act(async () => acknowledge())
    expect(localStorage.getItem(labKey(c))).toBeNull()
  } finally {
    save.mockRestore()
    localStorage.removeItem(labKey(c))
    useAppWorkspaceStore.setState(previous)
  }
})

it("keeps connection setup in place until a turn starts", () => {
  const c = { status: "pending_review" } as DbConversationSummary
  const preparing = labConnectionSignal({
    status: "connecting",
  } as ConnectionState)!
  const working = labConnectionSignal({
    status: "prompting",
  } as ConnectionState)!
  const group = (signal?: typeof preparing) => labGroup(c, undefined, 0, signal)
  expect([group(), group(preparing), group(), group(working)]).toEqual([
    "main",
    "main",
    "main",
    "running",
  ])
  expect(
    labGroup({ ...c, status: "in_progress" }, undefined, 0, preparing)
  ).toBe("main")
  for (const signal of [
    preferLabSignal(working, preparing),
    preferLabSignal(preparing, working),
  ]) {
    expect(group(signal)).toBe("running")
  }
})

const live = vi.hoisted(() => {
  const connections = new Map<string, ConnectionState>()
  const listeners = new Map<string, () => void>()
  const store = {
    getConnection: (key: string) => connections.get(key),
    getConnectPending: () => undefined,
    getConnectError: () => undefined,
    subscribeKey: (key: string, cb: () => void) => {
      listeners.set(key, cb)
      return () => listeners.delete(key)
    },
  }
  return { connections, listeners, store, selected: null as number | null }
})
vi.mock("@/contexts/acp-connections-context", () => ({
  useConnectionStore: () => live.store,
}))
vi.mock("@/contexts/delegation-context", () => ({
  useDelegation: () => ({
    findByChildConversationId: (id: number) => ({
      childConnectionId: "child-" + id,
    }),
  }),
}))
vi.mock("@/contexts/tab-context", () => ({
  useTabActions: () => ({
    openTab: () => true,
    openChatModeTab: () => tabStore.getState().openChatModeTab(),
    openNewConversationTab: (folderId: number, path: string) =>
      tabStore
        .getState()
        .openNewConversationTab(folderId, path, { rememberContext: false }),
  }),
  useTabStore: () => live.selected,
}))
vi.mock("@/contexts/workbench-route-context", () => ({
  useOptionalWorkbenchRoute: () => ({ openConversations: () => {} }),
  useWorkbenchRoute: () => ({ openConversations: () => {} }),
}))

it.each([
  ["2026-11-24T10:01:30Z", "now"],
  ["2026-11-24T10:00:00Z", "2m"],
  ["2026-11-24T09:53:00Z", "9m"],
  ["2026-11-24T08:02:00Z", "2h"],
  ["2026-10-24T10:02:00Z", "1mo"],
])(
  "shows compact English update time for %s while connecting",
  (updatedAt, label) => {
    const row = {
      c: {
        id: 9001,
        title: "Existing conversation",
        agent_type: "codex",
        status: "pending_review",
        updated_at: updatedAt,
      } as DbConversationSummary,
      project: "Chat",
      hasProject: false,
      group: "main" as const,
      now: Date.parse("2026-11-24T10:02:00Z"),
      selected: false,
      open: vi.fn(),
      change: vi.fn(),
      failureSeen: false,
      details: vi.fn(),
      remove: vi.fn(),
    }
    const { rerender } = render(
      <NextIntlClientProvider locale="zh-CN" messages={en}>
        <LabRow {...row} signal={{ kind: "preparing" }} />
      </NextIntlClientProvider>
    )
    expect(screen.queryByText(en.Folder.sidebar.lab.preparing)).toBeNull()
    expect(screen.getByText(label)).toHaveAttribute("datetime", updatedAt)
    expect(screen.queryByText("Chat")).toBeNull()

    rerender(
      <NextIntlClientProvider locale="zh-CN" messages={en}>
        <LabRow {...row} signal={{ kind: "working" }} />
      </NextIntlClientProvider>
    )
    expect(screen.getByText(en.Folder.sidebar.lab.working)).not.toHaveClass(
      "sr-only"
    )
  }
)

it("replaces the time with a green dot only for unread results, including pins", () => {
  const previous = useConversationUnreadStore.getState()
  const now = Date.parse("2026-11-24T10:02:00Z")
  const row = {
    project: "Chat",
    hasProject: false,
    now,
    selected: false,
    open: vi.fn(),
    change: vi.fn(),
    failureSeen: false,
    details: vi.fn(),
    remove: vi.fn(),
  }
  const conversation = {
    id: 9003,
    title: "Unread conversation",
    agent_type: "codex",
    status: "pending_review",
    updated_at: "2026-11-24T10:00:00Z",
  } as DbConversationSummary
  try {
    useConversationUnreadStore.setState({
      unreadIds: new Set([9003, 9004, 9005]),
    })
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <LabRow {...row} c={conversation} group="main" grouped />
        <LabRow
          {...row}
          c={{ ...conversation, id: 9004, pinned_at: conversation.updated_at }}
          group="pinned"
        />
        <LabRow
          {...row}
          c={{ ...conversation, id: 9005, status: "cancelled" }}
          group="main"
        />
      </NextIntlClientProvider>
    )
    const dots = container.querySelectorAll("[data-unread-dot]")
    expect(dots).toHaveLength(2)
    for (const dot of dots) {
      expect(dot).toHaveClass("bg-[#52C41A]")
      expect(dot).not.toHaveClass("bg-[#3b82f6]")
      expect(dot).toHaveAttribute(
        "aria-label",
        en.Folder.sidebar.lab.done + " · " + en.Folder.sidebar.unreadBadge
      )
      expect(dot.closest("button")!.querySelector("time")).toBeNull()
    }
    const rows = Array.from(dots, (dot) =>
      within(dot.closest("button")!.parentElement!)
    )
    const { snooze, finish } = en.Folder.sidebar.lab
    for (const entry of rows) {
      expect(entry.queryByLabelText(snooze)).toBeNull()
      expect(entry.queryByLabelText(finish)).toBeNull()
    }
    expect(screen.getAllByText("2m")).toHaveLength(1)
    act(() => useConversationUnreadStore.getState().setViewed([9003, 9004]))
    for (const entry of rows) {
      expect(entry.getByLabelText(snooze)).toBeInTheDocument()
      expect(entry.getByLabelText(finish)).toBeInTheDocument()
    }
    expect(container.querySelector("[data-unread-dot]")).toBeNull()
    expect(screen.getAllByText("2m")).toHaveLength(3)
  } finally {
    act(() => useConversationUnreadStore.setState(previous))
  }
})

it("keeps the running shelf label accessible beside the arc and timer without repeating it visually", () => {
  vi.useFakeTimers()
  const now = Date.parse("2026-11-24T10:02:00Z")
  vi.setSystemTime(now)
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <LabRow
          c={
            {
              id: 9006,
              title: "Running conversation",
              agent_type: "codex",
              status: "in_progress",
              updated_at: "2026-11-24T10:00:00Z",
            } as DbConversationSummary
          }
          project="Chat"
          hasProject={false}
          group="running"
          signal={{ kind: "working", startedAt: now - 79_000 }}
          now={now}
          selected={false}
          open={vi.fn()}
          change={vi.fn()}
          failureSeen={false}
          details={vi.fn()}
          remove={vi.fn()}
        />
      </NextIntlClientProvider>
    )
    const timer = screen.getByText("01:19")
    expect(timer).toHaveClass("tabular-nums")
    expect(timer.parentElement).toHaveClass(
      "text-[#1677FF]",
      "font-medium",
      "gap-1.5"
    )
    expect(timer.closest("[class*='group-hover/row:invisible']")).toBeNull()
    expect(
      screen.queryByRole("button", { name: en.Folder.sidebar.lab.snooze })
    ).toBeNull()
    expect(
      screen.queryByRole("button", { name: en.Folder.sidebar.lab.finish })
    ).toBeNull()
    const label = screen.getByText(en.Folder.sidebar.lab.working)
    expect(label).toHaveClass("sr-only")
    expect(timer.closest("button")?.querySelector("time")).toBeNull()
    expect(label.previousElementSibling).toHaveAttribute("aria-hidden", "true")
    expect(label.previousElementSibling).toHaveClass(
      "animate-spin",
      "size-2.5",
      "border-[1.5px]",
      "border-t-current",
      "border-current/25"
    )
    expect(label.nextElementSibling).toBe(timer)
    act(() => vi.advanceTimersByTime(1000))
    expect(timer).toHaveTextContent("01:20")
  } finally {
    vi.useRealTimers()
  }
})

it("times an unopened automation conversation and clears its clock at completion", () => {
  const workspace = useAppWorkspaceStore.getState()
  const unread = useConversationUnreadStore.getState()
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-11-24T10:02:00Z"))
  const conversation = {
    id: 9007,
    title: "Scheduled conversation",
    kind: "chat",
    agent_type: "codex",
    status: "in_progress",
    created_at: "2026-11-24T08:00:00Z",
    updated_at: "2026-11-24T10:01:50Z",
    automation_started_at: "2026-11-24T10:00:31Z",
  } as DbConversationSummary
  useAppWorkspaceStore.setState({
    conversations: [conversation],
    conversationsLoading: false,
  })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    const label = screen.getByText(en.Folder.sidebar.lab.working, {
      selector: "span",
    })
    const timer = screen.getByText("01:29")
    expect(label.nextElementSibling).toBe(timer)
    act(() => vi.advanceTimersByTime(1000))
    expect(timer).toHaveTextContent("01:30")

    act(() => {
      workspace.updateConversationLocal(conversation.id, {
        status: "pending_review",
      })
    })
    expect(timer).not.toBeInTheDocument()
    act(() => {
      workspace.updateConversationLocal(conversation.id, {
        status: "in_progress",
      })
    })
    expect(
      screen.getByText(en.Folder.sidebar.lab.working, { selector: "span" })
        .nextElementSibling
    ).toBeNull()
  } finally {
    act(() => {
      useAppWorkspaceStore.setState(workspace)
      useConversationUnreadStore.setState(unread)
    })
    vi.useRealTimers()
  }
})

it("keeps the draft with the title above the row actions", () => {
  const conversation = {
    id: 9002,
    title: "Conversation with a draft",
    agent_type: "codex",
    status: "pending_review",
    updated_at: "2026-11-24T10:00:00Z",
  } as DbConversationSummary
  const draftKey = buildConversationDraftStorageKey(conversation.id)
  saveMessageInputDraftV2(draftKey, {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Unsent draft" }] },
    ],
  })

  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <LabRow
          c={conversation}
          project="Project"
          hasProject
          group="main"
          now={Date.parse("2026-11-24T10:02:00Z")}
          selected={false}
          open={vi.fn()}
          change={vi.fn()}
          failureSeen={false}
          details={vi.fn()}
          remove={vi.fn()}
        />
      </NextIntlClientProvider>
    )
    const icon = screen.getByRole("img", { name: en.Folder.sidebar.lab.draft })
    expect(icon).toBeVisible()
    expect(icon.parentElement).toContainElement(
      screen.getByText(conversation.title!)
    )
    expect(icon.parentElement).not.toContainElement(screen.getByText("Project"))
    expect(
      screen.getByRole("button", { name: en.Folder.sidebar.lab.finish })
        .parentElement
    ).toHaveClass("self-end")
  } finally {
    clearMessageInputDraftV2(draftKey)
  }
})

it("keeps unread results in time order without a completed shelf", () => {
  const previous = useAppWorkspaceStore.getState()
  const conversations = [
    "pending_review",
    "pending_review",
    "in_progress",
    "in_progress",
  ].map((status, id) => ({
    id: id || 4,
    status,
    title: ["1124｜Thread 0", "1124｜自动｜Thread 1", "Thread 2", "Thread 3"][
      id
    ],
    kind: "regular",
    agent_type: "codex",
    created_at: "2026-11-01",
    updated_at: "2026-11-0" + (id + 1),
  })) as DbConversationSummary[]
  localStorage.setItem("maxcode:lab-shelf:running", "0")
  live.selected = 2
  useAppWorkspaceStore.setState({ conversations, conversationsLoading: false })
  try {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    expect(
      Array.from(container.querySelectorAll("summary"), (s) => s.textContent)
    ).toEqual([en.Folder.sidebar.lab.running + "2"])
    const current = container.querySelector('button[aria-current="page"]')
    expect(current?.parentElement).toHaveClass(
      "bg-[var(--conversation-selected,rgba(0,0,0,0.065))]",
      "dark:bg-white/[0.12]"
    )
    expect(current?.parentElement).not.toHaveClass("hover:bg-interaction-hover")
    expect(
      screen.getByText("Thread 3").closest("button")?.parentElement
    ).toHaveClass("dark:hover:bg-interaction-hover/50")
    expect(screen.getByText("Thread 1").closest("details")).toBeNull()
    const unread = useConversationUnreadStore.getState()
    try {
      act(() =>
        useConversationUnreadStore.setState({ unreadIds: new Set([4, 1, 2]) })
      )
      const running = screen.getByText(en.Folder.sidebar.lab.running, {
        selector: "summary",
      })
      expect(Array.from(container.querySelectorAll("summary"))).toEqual([
        running,
      ])
      expect(running).toHaveClass("font-semibold", "text-[#1677FF]")
      expect(running.className).not.toMatch(/(?:^|[\s:])bg-/)
      expect(running).not.toHaveClass("[&>svg]:text-muted-foreground", "mb-1")
      for (const icon of running.querySelectorAll("svg")) {
        expect(icon).toHaveAttribute("stroke", "currentColor")
      }
      expect(running.querySelector(".lucide-activity")).toHaveAttribute(
        "aria-hidden",
        "true"
      )
      expect(running.parentElement).toHaveClass("mb-2")
      const done = screen.getByText("Thread 1").closest("button")!
      expect(done.closest("details")).toBeNull()
      expect(screen.getByText("Thread 1")).toHaveClass("font-normal")
      expect(
        screen.getAllByText(/^Thread /).map((el) => el.textContent)
      ).toEqual(["Thread 1", "Thread 0", "Thread 3", "Thread 2"])
      expect(container.querySelectorAll("[data-unread-dot]")).toHaveLength(2)
      expect(done.querySelector("[data-unread-dot]")).toBeVisible()
      expect(done.querySelector("time")).toBeNull()
      expect(screen.getByText("Thread 2")).not.toHaveClass("font-semibold")
      act(() => useConversationUnreadStore.getState().setViewed([4, 1]))
      expect(
        screen.queryByText(en.Folder.statusLabels.completed, {
          selector: "summary",
        })
      ).toBeNull()
      expect(screen.getByText("Thread 1").closest("button")).toBe(done)
      expect(done.querySelector("time")).toBeVisible()
      expect(container.querySelector("[data-unread-dot]")).toBeNull()
      expect(
        screen.getByText("Thread 1").classList.contains("font-semibold")
      ).toBe(false)
    } finally {
      act(() => useConversationUnreadStore.setState(unread))
    }
    expect(container.querySelector("details")).toHaveAttribute("open")
    expect(screen.getByText("Thread 2")).toBeVisible()
    expect(screen.getByText("Thread 3")).toBeVisible()
    fireEvent.click(
      screen.getByText(en.Folder.sidebar.lab.running, { selector: "summary" })
    )
    expect(screen.queryByText("Thread 3")).toBeNull()
    expect(screen.queryByText("Thread 2")).toBeNull()
    fireEvent.click(
      screen.getByText(en.Folder.sidebar.lab.running, { selector: "summary" })
    )
    expect(screen.getAllByText(/^Thread /).map((e) => e.textContent)).toEqual([
      "Thread 1",
      "Thread 0",
      "Thread 3",
      "Thread 2",
    ])
    expect(container.querySelector("[data-lab-pinned-divider]")).toBeNull()
    expect(container.querySelector("[data-lab-toolbar-divider]")).toBeNull()
    act(() =>
      useAppWorkspaceStore.getState().updateConversationLocal(4, {
        pinned_at: "2026-11-24T10:00:00Z",
      })
    )
    const pin = screen
      .getByText("Thread 0")
      .closest("button")
      ?.querySelector(".lucide-pin")
    expect(pin?.parentElement).toContainElement(screen.getByText("Thread 0"))
    expect(container.querySelector("[data-sidebar-actions] > hr")).toHaveClass(
      "absolute",
      "inset-x-4",
      "border-sidebar-border/60"
    )
    const divider = container.querySelector("[data-lab-pinned-divider]")
    expect(divider).toHaveClass("border-sidebar-border/60")
    expect(divider?.previousElementSibling).toHaveTextContent("Thread 0")
    expect(divider?.nextElementSibling).toHaveTextContent("Thread 1")
    act(() =>
      useAppWorkspaceStore.getState().updateConversationLocal(4, {
        pinned_at: null,
      })
    )
    expect(container.querySelector("[data-lab-pinned-divider]")).toBeNull()
    expect(container.querySelector("[data-lab-toolbar-divider]")).toBeNull()
    expect(screen.queryByRole("searchbox")).toBeNull()
    expect(container).not.toHaveTextContent(/1124｜|自动｜/)
    expect(container.querySelector("summary")).not.toBeNull()
  } finally {
    live.selected = null
    localStorage.removeItem("maxcode:lab-shelf:running")
    useAppWorkspaceStore.setState(previous)
  }
})

it("opens running and shows the empty settled shelf on mobile", () => {
  const previous = useAppWorkspaceStore.getState()
  const c = {
    id: 42,
    title: "Running on mobile",
    status: "in_progress",
    kind: "regular",
    agent_type: "codex",
    created_at: "2026-11-01",
    updated_at: "2026-11-01",
  } as DbConversationSummary
  localStorage.setItem("maxcode:lab-shelf:running", "0")
  useAppWorkspaceStore.setState({
    conversations: [c],
    conversationsLoading: false,
  })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab mobile />
      </NextIntlClientProvider>
    )
    const running = screen.getByText(en.Folder.sidebar.lab.running, {
      selector: "summary",
    })
    expect(running.closest("details")).toHaveAttribute("open")
    expect(screen.getByText(c.title!)).toBeVisible()
    const finished = screen.getByText(en.Folder.sidebar.lab.finished, {
      selector: "summary",
    })
    expect(finished).toHaveTextContent(en.Folder.sidebar.lab.finished + "0")
    expect(finished.querySelector(".lucide-archive")).toBeVisible()
    expect(finished.closest("details")).not.toHaveAttribute("open")
    act(() => {
      useAppWorkspaceStore
        .getState()
        .applyConversationUpsert({ ...c, lab_settled_at: Date.now() })
    })
    expect(finished).toHaveTextContent(en.Folder.sidebar.lab.finished + "1")
    fireEvent.click(finished)
    expect(screen.getByText(c.title!)).toBeVisible()
  } finally {
    localStorage.removeItem("maxcode:lab-shelf:finished")
    localStorage.removeItem("maxcode:lab-shelf:running")
    useAppWorkspaceStore.setState(previous)
  }
})

it("offers only future snooze presets, in time order, once per minute", () => {
  const now = new Date("2026-11-22T16:00:00+08:00")
  const choices = snoozePresets(now.getTime())
  expect(choices.map((p) => p.key)).toEqual([
    "oneHour",
    "tonight",
    "threeHours",
    "tomorrow",
  ])
  expect(new Date(choices[3].at).toISOString()).toBe("2026-11-23T01:00:00.000Z")
  expect(
    snoozePresets(new Date("2026-11-23T19:00:00+08:00").getTime()).map(
      (p) => p.key
    )
  ).toEqual(["oneHour", "threeHours", "tomorrow", "nextWeek"])
})

it.each([
  { remembered: 96, activeFolderId: 95, expected: 96 },
  { remembered: "chat", activeFolderId: 95, expected: null },
  { remembered: 99, activeFolderId: 96, expected: 96 },
  { remembered: null, activeFolderId: 96, expected: 96 },
  { remembered: null, activeFolderId: null, expected: null },
])(
  "starts directly with last creation $remembered and active folder $activeFolderId",
  ({ remembered, activeFolderId, expected }) => {
    const key = "maxcode:last-new-conversation-context:v1"
    const priorContext = localStorage.getItem(key)
    localStorage.removeItem(key)
    const previous = useAppWorkspaceStore.getState()
    const previousTabs = tabStore.getState()
    const openProject = {
      id: 95,
      name: "Open project",
      path: "/open-project",
      git_branch: null,
      default_agent_type: null,
      last_opened_at: "2026-11-10",
      sort_order: 2,
      color: "inherit",
      parent_id: null,
      kind: "regular",
      alias: null,
      group_id: null,
    } satisfies FolderDetail
    const worktree = {
      ...openProject,
      id: 96,
      name: "Open worktree",
      path: "/open-worktree",
      parent_id: openProject.id,
      sort_order: 3,
    }
    useAppWorkspaceStore.setState({
      folders: [openProject, worktree],
      allFolders: [openProject, worktree],
      activeFolderId,
    })
    try {
      render(
        <NextIntlClientProvider locale="en" messages={en}>
          <ConversationLab />
        </NextIntlClientProvider>
      )
      if (remembered !== null) {
        saveLastNewConversationContext(
          typeof remembered === "number"
            ? { kind: "folder", folderId: remembered }
            : { kind: "chat" }
        )
      }
      fireEvent.click(
        screen.getByRole("button", { name: en.Folder.sidebar.newChat })
      )
      expect(screen.queryByRole("combobox")).toBeNull()
      expect(screen.queryByRole("button", { name: "Add project" })).toBeNull()
      const { activeTabId, rawTabs } = tabStore.getState()
      expect(rawTabs.find((tab) => tab.id === activeTabId)).toMatchObject({
        ...(expected === null
          ? { isChat: true }
          : { folderId: expected, workingDir: worktree.path }),
        conversationId: null,
      })
    } finally {
      if (priorContext === null) localStorage.removeItem(key)
      else localStorage.setItem(key, priorContext)
      act(() => {
        useAppWorkspaceStore.setState(previous)
        tabStore.setState(previousTabs)
      })
    }
  }
)

it("shows a compact snoozed row, wakes it and lets the user undo settlement", async () => {
  const previous = useAppWorkspaceStore.getState()
  const previousTabs = tabStore.getState()
  const c = {
    id: 431,
    title: "Demo",
    folder_id: 1,
    kind: "regular",
    status: "pending_review",
    agent_type: "codex",
    created_at: "2026-01-01",
    updated_at: "2026-01-01",
  } as DbConversationSummary
  const save = vi
    .spyOn(api, "updateLabSettlement")
    .mockImplementation(async (id, at) => {
      expect(id).toBe(c.id)
      useAppWorkspaceStore
        .getState()
        .applyConversationUpsert({ ...c, lab_settled_at: at })
    })
  localStorage.setItem(labKey(c), String(Date.now() + 3600000))
  useAppWorkspaceStore.setState({
    conversations: [c],
    conversationsLoading: false,
  })
  try {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    fireEvent.click(screen.getByText("Snoozed"))
    const shelf = container.querySelector("details")!
    expect(shelf.textContent).not.toContain("Chat")
    fireEvent.click(screen.getByRole("button", { name: "Wake thread now" }))
    await flushSnooze()
    expect(container.querySelector("summary")).toBeNull()
    expect(
      screen.queryByRole("button", { name: "Dismiss wake notification" })
    ).toBeNull()
    await flushSnooze()
    expect(localStorage.getItem(labKey(c))).toBeNull()
    const settle = screen.getByRole("button", { name: "Settle thread" })
    const snooze = screen.getByRole("button", { name: "Snooze thread" })
    expect(settle.parentElement?.classList.contains("bg-sidebar")).toBe(false)
    expect(settle.parentElement).not.toHaveClass(
      "group-has-[:focus-visible]/row:opacity-100"
    )
    expect(settle.parentElement).not.toHaveClass(
      "group-focus-within/row:opacity-100"
    )
    for (const action of [snooze, settle]) {
      expect(action).toHaveAttribute("tabindex", "-1")
      expect(action.classList.contains("hover:bg-transparent")).toBe(true)
    }
    act(() => {
      tabStore.getState().openTab(c.folder_id, c.id, c.agent_type)
    })
    expect(
      tabStore.getState().rawTabs.some((tab) => tab.conversationId === c.id)
    ).toBe(true)
    save.mockRejectedValueOnce(new Error("offline"))
    fireEvent.click(settle)
    await flushSnooze()
    expect(
      tabStore.getState().rawTabs.some((tab) => tab.conversationId === c.id)
    ).toBe(true)
    fireEvent.click(settle)
    expect(save).toHaveBeenCalledWith(c.id, expect.any(Number))
    await flushSnooze()
    expect(
      tabStore.getState().rawTabs.some((tab) => tab.conversationId === c.id)
    ).toBe(false)
    const finished = screen.getByText(en.Folder.sidebar.lab.finished, {
      selector: "summary",
    })
    expect(finished.closest("details")).not.toHaveAttribute("open")
    fireEvent.click(finished)
    expect(localStorage.getItem("maxcode:lab-shelf:finished")).toBe("1")
    act(() => {
      tabStore.getState().openTab(c.folder_id, c.id, c.agent_type)
    })
    fireEvent.click(screen.getByRole("button", { name: "Un-settle thread" }))
    await flushSnooze()
    expect(localStorage.getItem(labKey(c))).toBeNull()
    expect(save).toHaveBeenLastCalledWith(c.id, 0)
    expect(
      tabStore.getState().rawTabs.some((tab) => tab.conversationId === c.id)
    ).toBe(true)
  } finally {
    tabStore.setState(previousTabs)
    save.mockRestore()
    localStorage.removeItem(labKey(c))
    localStorage.removeItem("maxcode:lab-shelf:snoozed")
    localStorage.removeItem("maxcode:lab-shelf:finished")
    useAppWorkspaceStore.setState(previous)
  }
})

it("rechecks a viewed wake after the first server revision matches the local cache", async () => {
  const workspace = useAppWorkspaceStore.getState()
  const unread = useConversationUnreadStore.getState()
  const c = {
    id: 431,
    created_at: "2026-11-25",
    kind: "regular",
  } as DbConversationSummary
  useAppWorkspaceStore.setState({ conversations: [c] })
  useConversationUnreadStore.setState({ viewedIds: new Set([c.id]) })
  localStorage.setItem(labKey(c), "woken")
  snoozeBackend.values.set(c.id, {
    conversation_id: c.id,
    mark: "woken",
    revision: 4,
  })
  const { unmount } = render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ConversationLabProvider>
        <span />
      </ConversationLabProvider>
    </NextIntlClientProvider>
  )
  try {
    await flushSnooze()
    expect(snoozeBackend.values.get(c.id)).toMatchObject({
      mark: null,
      revision: 5,
    })
    expect(localStorage.getItem(labKey(c))).toBeNull()
  } finally {
    unmount()
    localStorage.removeItem(labKey(c))
    useConversationUnreadStore.setState(unread)
    useAppWorkspaceStore.setState(workspace)
  }
})

it("shows a wake badge when the snooze timer expires and after reopening the lab", async () => {
  vi.useFakeTimers()
  const previous = useAppWorkspaceStore.getState()
  const c = {
    id: 432,
    title: "Wake later",
    folder_id: 1,
    kind: "regular",
    status: "pending_review",
    agent_type: "codex",
    created_at: "2026-01-01",
    updated_at: "2026-01-01",
  } as DbConversationSummary
  const view = (
    <NextIntlClientProvider locale="en" messages={en}>
      <ConversationLab />
    </NextIntlClientProvider>
  )
  try {
    localStorage.setItem(labKey(c), String(Date.now() + 1000))
    useAppWorkspaceStore.setState({
      conversations: [c],
      conversationsLoading: false,
    })
    const { unmount } = render(view)
    await flushSnooze()
    expect(screen.queryByText("Woke up")).toBeNull()
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(
      screen.getByRole("button", { name: "Dismiss wake notification" })
    ).toBeTruthy()
    unmount()
    render(view)
    const dismiss = screen.getByRole("button", {
      name: "Dismiss wake notification",
    })
    expect(dismiss).toBeVisible()
    const settle = screen.getByRole("button", { name: "Settle thread" })
    expect(settle.parentElement).toHaveClass("self-end")
    expect(dismiss.parentElement).not.toBe(settle.parentElement)
    fireEvent.click(dismiss)
    await flushSnooze()
    expect(localStorage.getItem(labKey(c))).toBeNull()
    expect(
      screen.queryByRole("button", { name: "Dismiss wake notification" })
    ).toBeNull()
  } finally {
    localStorage.removeItem(labKey(c))
    useAppWorkspaceStore.setState(previous)
    vi.useRealTimers()
  }
})

it("keeps all projects in the list without a project filter", () => {
  const previous = useAppWorkspaceStore.getState()
  const allFolders = [
    { id: 91, name: "Alpha", path: "/alpha" },
    { id: 92, name: "Bravo", path: "/bravo" },
  ] as FolderDetail[]
  const conversations = allFolders.map((f) => ({
    id: f.id,
    folder_id: f.id,
    agent_type: "codex",
    title: f.name + " chat",
    status: "pending_review",
    kind: "regular",
    updated_at: "2026-11-10",
    created_at: "2026-11-10",
  })) as DbConversationSummary[]
  useAppWorkspaceStore.setState({ allFolders, conversations })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    expect(
      screen.queryByRole("button", { name: "Filter by project" })
    ).toBeNull()
    expect(screen.getByText("Alpha chat")).toBeVisible()
    expect(screen.getByText("Bravo chat")).toBeVisible()
  } finally {
    useAppWorkspaceStore.setState(previous)
  }
})

it("uses plain project text in time view regardless of folder color", async () => {
  const previous = useAppWorkspaceStore.getState()
  const folder = {
    id: 93,
    name: "Project",
    path: "/project",
    git_branch: null,
    default_agent_type: null,
    last_opened_at: "2026-11-10",
    sort_order: 0,
    color: "inherit",
    parent_id: null,
    kind: "regular",
    alias: null,
    group_id: null,
  } satisfies FolderDetail
  const conversation = {
    id: 93,
    folder_id: folder.id,
    agent_type: "codex",
    title: "Project session",
    status: "pending_review",
    kind: "regular",
    updated_at: "2026-11-10",
    created_at: "2026-11-10",
  } as DbConversationSummary
  const getFolder = vi.spyOn(api, "getFolder")
  useAppWorkspaceStore.setState({
    allFolders: [folder],
    conversations: [conversation],
    conversationsLoading: false,
  })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    const row = screen.getByRole("button", { name: /Project session/ })
    const expectProjectText = (entry: HTMLElement) => {
      expect(entry.querySelector(".lucide-folder")).toBeNull()
      const title = within(entry).getByText("Project session")
      const project = within(entry).getByText("Project")
      expect(title.compareDocumentPosition(project)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      )
      expect(entry.querySelector("time")).toHaveAttribute(
        "datetime",
        conversation.updated_at
      )
    }
    expectProjectText(row)
    getFolder.mockResolvedValue({ ...folder, color: "blue" })
    await act(() => useAppWorkspaceStore.getState().refreshFolder(folder.id))
    expectProjectText(row)
    getFolder.mockResolvedValue(folder)
    await act(() => useAppWorkspaceStore.getState().refreshFolder(folder.id))
    expectProjectText(screen.getByRole("button", { name: /Project session/ }))
  } finally {
    getFolder.mockRestore()
    useAppWorkspaceStore.setState(previous)
  }
})

it.each(["律总管", "AI外呼", "MaxCode", "A", "GKD-青桔定制"])(
  "shows a neutral folder icon for %s, retaining chat bubbles for projectless sessions",
  (name) => {
    const { container, rerender } = render(
      <LabProjectBadge name={name} folderColor="blue" />
    )
    const icon = container.querySelector("svg")
    expect(icon).toHaveClass("lucide-folder", "size-3", "text-muted-foreground")
    expect(icon).toHaveAttribute("fill", "none")
    expect(icon).toHaveAttribute("aria-hidden", "true")
    expect(icon).not.toHaveAttribute("style")
    expect(container.querySelector("text")).toBeNull()
    rerender(<LabProjectBadge name={null} />)
    expect(container.querySelector("svg")).toHaveClass(
      "lucide-message-square",
      "size-3"
    )
  }
)

it("remembers a collapsed pinned section across layouts and remounts", () => {
  const previous = useAppWorkspaceStore.getState()
  const key = "maxcode:lab-shelf:pinned"
  const layoutKey = "maxcode:lab-layout"
  const saved = localStorage.getItem(key)
  const layout = localStorage.getItem(layoutKey)
  localStorage.removeItem(key)
  localStorage.setItem(layoutKey, "time")
  const conversations = ["First pin", "Second pin", "Ordinary"].map(
    (title, index) => ({
      id: 400 + index,
      title,
      kind: "chat",
      agent_type: "codex",
      status: "pending_review",
      created_at: "2026-11-01",
      updated_at: "2026-11-02",
      pinned_at: index < 2 ? "2026-11-0" + (index + 1) : null,
    })
  ) as DbConversationSummary[]
  live.selected = conversations[0].id
  useAppWorkspaceStore.setState({ conversations, conversationsLoading: false })
  const view = (
    <NextIntlClientProvider locale="en" messages={en}>
      <ConversationLab />
    </NextIntlClientProvider>
  )
  const header = () =>
    screen.getByText(en.Folder.sidebar.sectionPinned, { selector: "summary" })
  try {
    const { unmount, rerender } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab mobile />
      </NextIntlClientProvider>
    )
    const compose = screen.getByRole("button", {
      name: en.Folder.sidebar.newChat,
    })
    expect(compose).toHaveClass(
      "h-8",
      "px-2.5",
      "gap-2",
      "border-0",
      "text-[0.8125rem]",
      "text-[#404040]"
    )
    expect(compose.closest("[data-sidebar-actions]")).toHaveClass(
      "ps-1.5",
      "pe-1.5",
      "pb-3.5"
    )
    expect(compose.nextElementSibling).toHaveClass("h-10", "-my-1", "w-8")
    expect(header().lastElementChild).toHaveClass("size-3")
    expect(header()).toHaveClass(
      "min-h-10",
      "px-2",
      "gap-2",
      "text-xs",
      "text-muted-foreground"
    )
    rerender(view)
    expect(compose.closest("[data-sidebar-actions]")).toHaveClass(
      "pe-2",
      "pb-3"
    )
    expect(compose.nextElementSibling?.nextElementSibling).toHaveClass(
      "bottom-1.5"
    )
    expect(header()).not.toHaveClass("min-h-10")
    expect(header()).toHaveTextContent("Pinned2")
    expect(header().closest("details")).toHaveAttribute("open")
    expect(screen.getAllByText(/ pin$/).map((el) => el.textContent)).toEqual([
      "Second pin",
      "First pin",
    ])
    fireEvent.click(header())
    expect(screen.queryByText(/ pin$/)).toBeNull()
    expect(screen.getByText("Ordinary")).toBeVisible()
    fireEvent.click(
      screen.getByRole("button", {
        name: en.Folder.sidebar.lab.switchToProject,
      })
    )
    expect(header().closest("details")).not.toHaveAttribute("open")
    expect(screen.queryByText(/ pin$/)).toBeNull()
    unmount()
    render(view)
    expect(header().closest("details")).not.toHaveAttribute("open")
    const unpin = (id: number) =>
      act(() => {
        useAppWorkspaceStore
          .getState()
          .updateConversationLocal(id, { pinned_at: null })
      })
    unpin(401)
    expect(header()).toHaveTextContent("Pinned1")
    expect(screen.getByText("Second pin")).toBeVisible()
    fireEvent.click(header())
    expect(screen.getByText("First pin")).toBeVisible()
    expect(localStorage.getItem(key)).toBe("1")
    unpin(400)
    expect(
      screen.queryByText(en.Folder.sidebar.sectionPinned, {
        selector: "summary",
      })
    ).toBeNull()
  } finally {
    live.selected = null
    act(() => useAppWorkspaceStore.setState(previous))
    if (saved === null) localStorage.removeItem(key)
    else localStorage.setItem(key, saved)
    if (layout === null) localStorage.removeItem(layoutKey)
    else localStorage.setItem(layoutKey, layout)
  }
})

it("keeps pinned lab conversations outside the time range in the list", () => {
  const previous = useAppWorkspaceStore.getState()
  const saved = localStorage.getItem(DATE_FILTER_STORAGE_KEY)
  const previousView = localStorage.getItem("workspace:sidebar-view")
  const previousLabFilter = localStorage.getItem(LAB_DATE_FILTER_STORAGE_KEY)
  localStorage.setItem("workspace:sidebar-view", "lab")
  localStorage.removeItem(LAB_DATE_FILTER_STORAGE_KEY)
  localStorage.setItem(
    DATE_FILTER_STORAGE_KEY,
    JSON.stringify({
      preset: "custom",
      start: "2026-11-10",
      end: "2026-11-10",
      startTime: "09:00:00",
      endTime: "10:00:59",
      range: true,
    })
  )
  const conversations = ["08:59:59", "09:00:00", "10:00:59", "10:01:00"].map(
    (time, id) => ({
      id: id + 1,
      kind: "chat",
      agent_type: "codex",
      title: "Thread " + time,
      status: "pending_review",
      created_at: "2026-11-01",
      updated_at: "2026-11-10T" + time,
      pinned_at: id === 0 ? "2026-11-10T08:59:59" : null,
    })
  ) as DbConversationSummary[]
  useAppWorkspaceStore.setState({ conversations })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SidebarNavigationProvider>
          <RecentDateFilter />
          <ConversationLab />
        </SidebarNavigationProvider>
      </NextIntlClientProvider>
    )
    expect(screen.getAllByText(/^Thread /).map((e) => e.textContent)).toEqual([
      "Thread 08:59:59",
      "Thread 10:00:59",
      "Thread 09:00:00",
    ])
    expect(screen.getByText("Thread 08:59:59")).toBeVisible()
    expect(screen.queryByText("Thread 10:01:00")).toBeNull()

    act(() => {
      useAppWorkspaceStore.getState().updateConversationLocal(1, {
        pinned_at: null,
      })
    })
    expect(screen.queryByText("Thread 08:59:59")).toBeNull()
    expect(screen.getAllByText(/^Thread /)).toHaveLength(2)
    const date = screen.getByRole("button", { name: "Filter by date" })
    fireEvent.click(date)
    fireEvent.click(screen.getByRole("button", { name: "All time" }))
    fireEvent.click(date)
    expect(screen.getAllByText(/^Thread /)).toHaveLength(4)
    expect(screen.getByText("Thread 10:01:00")).toBeVisible()
  } finally {
    useAppWorkspaceStore.setState(previous)
    if (previousView === null) localStorage.removeItem("workspace:sidebar-view")
    else localStorage.setItem("workspace:sidebar-view", previousView)
    if (previousLabFilter === null)
      localStorage.removeItem(LAB_DATE_FILTER_STORAGE_KEY)
    else localStorage.setItem(LAB_DATE_FILTER_STORAGE_KEY, previousLabFilter)
    if (saved === null) localStorage.removeItem(DATE_FILTER_STORAGE_KEY)
    else localStorage.setItem(DATE_FILTER_STORAGE_KEY, saved)
  }
})

vi.mock("@/contexts/todos-view-context", () => ({
  useOptionalTodosView: () => ({ state: { mode: "personal" } }),
}))

it("offers standard conversation actions and confirms deletion on the selected row", async () => {
  const previous = useAppWorkspaceStore.getState()
  const c = {
    id: 901,
    title: "Menu target",
    folder_id: 5,
    kind: "regular",
    status: "pending_review",
    agent_type: "codex",
    created_at: "2026-11-24",
    updated_at: "2026-11-24",
  } as DbConversationSummary
  useAppWorkspaceStore.setState({
    conversations: [c],
    conversationsLoading: false,
  })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    fireEvent.contextMenu(screen.getByText("Menu target"))
    const items = await screen.findAllByRole("menuitem")
    expect(
      screen.queryByRole("menuitem", { name: "Mark as completed" })
    ).toBeNull()
    expect(
      items.some((item) => item.textContent?.includes("Filter by project"))
    ).toBe(false)
    for (const item of items)
      expect(item.firstElementChild?.tagName).toBe("svg")
    for (const name of [
      en.Folder.sidebar.lab.finish,
      en.Todos.title,
      en.Folder.sessionDetails.menuLabel,
    ]) {
      expect(await screen.findByRole("menuitem", { name })).toBeTruthy()
    }
    fireEvent.click(
      screen.getByRole("menuitem", { name: en.Folder.conversationCard.delete })
    )
    expect((await screen.findByRole("alertdialog")).textContent).toContain(
      "Menu target"
    )
    fireEvent.click(
      screen.getByRole("button", { name: en.Folder.conversationCard.cancel })
    )
    expect(useAppWorkspaceStore.getState().conversations).toContain(c)
  } finally {
    useAppWorkspaceStore.setState(previous)
  }
})

it("uses actual requests and terminal failures for priority and early wake", async () => {
  const { labConnectionSignal, shouldWakeLabSnooze } =
    await import("@/lib/conversation-lab-status")
  const conn = {
    status: "prompting",
    connectionId: "agent",
    pendingQuestion: { tool_call_id: "q" },
    sessionFailures: [],
  } as unknown as import("@/contexts/acp-connections-context").ConnectionState
  const question = labConnectionSignal(conn)
  expect(question?.kind).toBe("input")
  expect(shouldWakeLabSnooze(question, question?.edge)).toBe(false)
  expect(shouldWakeLabSnooze(question, "older")).toBe(true)
  const approval = labConnectionSignal({
    ...conn,
    pendingPermission: { request_id: "p", options: [], tool_call: null },
  })
  expect(approval?.kind).toBe("approval")
  const failed = labConnectionSignal({
    ...conn,
    status: "error",
    pendingQuestion: null,
    sessionFailures: [
      { id: "f", revision: 1, category: "limit", severity: "error", title: "" },
    ],
  })
  expect(failed?.kind).toBe("limited")
  expect(shouldWakeLabSnooze(failed, failed?.edge)).toBe(false)
  expect(
    shouldWakeLabSnooze(
      labConnectionSignal({ ...conn, pendingQuestion: null }),
      undefined
    )
  ).toBe(false)
})

it("returns a snoozed parent for a child approval and dismisses the wake without opening it", async () => {
  const previous = useAppWorkspaceStore.getState()
  const tabs = tabStore.getState().rawTabs
  const parent = {
    id: 790,
    title: "Parent",
    kind: "regular",
    agent_type: "codex",
    status: "pending_review",
    created_at: "2026-11-15",
    updated_at: "2026-11-24",
  } as DbConversationSummary
  const child = {
    ...parent,
    id: 791,
    parent_id: 790,
    kind: "delegate" as const,
  }
  const childKey = "child-791"
  localStorage.setItem(labKey(parent), String(Date.now() + 3600000))
  useAppWorkspaceStore.setState({ conversations: [parent, child] })
  tabStore.setState({ rawTabs: [] })
  try {
    const { unmount } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    await flushSnooze()
    expect(screen.getByText("Snoozed")).toBeTruthy()
    act(() => {
      live.connections.set(childKey, {
        status: "prompting",
        connectionId: childKey,
        pendingPermission: { request_id: "p" },
      } as ConnectionState)
      live.listeners.get(childKey)?.()
    })
    await flushSnooze()
    expect(screen.getByText("Approval")).toBeTruthy()
    expect(screen.queryByText("Snoozed")).toBeNull()
    expect(screen.queryByRole("button", { name: "Snooze thread" })).toBeNull()
    act(() => {
      live.connections.delete(childKey)
      live.listeners.get(childKey)?.()
    })
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss wake notification" })
    )
    await flushSnooze()
    expect(localStorage.getItem(labKey(parent))).toBeNull()
    expect(live.connections.size).toBe(0)
    unmount()
  } finally {
    localStorage.removeItem(labKey(parent))
    live.connections.clear()
    tabStore.setState({ rawTabs: tabs })
    useAppWorkspaceStore.setState(previous)
  }
})

it("uses the shared sidebar scrollbar for the list and shelves", () => {
  const lab = source("src/components/conversations/conversation-lab.tsx")
  expect(lab).toContain("<ScrollArea")
  expect(lab.match(/<LabScrollArea\b/g)).toHaveLength(2)
  expect(lab).not.toMatch(/overflow-(?:y-)?auto/)
})

it("limits mounted rows and keeps the full time and project lists scrollable", async () => {
  const previous = useAppWorkspaceStore.getState()
  const key = "maxcode:lab-layout"
  const layout = localStorage.getItem(key)
  localStorage.setItem(key, "time")
  const area = vi
    .spyOn(scrollArea, "ScrollArea")
    .mockImplementation(({ children, onViewportRef }) => (
      <div data-viewport="" ref={onViewportRef}>
        {children}
      </div>
    ))
  const measure = stubVirtualViewport("[data-viewport]", 48)
  const stamp = "2026-12-01"
  const conversations = Array.from({ length: 500 }, (_, index) => ({
    id: 500 - index,
    folder_id: 1,
    kind: "regular",
    title: "Row " + index,
    agent_type: "codex",
    created_at: stamp,
    updated_at: stamp,
    pinned_at: index === 0 ? stamp : null,
  })) as DbConversationSummary[]
  useAppWorkspaceStore.setState({
    conversations,
    allFolders: [{ id: 1, name: "Project", path: "/demo" } as FolderDetail],
  })
  try {
    const view = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    const viewport = view.container.querySelector("[data-viewport]")!
    const scroll = async (top: number) => {
      // virtua binds the external viewport in a microtask.
      await act(async () => {
        await Promise.resolve()
      })
      fireEvent.scroll(viewport, { target: { scrollTop: top } })
      act(measure)
      act(measure)
    }
    await scroll(0)
    expect(screen.getAllByText(/^Row /).length).toBeLessThan(40)
    expect(screen.getByText("Row 1")).toBeVisible()
    expect(screen.queryByText("Row 200")).toBeNull()
    const focused = screen.getByText("Row 4").closest("button")!
    act(() => focused.focus())
    await scroll(200 * 48)
    expect(focused).toHaveFocus()
    expect(screen.getByText("Row 3")).toBeInTheDocument()
    expect(screen.getByText("Row 5")).toBeInTheDocument()
    expect(screen.getByText("Row 200")).toBeVisible()
    expect(
      viewport.querySelector("[data-lab-pinned-divider]")
    ).toBeInTheDocument()
    await scroll(0)
    fireEvent.click(
      screen.getByRole("button", {
        name: en.Folder.sidebar.lab.switchToProject,
      })
    )
    await scroll(0)
    const header = screen.getByRole("button", { name: "Project" })
    fireEvent.click(header)
    expect(screen.queryByText("Row 1")).toBeNull()
    fireEvent.click(header)
    await scroll(490 * 48)
    expect(screen.getByText("Row 490")).toBeVisible()
    expect(screen.getAllByText(/^Row /).length).toBeLessThan(40)
    view.unmount()
  } finally {
    area.mockRestore()
    vi.unstubAllGlobals()
    if (layout === null) localStorage.removeItem(key)
    else localStorage.setItem(key, layout)
    act(() => useAppWorkspaceStore.setState(previous))
  }
})

it("shows recent sessions in update order without draggable rows", () => {
  const previous = useAppWorkspaceStore.getState()
  const orderKey = "maxcode:lab-row-order"
  const previousOrder = localStorage.getItem(orderKey)
  const [older, newer] = [1, 2].map((day) => ({
    id: 9100 + day,
    folder_id: 1,
    title: day === 1 ? "Older thread" : "Newer thread",
    kind: "regular",
    agent_type: "codex",
    status: "pending_review",
    created_at: "2026-11-01",
    updated_at: "2026-11-0" + day,
  })) as DbConversationSummary[]
  localStorage.setItem(orderKey, JSON.stringify([labKey(older), labKey(newer)]))
  useAppWorkspaceStore.setState({ conversations: [older, newer] })
  try {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    const first = screen.getByText("Newer thread")
    const second = screen.getByText("Older thread")
    expect(first.compareDocumentPosition(second)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
    expect(container.querySelector("[draggable=true]")).toBeNull()
  } finally {
    if (previousOrder === null) localStorage.removeItem(orderKey)
    else localStorage.setItem(orderKey, previousOrder)
    act(() => useAppWorkspaceStore.setState(previous))
  }
})

it("starts project and chat drafts without opening the picker or expanding the group", () => {
  const workspace = useAppWorkspaceStore.getState()
  const tabs = tabStore.getState()
  const key = "maxcode:lab-layout"
  const saved = localStorage.getItem(key)
  localStorage.setItem(key, "time")
  const root = { id: 91, name: "Repo", alias: "MaxCode", path: "/repo" }
  const allFolders = [
    root,
    { id: 92, name: "Worktree", parent_id: root.id, path: "/work" },
    { id: 93, name: "Other", path: "/other" },
  ] as FolderDetail[]
  const conversations = [92, 93, 0].map((id) => ({
    id: id + 100,
    folder_id: id,
    kind: id ? "regular" : "chat",
    title: "Session " + id,
    agent_type: "codex",
    status: "pending_review",
    created_at: "2026-11-01",
    updated_at: "2026-11-01",
  })) as DbConversationSummary[]
  useAppWorkspaceStore.setState({
    allFolders,
    conversations,
    conversationsLoading: false,
  })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    const button = (name: string) => screen.getByRole("button", { name })
    expect(screen.queryByRole("button", { name: /New thread in/ })).toBeNull()
    fireEvent.click(button(en.Folder.sidebar.lab.switchToProject))
    expect(
      screen.getAllByRole("button", { name: /New thread in/ })
    ).toHaveLength(3)
    const header = button("MaxCode")
    fireEvent.click(header)
    expect(header).toHaveAttribute("aria-expanded", "false")
    const add = button("New thread in MaxCode")
    expect(add.parentElement).toBe(header.parentElement)
    expect(add.querySelector(".lucide-plus")).not.toBeNull()
    expect(add).toHaveClass(
      "opacity-0",
      "group-hover/project:opacity-100",
      "group-focus-within/project:opacity-100",
      "[@media(hover:none)]:opacity-100"
    )
    fireEvent.click(add)
    expect(header).toHaveAttribute("aria-expanded", "false")
    expect(screen.queryByRole("combobox")).toBeNull()
    const { activeTabId, rawTabs } = tabStore.getState()
    expect(rawTabs.find((tab) => tab.id === activeTabId)).toMatchObject({
      folderId: root.id,
      workingDir: root.path,
      conversationId: null,
    })
    expect(button("Other")).toHaveAttribute("aria-expanded", "true")
    const chatHeader = button("Chat")
    fireEvent.click(chatHeader)
    const chatAdd = button("New thread in Chat")
    expect(chatAdd.querySelector(".lucide-plus")).not.toBeNull()
    fireEvent.click(chatAdd)
    expect(chatHeader).toHaveAttribute("aria-expanded", "false")
    expect(screen.queryByRole("combobox")).toBeNull()
    const state = tabStore.getState()
    expect(
      state.rawTabs.find((tab) => tab.id === state.activeTabId)
    ).toMatchObject({
      folderId: 0,
      isChat: true,
      conversationId: null,
    })
  } finally {
    act(() => {
      useAppWorkspaceStore.setState(workspace)
      tabStore.setState(tabs)
    })
    if (saved === null) localStorage.removeItem(key)
    else localStorage.setItem(key, saved)
  }
})

it("switches only recent rows between title-first time order and collapsible root projects, and remembers the layout", () => {
  const workspace = useAppWorkspaceStore.getState()
  const unread = useConversationUnreadStore.getState()
  const layoutKey = "maxcode:lab-layout"
  const saved = localStorage.getItem(layoutKey)
  localStorage.setItem(layoutKey, "unknown-layout")
  const folder = { id: 91, name: "Repo", alias: "MaxCode", path: "/repo" }
  const allFolders = [
    folder,
    { id: 92, name: "Worktree", parent_id: folder.id, path: "/work" },
    { id: 93, name: "Other", path: "/other" },
  ] as FolderDetail[]
  const row = (id: number, title: string, folderId = 91) =>
    ({
      id,
      title,
      folder_id: folderId,
      kind: folderId ? "regular" : "chat",
      agent_type: "codex",
      status: "pending_review",
      created_at: "2026-11-01",
      updated_at: "2026-11-0" + id,
    }) as DbConversationSummary
  const conversations = [
    { ...row(1, "Pinned session"), pinned_at: "2026-11-02" },
    row(2, "Thread root"),
    row(3, "Thread chat", 0),
    row(4, "Thread worktree", 92),
    { ...row(5, "Running item"), status: "in_progress" as const },
    row(6, "Unread item", 92),
    { ...row(7, "Settled item"), lab_settled_at: 1234 },
    row(8, "Other result", 93),
  ]
  const view = (
    <NextIntlClientProvider locale="en" messages={en}>
      <ConversationLab />
    </NextIntlClientProvider>
  )
  const { switchToTime, switchToProject } = en.Folder.sidebar.lab
  const button = (name: string) => screen.getByRole("button", { name })
  const titles = () =>
    screen.getAllByText(/^Thread /).map((el) => el.textContent)
  const timeOrder = ["Thread worktree", "Thread chat", "Thread root"]
  const projectOrder = ["Thread worktree", "Thread root", "Thread chat"]
  useAppWorkspaceStore.setState({
    allFolders,
    conversations,
    conversationsLoading: false,
  })
  useConversationUnreadStore.setState({ unreadIds: new Set([6, 8]) })
  try {
    const { container, unmount } = render(view)
    const toggle = button(switchToProject)
    expect(toggle).toHaveAttribute("title", switchToProject)
    expect(toggle.textContent).toBe("")
    expect(toggle.querySelector(".lucide-clock")).toBeVisible()
    expect(screen.queryByRole("button", { name: switchToTime })).toBeNull()
    expect(titles()).toEqual(timeOrder)
    const main = screen.getByText("Thread worktree").closest("button")!
    // 20px title + 2px gap + 16px metadata + 5px on each side = 48px.
    expect(main).toHaveClass("py-(--lab-row-inset)", "gap-y-0.5")
    expect(main.parentElement).toHaveClass("[--lab-row-inset:0.3125rem]")
    const unreadRow = screen.getByText("Unread item").closest("button")!
    expect(unreadRow.parentElement).toHaveClass("[--lab-row-inset:0.3125rem]")
    expect(unreadRow.querySelector("[data-unread-dot]")).toBeVisible()
    for (const title of ["Pinned session", "Running item"]) {
      expect(
        screen.getByText(title).closest("button")!.parentElement
      ).toHaveClass("[--lab-row-inset:0.4375rem]")
    }
    const meta = main.querySelector("time")!.parentElement!
    expect(main.firstElementChild).toHaveTextContent("Thread worktree")
    expect(meta).toHaveTextContent("MaxCode")
    expect(
      screen.getByText("Thread chat").closest("button")
    ).not.toHaveTextContent("Chat")
    const pinned = screen.getByText("Pinned session").closest("button")
    const shelves = Array.from(container.querySelectorAll("summary"))
    expect(shelves.map((el) => el.textContent)).toEqual([
      en.Folder.sidebar.sectionPinned + "1",
      en.Folder.sidebar.lab.running + "1",
      en.Folder.sidebar.lab.finished + "1",
    ])
    const [, runningHeader] = shelves
    fireEvent.click(runningHeader)
    fireEvent.click(toggle)
    expect(button(switchToTime)).toBe(toggle)
    expect(toggle).toHaveAttribute("title", switchToTime)
    expect(toggle.textContent).toBe("")
    expect(toggle.querySelector(".lucide-folders")).toBeVisible()
    expect(screen.queryByRole("button", { name: switchToProject })).toBeNull()
    expect(titles()).toEqual(projectOrder)
    expect(Array.from(container.querySelectorAll("summary"))).toEqual(shelves)
    expect(runningHeader.closest("details")).not.toHaveAttribute("open")
    expect(screen.getByText("Pinned session").closest("button")).toBe(pinned)
    expect(pinned).toHaveTextContent("MaxCode")
    expect(button("Other")).toHaveAttribute("aria-expanded", "true")
    for (const title of ["Unread item", "Other result"]) {
      const row = screen.getByText(title).closest("button")!
      expect(row.closest("details")).toBeNull()
      expect(row.querySelector("[data-unread-dot]")).toBeVisible()
      expect(row.querySelector("time")).toBeNull()
    }
    expect(button("MaxCode").querySelector(".lucide-folder")).toBeVisible()
    expect(button("Chat").querySelector(".lucide-message-square")).toBeVisible()
    const grouped = screen.getByText("Thread root").closest("button")!
    expect(grouped.parentElement).toHaveClass("[--lab-row-inset:0.4375rem]")
    expect(grouped).not.toHaveTextContent("MaxCode")
    expect(within(grouped).queryByTestId("row-agent-icon")).toBeNull()
    expect(grouped.querySelector("time")).toHaveAttribute(
      "datetime",
      "2026-11-02"
    )
    expect(
      within(grouped.parentElement!).getByRole("button", {
        name: en.Folder.sidebar.lab.finish,
      })
    ).toHaveAttribute("tabindex", "-1")
    fireEvent.click(button("MaxCode"))
    expect(button("MaxCode")).toHaveAttribute("aria-expanded", "false")
    expect(titles()).toEqual(["Thread chat"])
    expect(screen.queryByText("Unread item")).toBeNull()
    fireEvent.click(screen.getByText("Other result"))
    act(() => useConversationUnreadStore.getState().setViewed([6, 8]))
    expect(button("MaxCode")).toHaveAttribute("aria-expanded", "false")
    expect(
      screen.getByText("Other result").closest("button")!.querySelector("time")
    ).toBeVisible()
    fireEvent.click(button("MaxCode"))
    expect(container.querySelector("[data-unread-dot]")).toBeNull()
    expect(
      screen.queryByText(en.Folder.statusLabels.completed, {
        selector: "summary",
      })
    ).toBeNull()
    expect(button("Other")).toHaveAttribute("aria-expanded", "true")
    expect(screen.getByText("Unread item").closest("details")).toBeNull()
    expect(
      screen.getByText(en.Folder.sidebar.lab.finished, { selector: "summary" })
    ).toHaveTextContent(en.Folder.sidebar.lab.finished + "1")
    unmount()
    render(view)
    expect(button(switchToTime).querySelector(".lucide-folders")).toBeVisible()
    expect(titles()).toEqual(projectOrder)
    fireEvent.click(button(switchToTime))
    expect(titles()).toEqual(timeOrder)
    expect(localStorage.getItem(layoutKey)).toBe("time")
  } finally {
    act(() => {
      useAppWorkspaceStore.setState(workspace)
      useConversationUnreadStore.setState(unread)
    })
    if (saved === null) localStorage.removeItem(layoutKey)
    else localStorage.setItem(layoutKey, saved)
  }
})

it("omits agent icons even on hover and focus in mixed-agent conversations", () => {
  const workspace = useAppWorkspaceStore.getState()
  const row = {
    id: 91,
    title: "Selected",
    kind: "chat",
    agent_type: "codex",
    status: "pending_review",
    created_at: "2026-11-01",
    updated_at: "2026-11-01",
  } as DbConversationSummary
  const other = {
    ...row,
    id: 93,
    title: "Different agent",
    agent_type: "claude_code" as const,
    lab_settled_at: 1000,
  }
  live.selected = row.id
  useAppWorkspaceStore.setState({
    conversations: [row, { ...row, id: 92, title: "Idle" }, other],
    conversationsLoading: false,
  })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    const expectNoAgent = (title: string) => {
      const row = screen.getByText(title).closest("button")!
      fireEvent.mouseEnter(row)
      fireEvent.focus(row)
      expect(within(row).queryByTestId("row-agent-icon")).toBeNull()
      fireEvent.blur(row)
      fireEvent.mouseLeave(row)
    }
    expect(screen.getByText("Selected").closest("button")).toHaveAttribute(
      "aria-current",
      "page"
    )
    expectNoAgent("Selected")
    expectNoAgent("Idle")
    act(() =>
      workspace.applyConversationUpsert({
        ...other,
        status: "in_progress",
        lab_settled_at: 0,
      })
    )
    expectNoAgent("Selected")
    expectNoAgent("Idle")
    expectNoAgent("Different agent")
  } finally {
    live.selected = null
    act(() => useAppWorkspaceStore.setState(workspace))
  }
})

it("eases wheel input in every experimental scroll area", async () => {
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ConversationLab mobile />
    </NextIntlClientProvider>
  )

  async function checkWheel(count: number) {
    const viewports = await waitFor(() => {
      const elements = container.querySelectorAll<HTMLElement>(
        "[data-overlayscrollbars-viewport]"
      )
      expect(elements).toHaveLength(count)
      return elements
    })
    for (const viewport of viewports) {
      Object.defineProperties(viewport, {
        scrollHeight: { value: 1000 },
        clientHeight: { value: 100 },
      })
      // OverlayScrollbars initializes before React attaches the wheel handler.
      await waitFor(() => {
        const wheel = new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY: 100,
        })
        fireEvent(viewport, wheel)
        expect(wheel.defaultPrevented).toBe(true)
        expect(viewport.scrollTop).toBe(0)
      })
      await waitFor(() => expect(viewport.scrollTop).toBe(100))
    }
  }

  await checkWheel(2)
})

it("keeps displaying seconds after the run reaches a minute or an hour", async () => {
  const { formatLabWorkingDuration } = await import("@/lib/conversation-lab")
  for (const [seconds, expected] of [
    [-1, "00:00"],
    [0, "00:00"],
    [59.999, "00:59"],
    [60, "01:00"],
    [61, "01:01"],
    [3599, "59:59"],
    [3600, "1:00:00"],
    [7505, "2:05:05"],
  ] as const) {
    expect(formatLabWorkingDuration(seconds * 1000)).toBe(expected)
  }
})

it("opens a draft without filtering ordinary rows again but still reveals a selected settled row", async () => {
  const workspace = useAppWorkspaceStore.getState()
  const pages = vi
    .spyOn(api, "listSettledPage")
    .mockResolvedValue({ total: 1, items: [] })
  const row = {
    id: 8100,
    title: "Current chat",
    kind: "chat",
    agent_type: "codex",
    status: "pending_review",
    lab_settled_at: 0,
    created_at: "2026-11-01",
    updated_at: "2026-11-01",
  } as DbConversationSummary
  const archived = {
    ...row,
    id: 8101,
    title: "Archived chat",
    lab_settled_at: 42,
  }
  const filter = vi.fn(() => false)
  Object.defineProperty(row, "hide_from_conversation_list", { get: filter })
  live.selected = row.id
  useAppWorkspaceStore.setState({
    conversations: [row, archived],
    conversationsLoading: false,
    deferSettled: true,
  })
  const view = () => (
    <NextIntlClientProvider locale="en" messages={en}>
      <ConversationLab />
    </NextIntlClientProvider>
  )
  try {
    const lab = render(view())
    await screen.findByText("Settled", { selector: "summary" })
    expect(filter).toHaveBeenCalled()
    filter.mockClear()
    live.selected = null
    lab.rerender(view())
    expect(filter).not.toHaveBeenCalled()
    expect(screen.queryByText(archived.title)).toBeNull()
    live.selected = archived.id
    lab.rerender(view())
    expect(screen.getByText(archived.title)).toBeInTheDocument()
    live.selected = null
    lab.rerender(view())
    expect(screen.queryByText(archived.title)).toBeNull()
  } finally {
    live.selected = null
    pages.mockRestore()
    act(() => useAppWorkspaceStore.setState(workspace))
  }
})

it("loads only the settled count until expanded, then 10 and 25 without loading the full history", async () => {
  const workspace = useAppWorkspaceStore.getState()
  const key = "maxcode:lab-shelf:finished"
  localStorage.removeItem(key)
  const archive = Array.from(
    { length: 48 },
    (_, i) =>
      ({
        id: 8100 + i,
        title: "Archive " + i,
        kind: "chat",
        agent_type: "codex",
        status: "pending_review",
        lab_settled_at: 90000 - i,
        created_at: "2026-10-10",
        updated_at: "2026-11-01",
      }) as DbConversationSummary
  )
  const list = vi.spyOn(api, "listAllConversations").mockResolvedValue([])
  const pages = vi
    .spyOn(api, "listSettledPage")
    .mockImplementation(async ({ offset, limit }) => ({
      items: archive.slice(offset, offset + limit),
      total: archive.length,
    }))
  useAppWorkspaceStore.setState({
    conversations: [],
    conversationsLoading: false,
    deferSettled: true,
  })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    const header = await screen.findByText("Settled", { selector: "summary" })
    expect(header).toHaveTextContent("Settled48")
    expect(pages).toHaveBeenCalledTimes(1)
    expect(pages).toHaveBeenCalledWith({
      start: null,
      end: null,
      offset: 0,
      limit: 0,
    })
    expect(screen.queryByText("Archive 0")).toBeNull()
    fireEvent.click(header)
    expect(await screen.findAllByText(/^Archive /)).toHaveLength(10)
    expect(pages).toHaveBeenLastCalledWith({
      start: null,
      end: null,
      offset: 0,
      limit: 10,
    })
    fireEvent.click(screen.getByText("Show more (38)"))
    await screen.findByText("Archive 34")
    expect(screen.getAllByText(/^Archive /)).toHaveLength(35)
    expect(pages).toHaveBeenLastCalledWith({
      start: null,
      end: null,
      offset: 10,
      limit: 25,
    })
    let finishPage!: (page: api.SettledPage) => void
    pages.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPage = resolve
        })
    )
    fireEvent.click(screen.getByText("Show more (13)"))
    expect(pages).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 35 })
    )
    fireEvent.click(header)
    expect(screen.queryByText(/^Archive /)).toBeNull()
    expect(list).not.toHaveBeenCalled()
    archive.pop()
    act(() => useAppWorkspaceStore.getState().applyConversationRemove(8147))
    await waitFor(() => expect(header).toHaveTextContent("Settled47"))
    expect(pages).toHaveBeenLastCalledWith({
      start: null,
      end: null,
      offset: 0,
      limit: 0,
    })
    await act(async () => finishPage({ total: 48, items: archive.slice(35) }))
    expect(header).toHaveTextContent("Settled47")
    expect(screen.queryByText(/^Archive /)).toBeNull()
    expect(list).not.toHaveBeenCalled()
  } finally {
    pages.mockRestore()
    list.mockRestore()
    localStorage.removeItem(key)
    act(() => useAppWorkspaceStore.setState(workspace))
  }
})

it("returns a conversation to the main list on a new message while Settled stays collapsed", async () => {
  const workspace = useAppWorkspaceStore.getState()
  const key = "maxcode:lab-shelf:finished"
  localStorage.removeItem(key)
  const pages = vi
    .spyOn(api, "listSettledPage")
    .mockResolvedValueOnce({ total: 2, items: [] })
    .mockResolvedValue({ total: 1, items: [] })
  useAppWorkspaceStore.setState({
    conversations: [],
    conversationsLoading: false,
    deferSettled: true,
  })
  try {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ConversationLab />
      </NextIntlClientProvider>
    )
    const header = await screen.findByText("Settled", { selector: "summary" })
    expect(header).toHaveTextContent("Settled2")
    const reopened = {
      id: 8177,
      title: "Fresh reply",
      kind: "chat",
      agent_type: "codex",
      status: "pending_review",
      lab_settled_at: 0,
      created_at: "2026-10-10",
      updated_at: new Date().toISOString(),
    } as DbConversationSummary
    act(() => workspace.applyConversationUpsert(reopened))
    await waitFor(() => expect(header).toHaveTextContent("Settled1"))
    expect(screen.getAllByText("Fresh reply")).toHaveLength(1)
    expect(header.closest("details")).not.toHaveAttribute("open")
    expect(pages.mock.calls.every(([args]) => args.limit === 0)).toBe(true)
  } finally {
    pages.mockRestore()
    localStorage.removeItem(key)
    act(() => useAppWorkspaceStore.setState(workspace))
  }
})

it("ignores an old settled count after clearing the date range", async () => {
  const workspace = useAppWorkspaceStore.getState()
  const saved = [
    "workspace:sidebar-view",
    DATE_FILTER_STORAGE_KEY,
    LAB_DATE_FILTER_STORAGE_KEY,
  ].map((k) => [k, localStorage.getItem(k)] as const)
  localStorage.setItem("workspace:sidebar-view", "lab")
  localStorage.setItem(
    LAB_DATE_FILTER_STORAGE_KEY,
    JSON.stringify({
      preset: "custom",
      start: "2026-11-10",
      end: "2026-11-12",
      startTime: "09:00:00",
      endTime: "10:00:59",
      range: true,
    })
  )
  useAppWorkspaceStore.setState({ deferSettled: true })
  let resolveOld!: (page: api.SettledPage) => void
  const pages = vi
    .spyOn(api, "listSettledPage")
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve
        })
    )
    .mockResolvedValue({ items: [], total: 75 })
  const { result, unmount } = renderHook(
    () => ({
      history: useSettledHistory(),
      navigation: useSidebarNavigation(),
    }),
    { wrapper: SidebarNavigationProvider }
  )
  try {
    await waitFor(() =>
      expect(pages).toHaveBeenCalledWith({
        start: Date.parse("2026-11-10T09:00:00") / 1000,
        end: Date.parse("2026-11-12T10:00:59") / 1000,
        offset: 0,
        limit: 0,
      })
    )
    act(() => result.current.navigation!.setDate(null))
    await waitFor(() => expect(result.current.history.total).toBe(75))
    expect(pages).toHaveBeenLastCalledWith({
      start: null,
      end: null,
      offset: 0,
      limit: 0,
    })
    await act(async () => resolveOld({ items: [], total: 1 }))
    expect(result.current.history.total).toBe(75)
    expect(pages).toHaveBeenCalledTimes(2)
  } finally {
    unmount()
    pages.mockRestore()
    for (const [key, value] of saved) {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
    useAppWorkspaceStore.setState(workspace)
  }
})
