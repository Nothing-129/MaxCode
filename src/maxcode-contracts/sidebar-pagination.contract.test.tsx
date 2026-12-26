import { useEffect, type ReactNode } from "react"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  SidebarConversationList,
  resetFolderPointerToggleGuardForTests,
} from "@/components/conversations/sidebar-conversation-list"
import { WorkbenchRouteProvider } from "@/contexts/workbench-route-context"
import * as device from "@/hooks/use-mobile"
import enMessages from "@/i18n/messages/en.json"
import type { DbConversationSummary, FolderDetail } from "@/lib/types"
import {
  resetAppWorkspaceStore,
  useAppWorkspaceStore,
} from "@/stores/app-workspace-store"
import { resetConversationUnreadStore } from "@/stores/conversation-unread-store"
import { resetTabStore, useTabStore } from "@/stores/tab-store"

// jsdom has no viewport geometry. Render every row supplied by the real list
// so these contracts exercise pagination, not virtual scrolling/window size.
vi.mock("virtua", () => ({
  Virtualizer: ({
    data,
    children,
  }: {
    data: unknown[]
    children: (row: unknown, index: number) => ReactNode
  }) => <>{data.map((row, index) => children(row, index))}</>,
}))

vi.mock("@/components/ui/scroll-area", () => ({
  ScrollArea: ({
    children,
    defer,
    onViewportRef,
  }: {
    children: ReactNode
    defer?: boolean
    onViewportRef?: (element: HTMLElement | null) => void
  }) => {
    useEffect(() => {
      onViewportRef?.(document.createElement("div"))
      return () => onViewportRef?.(null)
    }, [onViewportRef])
    return <div data-deferred={defer}>{children}</div>
  },
}))

// The host's appearance, terminal and agent catalog are unrelated to paging.
// List state, workspace/tab stores, row builders and cards all remain real.
vi.mock("@/hooks/use-appearance", () => ({
  useThemeColor: () => ({ themeColor: "blue" }),
  useZoomLevel: () => ({ zoomLevel: 100 }),
}))
vi.mock("@/hooks/use-sorted-available-agents", () => ({
  useSortedAvailableAgents: () => ({ sortedTypes: [], fresh: true }),
}))
vi.mock("@/hooks/use-subsession-sync", () => ({
  useSubsessionSync: () => {},
}))
vi.mock("@/components/agent-icon", () => ({
  AgentIcon: () => <svg data-testid="agent-icon" />,
}))
// This closed dialog requires a Git credential host even before it is opened.
vi.mock("@/components/layout/clone-dialog", () => ({ CloneDialog: () => null }))

const messages = enMessages.Folder.sidebar
const sessionTitle = (index: number) =>
  `Session ${String(index + 1).padStart(2, "0")}`
const moreLabel = (remaining: number) =>
  messages.showMoreConversations.replace("{count}", String(remaining))
const resetLabel = messages.resetRecentLimit.replace("{count}", "10")

function folder(id: number): FolderDetail {
  return {
    id,
    name: `Repo ${id}`,
    path: `/projects/repo-${id}`,
    git_branch: null,
    default_agent_type: null,
    last_opened_at: "2026-09-01T00:00:00Z",
    sort_order: id,
    color: "blue",
    parent_id: null,
    kind: "regular",
    alias: null,
    group_id: null,
  }
}

function conversation(
  index: number,
  overrides: Partial<DbConversationSummary> = {}
): DbConversationSummary {
  const timestamp = new Date(
    Date.UTC(2026, 8, 1) - index * 60_000
  ).toISOString()
  return {
    id: index + 1,
    folder_id: 1,
    title: sessionTitle(index),
    title_locked: false,
    agent_type: "codex",
    status: "completed",
    kind: "regular",
    model: null,
    git_branch: null,
    external_id: null,
    message_count: 2,
    child_count: 0,
    created_at: timestamp,
    updated_at: timestamp,
    pinned_at: null,
    ...overrides,
  }
}

function renderSidebar(showRecent = false, groupByFolder = false) {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <WorkbenchRouteProvider>
        <SidebarConversationList
          showRecent={showRecent}
          sortMode="created"
          view={groupByFolder ? "conversations" : "home"}
          groupByFolder={groupByFolder}
          activityDate={groupByFolder ? "2026-09-01" : undefined}
        />
      </WorkbenchRouteProvider>
    </NextIntlClientProvider>
  )
}

function toggleSection(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }))
}

function revealMore(remaining: number) {
  fireEvent.click(screen.getByRole("button", { name: moreLabel(remaining) }))
}

function expectSessions(count: number) {
  expect(
    screen.queryAllByText(/^Session \d+$/).map((element) => element.textContent)
  ).toEqual(Array.from({ length: count }, (_, index) => sessionTitle(index)))
}

beforeEach(() => {
  localStorage.clear()
  resetFolderPointerToggleGuardForTests()
  resetConversationUnreadStore()
  resetAppWorkspaceStore()
  resetTabStore()
  useAppWorkspaceStore.setState({
    conversationsLoading: false,
    conversationsError: null,
  })
})

afterEach(() => {
  cleanup()
  resetTabStore()
  resetAppWorkspaceStore()
  resetConversationUnreadStore()
  localStorage.clear()
})

it("prepares the mobile viewport during loading and preserves rows on refresh", () => {
  const mobile = vi.spyOn(device, "useIsMobile").mockReturnValue(true)
  try {
    useAppWorkspaceStore.setState({ conversationsLoading: true })
    const { container } = renderSidebar()
    const viewport = container.querySelector('[data-deferred="false"]')
    expect(viewport).toBeInTheDocument()
    expect(
      viewport?.querySelector('[data-slot="skeleton"]')
    ).toBeInTheDocument()
    expect(screen.queryByText("Open Folder")).toBeNull()

    act(() => {
      useAppWorkspaceStore.setState({
        folders: [folder(1)],
        allFolders: [folder(1)],
        conversations: [conversation(0)],
        conversationsLoading: false,
      })
    })
    const row = screen.getByText(sessionTitle(0))
    expect(viewport).toContainElement(row)
    act(() => {
      useAppWorkspaceStore.setState({ conversationsLoading: true })
    })
    expect(screen.getByText(sessionTitle(0))).toBe(row)
    expect(container.querySelector('[data-slot="skeleton"]')).toBeNull()

    act(() => {
      useAppWorkspaceStore.setState({
        folders: [],
        allFolders: [],
        conversations: [],
        conversationsLoading: false,
      })
    })
    expect(screen.getByText("Open Folder")).toBeVisible()
  } finally {
    mobile.mockRestore()
  }
})

describe("MaxCode contract: project folder history", () => {
  const pin = "2026-09-03T00:00:00Z"
  const settled = Date.parse(pin)
  function mount(view: "projects" | "home", showCompleted = false) {
    const repo = folder(1)
    useAppWorkspaceStore.setState({
      folders: [repo],
      allFolders: [repo],
      conversations: [
        conversation(0, { lab_settled_at: null }),
        conversation(1, {
          pinned_at: pin,
          lab_settled_at: null,
          child_count: 1,
        }),
        conversation(2, { lab_settled_at: settled }),
        conversation(3, {
          pinned_at: pin,
          lab_settled_at: settled,
          agent_type: "claude_code",
          child_count: 1,
        }),
        conversation(4, { kind: "chat", lab_settled_at: settled }),
        conversation(5, { hide_from_conversation_list: true }),
      ],
    })
    return render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <WorkbenchRouteProvider>
          <SidebarConversationList
            view={view}
            showRecent={false}
            showCompleted={showCompleted}
          />
        </WorkbenchRouteProvider>
      </NextIntlClientProvider>
    )
  }

  it.each([false, true])(
    "keeps pins and settled sessions in project order with Home's filter set to %s",
    (showCompleted) => {
      mount("projects", showCompleted)
      expectSessions(4)
      const row = (index: number) =>
        within(
          screen
            .getByText(sessionTitle(index))
            .closest<HTMLElement>("[data-conv-key]")!
        )
      expect(row(0).queryByText(messages.lab.finished)).toBeNull()
      expect(row(1).getByTitle(messages.sectionPinned)).toBeVisible()
      expect(row(1).queryByText(messages.lab.finished)).toBeNull()
      for (const index of [2, 3]) {
        const marker = row(index).getByText(messages.lab.finished)
        expect(marker).toHaveClass("sr-only")
        expect(
          marker.parentElement?.querySelector("[data-project-marker=settled]")
        ).toBeVisible()
        const title = screen.getByText(sessionTitle(index))
        expect(marker.closest("button")).toBe(title.closest("button"))
        expect(
          marker.compareDocumentPosition(title) &
            Node.DOCUMENT_POSITION_FOLLOWING
        ).toBeTruthy()
        expect(marker.parentElement?.title).toBe(messages.lab.finished)
        const status = title
          .closest("[data-conv-key]")!
          .querySelector("[data-conversation-status]")!
        expect(status.querySelector("[data-project-marker=settled]")).toBeNull()
        expect(status).toHaveTextContent(/\d/)
      }
      expect(row(3).getByTitle(messages.sectionPinned)).toBeVisible()
      toggleSection("Repo 1")
      expectSessions(0)
      toggleSection("Repo 1")
      expectSessions(4)
    }
  )

  it("matches the mobile Todo inset and preserves the session marker gutter", () => {
    const matchMedia = window.matchMedia.bind(window)
    const media = vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.assign(matchMedia(query), {
        matches: query === "(max-width: 767px)",
      })
    )
    try {
      const { container } = mount("projects")
      const header = container.querySelector<HTMLElement>(
        "button[data-folder-id]"
      )
      const session = screen
        .getByText(sessionTitle(3))
        .closest<HTMLElement>("[data-conv-key]")
      expect(header?.style.getPropertyValue("--conv-rail-axis")).toBe(
        "calc(0.875rem + 0 * 1.25rem)"
      )
      expect(session?.style.getPropertyValue("--conv-rail-axis")).toBe(
        "calc(0.375rem + 1 * 1.25rem)"
      )
    } finally {
      media.mockRestore()
    }
  })

  it("removes project agent icons even on hover and leaves space for pin and disclosure", async () => {
    mount("projects")
    const user = userEvent.setup()
    const title = screen.getByText(sessionTitle(1))
    const row = title.closest<HTMLElement>("[data-conv-key]")!
    expect(row.style.getPropertyValue("--conv-rail-axis")).toBe(
      "calc(0.375rem + 1 * 1.25rem)"
    )
    expect(title).toHaveClass("font-normal")
    expect(screen.queryByTestId("agent-icon")).toBeNull()
    await user.hover(title)
    expect(screen.queryByTestId("agent-icon")).toBeNull()
    const pin = within(row).getByTitle(messages.sectionPinned)
    const chevron = within(row).getByRole("button", {
      name: enMessages.Folder.conversationCard.expandSubsessions,
    })
    expect(pin.style.left).not.toEqual(chevron.style.left)
    expect(chevron).toHaveClass("opacity-100")
    const both = within(
      screen.getByText(sessionTitle(3)).closest<HTMLElement>("[data-conv-key]")!
    )
    const leftPositions = [
      both.getByRole("button", {
        name: enMessages.Folder.conversationCard.expandSubsessions,
      }),
      both.getByTitle(messages.sectionPinned),
      both.getByTitle(messages.lab.finished),
    ].map((el) => el.style.left)
    expect(new Set(leftPositions).size).toBe(3)
  })

  it.each([false, true])(
    "aligns folder labels and session titles with worktrees shown: %s",
    (showWorktrees) => {
      const folders = [folder(1), { ...folder(2), parent_id: 1 }]
      useAppWorkspaceStore.setState({
        folders,
        allFolders: folders,
        conversations: [
          conversation(0, { lab_settled_at: null }),
          conversation(1, {
            folder_id: 2,
            pinned_at: pin,
            lab_settled_at: settled,
          }),
        ],
      })
      const { container } = render(
        <NextIntlClientProvider locale="en" messages={enMessages}>
          <WorkbenchRouteProvider>
            <SidebarConversationList
              view="projects"
              showWorktrees={showWorktrees}
            />
          </WorkbenchRouteProvider>
        </NextIntlClientProvider>
      )
      const headers = container.querySelectorAll<HTMLElement>(
        "button[data-folder-id]"
      )
      expect(headers).toHaveLength(showWorktrees ? 3 : 1)
      for (const index of [0, 1]) {
        const folderButton = headers[showWorktrees ? index + 1 : 0]
        const sessionButton = screen
          .getByText(sessionTitle(index))
          .closest("button")!
        const card = sessionButton.closest<HTMLElement>("[data-conv-key]")!
        const axis = card.style.getPropertyValue("--conv-rail-axis")
        expect(axis).not.toBe("")
        expect(folderButton.style.getPropertyValue("--conv-rail-axis")).toBe(
          axis
        )
        expect(folderButton.style.paddingLeft).toBe(
          sessionButton.style.paddingLeft
        )
      }
    }
  )

  it("matches the project pin and settled icon sizes and stroke weights", () => {
    mount("projects")
    const row = screen.getByText(sessionTitle(3)).closest("button")!
    for (const kind of ["pin", "settled"]) {
      const icon = row.querySelector(`[data-project-marker="${kind}"]`)
      expect(icon).toHaveAttribute("viewBox", "0 0 24 24")
      expect(icon).toHaveAttribute("stroke-linejoin", "round")
      expect(icon).toHaveAttribute("stroke-linecap", "round")
      expect(icon).not.toHaveAttribute("transform")
      expect(icon).toHaveAttribute("width", "0.75rem")
      expect(icon).toHaveAttribute("height", "0.75rem")
      expect(icon).toHaveAttribute("stroke-width", "1.75")
    }
  })

  it("keeps Home pins separate and its settled filter intact", () => {
    const home = mount("home")
    const title = screen.getByText(sessionTitle(0))
    expect(title).toHaveClass("font-normal")
    expect(
      title
        .closest<HTMLElement>("[data-conv-key]")!
        .style.getPropertyValue("--conv-rail-axis")
    ).toBe("calc(0.375rem + 1 * 1.25rem)")
    expect(screen.queryByTestId("agent-icon")).toBeNull()
    expect(screen.getByText(sessionTitle(1))).toBeVisible()
    expect(screen.queryByText(sessionTitle(2))).toBeNull()
    expect(screen.queryByText(messages.lab.finished)).toBeNull()
    home.unmount()
    mount("home", true)
    expect(screen.getByText(sessionTitle(1))).toBeVisible()
    const settledRow = screen
      .getByText(sessionTitle(2))
      .closest<HTMLElement>("[data-conv-key]")!
    expect(within(settledRow).getByTitle(messages.lab.finished)).toBeVisible()
  })
})

describe("MaxCode contract: folder menu appearance", () => {
  function openFolderMenu() {
    const repo = folder(1)
    useAppWorkspaceStore.setState({ folders: [repo], allFolders: [repo] })
    renderSidebar()
    fireEvent.contextMenu(screen.getByRole("button", { name: repo.name }))
    return screen.getByRole("menu")
  }

  it("shows leading action icons, trailing arrows, dividers, and red removal text", () => {
    const menu = openFolderMenu()
    expect(menu).toHaveClass("min-w-40", "text-left")
    const rows = within(menu).getAllByRole("menuitem")
    expect(within(menu).getAllByRole("separator")).toHaveLength(2)
    const arrows = rows.filter(
      (row) => row.getAttribute("aria-haspopup") === "menu"
    )
    expect(arrows).toHaveLength(4)
    for (const row of rows) {
      expect(row.firstElementChild?.tagName).toBe("svg")
      if (arrows.includes(row)) {
        expect(row.childElementCount).toBe(2)
        expect(row.lastElementChild).toHaveClass("ml-auto")
      } else {
        expect(row.childElementCount).toBe(1)
      }
    }
    const removal = rows[rows.length - 1]
    expect(removal).toHaveTextContent(
      messages.folderHeaderMenu.removeFromWorkspace
    )
    expect(removal).toHaveAttribute("data-variant", "destructive")
  })

  it.each([
    "Open in",
    messages.folderHeaderMenu.setDefaultAgent,
    messages.folderHeaderMenu.changeColor,
    messages.folderGroup.moveToGroup,
  ])("styles overflowing content in the %s submenu", async (label) => {
    const menu = openFolderMenu()
    const trigger = within(menu).getByRole("menuitem", { name: label })
    fireEvent.keyDown(trigger, { key: "ArrowRight" })
    const submenu = await screen.findByRole("menu", { name: label })
    expect(submenu).toHaveClass("submenu-scrollbar", "overflow-y-auto")
  })
})

describe("MaxCode contract: new conversations from grouped Recent folders", () => {
  it.each(["click", "keyboard"] as const)(
    "opens a draft in the collapsed folder via %s",
    async (input) => {
      const folders = [folder(1), folder(2)]
      const updated_at = new Date(2026, 8, 1, 12).toISOString()
      useAppWorkspaceStore.setState({
        folders,
        allFolders: folders,
        conversations: [
          conversation(0, { folder_id: 2, updated_at }),
          conversation(1, { updated_at }),
          conversation(2, { kind: "chat", updated_at }),
        ],
      })
      renderSidebar(true, true)

      const user = userEvent.setup()
      const disclosure = screen.getByRole("button", { name: "Repo 2" })
      await user.click(disclosure)
      expect(disclosure).toHaveAttribute("aria-expanded", "false")
      const action = screen.getByRole("button", {
        name: `${messages.newConversation}: Repo 2`,
      })
      if (input === "keyboard") {
        await user.tab()
        expect(action).toHaveFocus()
        await user.keyboard("{Enter}")
      } else {
        await user.click(action)
      }

      const { activeTabId, tabs } = useTabStore.getState()
      expect(tabs.find((tab) => tab.id === activeTabId)).toMatchObject({
        folderId: 2,
        conversationId: null,
      })
      expect(disclosure).toHaveAttribute("aria-expanded", "false")
      const chatGroup = screen.getByRole("button", {
        name: messages.sectionChats,
      }).parentElement!
      expect(within(chatGroup).getAllByRole("button")).toHaveLength(1)
    }
  )
})

describe("MaxCode contract: chat groups show titles without dates", () => {
  it.each([
    ["Chat section", "desktop"],
    ["Chat section", "mobile"],
    ["Recent chat group", "desktop"],
    ["Recent chat group", "mobile"],
  ])(
    "shows the topic and relative time in the %s on %s",
    (section, platform) => {
      const groupedRecent = section === "Recent chat group"
      const timestamp = new Date(2026, 8, 1, 12).toISOString()
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.parse(timestamp) + 5 * 60_000)
      const matchMedia = window.matchMedia.bind(window)
      const media = vi.spyOn(window, "matchMedia").mockImplementation((query) =>
        Object.assign(matchMedia(query), {
          matches: query === "(max-width: 767px)" && platform === "mobile",
        })
      )
      try {
        useAppWorkspaceStore.setState({
          conversations: [
            conversation(0, {
              kind: "chat",
              title: "0901｜Check chat history",
              created_at: timestamp,
              updated_at: timestamp,
            }),
          ],
        })
        renderSidebar(groupedRecent, groupedRecent)

        expect(screen.getByText("Check chat history")).toBeVisible()
        expect(screen.getByText("5m")).toBeVisible()
        expect(screen.queryByText("0901")).toBeNull()
      } finally {
        media.mockRestore()
        clock.mockRestore()
      }
    }
  )
})

describe("MaxCode contract: sidebar reveals ten conversations per page", () => {
  describe.each(["Chat", "Recent", "Folder"] as const)("%s", (section) => {
    function setup(total = 22) {
      const folders = section === "Chat" ? [] : [folder(1)]
      useAppWorkspaceStore.setState({
        folders,
        allFolders: folders,
        conversations: Array.from({ length: total }, (_, index) =>
          conversation(index, {
            // Recent must page the combined folder and chat history.
            kind:
              section === "Chat" || (section === "Recent" && index % 2 === 0)
                ? "chat"
                : "regular",
          })
        ),
      })
      renderSidebar(section === "Recent")
      if (section === "Recent") {
        toggleSection(messages.sectionFolders)
        toggleSection(messages.sectionChats)
      }
    }

    function toggle() {
      if (section === "Folder") {
        fireEvent.click(screen.getByText("Repo 1"))
      } else {
        toggleSection(
          section === "Recent" ? messages.sectionRecent : messages.sectionChats
        )
      }
    }

    it("reveals 10, 20, then all 22 in order without duplicates", () => {
      setup()
      expectSessions(10)
      revealMore(12)
      expectSessions(20)
      revealMore(2)
      expectSessions(22)
      expect(screen.queryByRole("button", { name: /^Show more/ })).toBeNull()
    })

    it("returns to the first ten when collapsed and reopened", () => {
      setup()
      revealMore(12)
      expectSessions(20)
      toggle()
      expectSessions(0)
      toggle()
      expectSessions(10)
      expect(screen.getByRole("button", { name: moreLabel(12) })).toBeVisible()
    })

    it("does not offer another page when exactly ten conversations exist", () => {
      setup(10)
      expectSessions(10)
      expect(screen.queryByRole("button", { name: /^Show more/ })).toBeNull()
    })
  })

  it("pages folders independently and preserves a sibling's revealed rows", () => {
    const folders = [folder(1), folder(2)]
    useAppWorkspaceStore.setState({
      folders,
      allFolders: folders,
      conversations: Array.from({ length: 44 }, (_, index) =>
        conversation(index, { folder_id: index < 22 ? 1 : 2 })
      ),
    })
    renderSidebar()

    const visibleTitles = () =>
      screen
        .queryAllByText(/^Session \d+$/)
        .map((element) => element.textContent)
    const titles = (start: number, count: number) =>
      Array.from({ length: count }, (_, index) => sessionTitle(start + index))

    expect(visibleTitles()).toEqual([...titles(0, 10), ...titles(22, 10)])
    fireEvent.click(screen.getAllByRole("button", { name: moreLabel(12) })[0])
    expect(visibleTitles()).toEqual([...titles(0, 20), ...titles(22, 10)])
    revealMore(12)
    expect(visibleTitles()).toEqual([...titles(0, 20), ...titles(22, 20)])

    fireEvent.click(screen.getByText("Repo 1"))
    expect(visibleTitles()).toEqual(titles(22, 20))
    fireEvent.click(screen.getByText("Repo 1"))
    expect(visibleTitles()).toEqual([...titles(0, 10), ...titles(22, 20)])
  })

  it("resets Recent to ten and retains keyboard focus while pages remain", () => {
    useAppWorkspaceStore.setState({
      conversations: Array.from({ length: 22 }, (_, index) =>
        conversation(index, { kind: "chat" })
      ),
    })
    renderSidebar(true)
    toggleSection(messages.sectionChats)
    revealMore(12)
    expectSessions(20)

    const reset = screen.getByRole("button", { name: resetLabel })
    reset.focus()
    fireEvent.click(reset)

    expectSessions(10)
    expect(screen.getByRole("button", { name: moreLabel(12) })).toHaveFocus()
    expect(screen.queryByRole("button", { name: resetLabel })).toBeNull()
  })
})
