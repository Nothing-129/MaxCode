import { type ComponentProps, type ReactElement } from "react"
import { act, fireEvent, render, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { describe, expect, it, vi, beforeEach } from "vitest"

import enMessages from "@/i18n/messages/en.json"
import { MobileHeaderProvider } from "@/components/layout/mobile-header-slot"

// The header is a SINGLE instance reused across active tabs, and the global
// tab-switch / close-tab shortcuts still fire while a rename/delete dialog is
// open. These tests pin the regression Codex flagged: a confirm must act on the
// conversation the dialog was OPENED for, not whatever is active at confirm
// time. We open the dialog for A, rerender the same instance as B (simulating a
// mid-dialog tab switch), then confirm — and assert A is mutated, never B.
const h = vi.hoisted(() => ({
  updateConversationTitle: vi.fn(async () => {}),
  refreshConversationTitle: vi.fn(async (_id: number) => "New topic"),
  deleteConversation: vi.fn(async () => {}),
  updateConversationPinned: vi.fn(async () => {}),
  createConversationShare: vi.fn(async () => ({
    version: 2,
    token: "0123456789abcdef0123456789abcdef",
    shared_at: "2026-08-31T00:00:00Z",
  })),
  revokeConversationShare: vi.fn(async () => {}),
  sharePreview: {
    version: 2,
    rounds: [
      { number: 1, preview: "First question" },
      { number: 2, preview: "Second question" },
    ],
    active_share: false,
  },
  getConversationSharePreview: vi.fn(async () => h.sharePreview),
  webServiceConfig: {
    token: "server-token",
    port: 3080,
    autoStart: false,
    publicShareUrl: null,
  } as {
    token: string | null
    port: number | null
    autoStart: boolean
    publicShareUrl: string | null
  },
  getWebServiceConfig: vi.fn(async () => h.webServiceConfig),
  updateWebServiceConfig: vi.fn(
    async (config: {
      token: string | null
      port: number | null
      autoStart: boolean
      publicShareUrl: string | null
    }) => {
      h.webServiceConfig = config
      return config
    }
  ),
  getWebServerStatus: vi.fn(async () => null),
  startWebServer: vi.fn(async () => ({
    port: 3080,
    token: "server-token",
    addresses: ["http://127.0.0.1:3080"],
  })),
  openDraftAfterConversationDelete: vi.fn(),
  openNewConversationTab: vi.fn(),
  titleDragStart: undefined as (() => void) | undefined,
  updateConversationLocal: vi.fn(),
  refreshConversations: vi.fn(),
  conversations: [] as { id: number; agent_type: string }[],
  activeTabId: "tab-a",
  tabs: [{ id: "tab-a", conversationId: 1 }] as {
    id: string
    conversationId: number | null
  }[],
  isConversations: true,
  setRoute: vi.fn(),
  requestCreateTodo: vi.fn(),
}))

vi.mock("@/lib/todo-compose-events", () => ({
  requestCreateTodo: h.requestCreateTodo,
}))

vi.mock("@/lib/api", () => ({
  updateConversationTitle: h.updateConversationTitle,
  refreshConversationTitle: h.refreshConversationTitle,
  deleteConversation: h.deleteConversation,
  updateConversationPinned: h.updateConversationPinned,
  createConversationShare: h.createConversationShare,
  revokeConversationShare: h.revokeConversationShare,
  getWebServiceConfig: h.getWebServiceConfig,
  getConversationSharePreview: h.getConversationSharePreview,
  updateWebServiceConfig: h.updateWebServiceConfig,
  getWebServerStatus: h.getWebServerStatus,
  startWebServer: h.startWebServer,
}))
vi.mock("@/lib/transport", () => ({
  getServerBaseUrl: () => "http://localhost:3000",
  isDesktop: () => false,
  isRemoteDesktopMode: () => false,
}))
vi.mock("@/contexts/tab-context", () => ({
  useTabStore: (
    selector: (s: {
      archivedPaneDrafts: unknown[]
      tabs: typeof h.tabs
      activeTabId: string
    }) => unknown
  ) =>
    selector({
      archivedPaneDrafts: [],
      tabs: h.tabs,
      activeTabId: h.activeTabId,
    }),
  useTabActions: () => ({
    openDraftAfterConversationDelete: h.openDraftAfterConversationDelete,
    closePane: vi.fn(),
    restorePaneDraft: vi.fn(),
    openNewConversationTab: h.openNewConversationTab,
  }),
}))
// Drag gestures are covered by the dedicated hook tests.
vi.mock("@/hooks/use-conversation-drag", () => ({
  useConversationDrag: (
    _tabId: string,
    _title: string,
    onDragStart?: () => void
  ) => {
    h.titleDragStart = onDragStart
    return vi.fn()
  },
}))
// The header collapses the touch sidebar on "new conversation"; these tests
// exercise rename/delete targeting, so a bare stub context is enough.
vi.mock("@/contexts/sidebar-context", () => ({
  useSidebarActions: () => ({ toggle: vi.fn(), close: vi.fn() }),
  useSidebarContext: () => ({ isOpen: true, toggle: vi.fn(), close: vi.fn() }),
}))
vi.mock("@/contexts/active-folder-context", () => ({
  useActiveFolder: () => ({ activeFolder: { id: 1, path: "/a" } }),
}))
vi.mock("@/hooks/use-is-active-chat-mode", () => ({
  useIsActiveChatMode: () => false,
}))
vi.mock("@/contexts/aux-panel-context", () => ({
  useAuxPanelContext: () => ({ toggle: vi.fn() }),
}))
vi.mock("@/contexts/search-dialog-context", () => ({
  useSearchDialog: () => ({ setOpen: vi.fn() }),
}))
vi.mock("@/contexts/workbench-route-context", () => ({
  useOptionalWorkbenchRoute: () => ({ setRoute: h.setRoute }),
  useWorkbenchRoute: () => ({
    isConversations: h.isConversations,
    openConversations: vi.fn(),
    setRoute: h.setRoute,
  }),
}))
vi.mock("@/components/workbench/workbench-content", () => ({
  WorkbenchRouteChromeActions: () => null,
}))
vi.mock("@/components/layout/mobile-frontend-refresh", () => ({
  MobileFrontendRefresh: () => null,
  MobileFrontendRefreshItem: () => null,
}))
vi.mock("@/stores/app-workspace-store", () => {
  const state = {
    updateConversationLocal: h.updateConversationLocal,
    refreshConversations: h.refreshConversations,
    get conversations() {
      return h.conversations
    },
  }
  const useStore = (selector: (s: typeof state) => unknown) => selector(state)
  useStore.getState = () => state
  return { useAppWorkspaceStore: useStore }
})
vi.mock("@/stores/conversation-runtime-store", () => ({
  getRuntimeSession: () => null,
}))
vi.mock("./session-details-dialog", () => ({
  SessionDetailsDialog: () => null,
}))
// The header now embeds the folder picker (self-contained, store-driven); stub
// it so these tests exercise only the header's own menu/dialog logic.
vi.mock("@/components/chat/conversation-context-bar", () => ({
  ConversationHeaderFolderPicker: () => null,
}))

import { ConversationDetailHeader } from "./conversation-detail-header"
import { FolderTitleBar } from "@/components/layout/folder-title-bar"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"

function MobileTitleBar({
  onOpenChange,
}: {
  onOpenChange?: (open: boolean) => void
}) {
  return (
    <Drawer
      swipeDirection="left"
      disablePointerDismissal={false}
      onOpenChange={onOpenChange}
    >
      <FolderTitleBar />
      <DrawerContent showCloseButton={false}>
        <DrawerTitle>Sidebar</DrawerTitle>
      </DrawerContent>
    </Drawer>
  )
}

type Props = ComponentProps<typeof ConversationDetailHeader>

const A: Props = {
  tabId: "tab-a",
  conversationId: 1,
  runtimeConversationId: null,
  folderId: 1,
  folderPath: "/a",
  title: "conv-a",
}
const B: Props = {
  ...A,
  tabId: "tab-b",
  conversationId: 2,
  title: "conv-b",
}

function withIntl(ui: ReactElement) {
  return (
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...enMessages,
        Todos: {
          ...enMessages.Todos,
          addConversation: "Add conversation to todo",
        },
      }}
    >
      {ui}
    </NextIntlClientProvider>
  )
}

describe("ConversationDetailHeader dialog target snapshot", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.conversations = []
    h.activeTabId = "tab-a"
    h.tabs = [{ id: "tab-a", conversationId: 1 }]
    h.isConversations = true
    h.sharePreview = {
      version: 2,
      rounds: [
        { number: 1, preview: "First question" },
        { number: 2, preview: "Second question" },
      ],
      active_share: false,
    }
    h.webServiceConfig = {
      token: "server-token",
      port: 3080,
      autoStart: false,
      publicShareUrl: null,
    }
  })

  it.each([390, 768, 1440])(
    "opens a new conversation in the title's folder at width %i",
    (width) => {
      const originalWidth = window.innerWidth
      try {
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          value: width,
        })
        const view = render(withIntl(<ConversationDetailHeader {...A} />))
        const title = () =>
          view.container.querySelector("[data-conversation-title]")!
        fireEvent.click(title())
        expect(h.openNewConversationTab).toHaveBeenLastCalledWith(1, "/a")

        view.rerender(
          withIntl(
            <ConversationDetailHeader
              {...B}
              folderId={7}
              folderPath="/current"
            />
          )
        )
        fireEvent.click(title())
        expect(h.openNewConversationTab).toHaveBeenLastCalledWith(7, "/current")

        h.openNewConversationTab.mockClear()
        fireEvent.click(title(), { button: 1 })
        expect(h.openNewConversationTab).not.toHaveBeenCalled()
        view.rerender(
          withIntl(<ConversationDetailHeader {...A} folderPath={undefined} />)
        )
        fireEvent.click(title())
        expect(h.openNewConversationTab).not.toHaveBeenCalled()

        view.rerender(withIntl(<ConversationDetailHeader {...A} />))
        h.titleDragStart?.()
        fireEvent.click(title())
        expect(h.openNewConversationTab).not.toHaveBeenCalled()
        fireEvent.pointerDown(title(), { button: 0 })
        fireEvent.click(title())
        expect(h.openNewConversationTab).toHaveBeenLastCalledWith(1, "/a")
      } finally {
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          value: originalWidth,
        })
      }
    }
  )

  it("handles one sidebar change per tap, including on the exposed trigger edge", async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    const view = render(withIntl(<MobileTitleBar onOpenChange={changed} />))
    const trigger = view.getByRole("button", { name: "Show Sidebar" })
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    await user.pointer({ keys: "[TouchA]", target: trigger })
    const sidebar = await view.findByRole("dialog", { name: "Sidebar" })
    expect(trigger).toHaveAttribute("aria-controls", sidebar.id)
    expect(trigger).toHaveAccessibleName("Hide Sidebar")
    expect(trigger).toHaveAttribute("aria-expanded", "true")
    await user.pointer({ keys: "[TouchA]", target: trigger })
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    expect(trigger).toHaveAccessibleName("Show Sidebar")
    expect(changed.mock.calls.map(([open]) => open)).toEqual([true, false])
  })

  it("uses the active pane's conversation actions in the mobile workspace menu", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    h.tabs.push({ id: "tab-b", conversationId: 2 })
    const layout = () =>
      withIntl(
        <MobileHeaderProvider>
          <MobileTitleBar />
          <ConversationDetailHeader {...A} />
          <ConversationDetailHeader {...B} />
        </MobileHeaderProvider>
      )
    const view = render(layout())
    await user.click(view.getByRole("button", { name: "Workspace tools" }))
    for (const name of [
      "Rename",
      "Pin",
      enMessages.Folder.sessionDetails.menuLabel,
      "Share conversation",
      "Delete",
    ]) {
      const item = view.getByRole("menuitem", { name })
      expect(item).toBeVisible()
      expect(item.querySelector("svg")).toBeVisible()
    }
    for (const name of [
      enMessages.Folder.conversationCard.newConversation,
      enMessages.Folder.conversationCard.attachToCurrentSession,
      enMessages.Folder.conversationCard.restorePaneDraft,
    ]) {
      expect(view.queryByRole("menuitem", { name })).toBeNull()
    }
    expect(
      view.queryByRole("menuitem", { name: "Mark as completed" })
    ).toBeNull()
    const todoItems = [
      "Add conversation to todo",
      enMessages.Todos.linkConversation,
    ]
    for (const name of todoItems) {
      expect(view.queryByRole("menuitem", { name })).toBeNull()
    }
    await user.click(
      view.getByRole("menuitem", { name: enMessages.Todos.title })
    )
    for (const name of todoItems) {
      expect(view.getByRole("menuitem", { name })).toBeVisible()
    }
    await user.keyboard("{Escape}")

    h.activeTabId = "tab-b"
    view.rerender(layout())
    await user.click(view.getByRole("button", { name: "Workspace tools" }))
    await user.click(view.getByRole("menuitem", { name: "Rename" }))
    const input = view.getByRole("textbox")
    await user.clear(input)
    await user.type(input, "Mobile rename")
    await user.click(view.getByRole("button", { name: "Save" }))
    expect(h.updateConversationTitle).toHaveBeenCalledWith(2, "Mobile rename")
  })

  it("regenerates the active title once and disables the pending menu action", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    let finish!: (title: string) => void
    h.refreshConversationTitle.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve
        })
    )
    const view = render(
      withIntl(
        <MobileHeaderProvider>
          <MobileTitleBar />
          <ConversationDetailHeader {...A} />
        </MobileHeaderProvider>
      )
    )
    const open = () =>
      user.click(view.getByRole("button", { name: "Workspace tools" }))
    await open()
    const rename = view.getByRole("menuitem", { name: "Rename" })
    const regenerate = view.getByRole("menuitem", { name: "Regenerate title" })
    expect(rename.nextElementSibling).toBe(regenerate)
    await user.click(regenerate)
    await open()
    expect(view.getByRole("menuitem", { name: "Generating…" })).toHaveAttribute(
      "data-disabled"
    )
    expect(h.refreshConversationTitle).toHaveBeenCalledExactlyOnceWith(
      A.conversationId
    )
    await act(async () => finish("New topic"))
    expect(
      view.getByRole("menuitem", { name: "Regenerate title" })
    ).not.toHaveAttribute("data-disabled")
  })

  it("disables persisted conversation actions for mobile drafts and clears them on unmount", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const layout = (mounted: boolean) =>
      withIntl(
        <MobileHeaderProvider>
          <MobileTitleBar />
          {mounted && (
            <ConversationDetailHeader
              {...A}
              conversationId={null}
              runtimeConversationId={null}
            />
          )}
        </MobileHeaderProvider>
      )
    const view = render(layout(true))
    await user.click(view.getByRole("button", { name: "Workspace tools" }))
    for (const name of [
      "Rename",
      "Regenerate title",
      "Pin",
      "Share conversation",
      "Delete",
    ]) {
      expect(view.getByRole("menuitem", { name })).toHaveAttribute(
        "data-disabled"
      )
    }
    await user.keyboard("{Escape}")
    view.rerender(layout(false))
    await user.click(view.getByRole("button", { name: "Workspace tools" }))
    expect(view.queryByRole("menuitem", { name: "Rename" })).toBeNull()
    expect(
      view.getByRole("menuitem", {
        name: enMessages.Folder.conversationCard.newConversation,
      })
    ).toBeVisible()
  })

  it("shows only the topic in the conversation header", () => {
    const { getByText, queryByText } = render(
      withIntl(
        <ConversationDetailHeader {...A} title="1022｜修复｜手机端标题截断" />
      )
    )
    expect(queryByText("1022")).toBeNull()
    const topic = getByText("手机端标题截断")
    expect(topic).toHaveClass("truncate")
    expect(queryByText(/修复/)).toBeNull()
    expect(topic.closest("[title]")).toHaveAttribute("title", "手机端标题截断")
  })

  it("shares the active conversation from the mobile tools menu with other panes mounted", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    h.webServiceConfig.publicShareUrl = "https://maxcode.example.com"
    h.tabs.push({ id: "tab-b", conversationId: 2 })
    h.activeTabId = "tab-b"
    const { rerender, getByRole, findByLabelText, getAllByRole } = render(
      withIntl(
        <>
          <MobileTitleBar />
          <ConversationDetailHeader {...A} />
          <ConversationDetailHeader {...B} />
        </>
      )
    )

    await user.click(getByRole("button", { name: "Workspace tools" }))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))
    await waitFor(() =>
      expect(getByRole("button", { name: "Create share link" })).toBeEnabled()
    )
    expect(h.createConversationShare).not.toHaveBeenCalled()
    await user.click(getByRole("button", { name: "Create share link" }))
    expect(await findByLabelText("Share link")).toHaveValue(
      "https://maxcode.example.com/share#0123456789abcdef0123456789abcdef"
    )
    expect(h.createConversationShare).toHaveBeenCalledOnce()
    expect(h.createConversationShare).toHaveBeenCalledWith(2, {})
    expect(getAllByRole("dialog")).toHaveLength(1)

    // The opened share remains bound to B after the active pane changes to A.
    h.activeTabId = "tab-a"
    rerender(
      withIntl(
        <>
          <MobileTitleBar />
          <ConversationDetailHeader {...A} />
          <ConversationDetailHeader {...B} />
        </>
      )
    )
    await user.click(getByRole("button", { name: "Stop sharing" }))
    await waitFor(() => {
      expect(h.revokeConversationShare).toHaveBeenCalledOnce()
      expect(h.revokeConversationShare).toHaveBeenCalledWith(2)
    })
  })

  it("disables mobile sharing for a draft and enables it after persistence", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    h.tabs = [{ id: "tab-a", conversationId: null }]
    const { rerender, getByRole } = render(withIntl(<MobileTitleBar />))
    await user.click(getByRole("button", { name: "Workspace tools" }))
    expect(
      getByRole("menuitem", { name: "Share conversation" })
    ).toHaveAttribute("aria-disabled", "true")
    expect(h.createConversationShare).not.toHaveBeenCalled()

    h.tabs = [{ id: "tab-a", conversationId: 1 }]
    rerender(withIntl(<MobileTitleBar />))
    expect(
      getByRole("menuitem", { name: "Share conversation" })
    ).not.toHaveAttribute("aria-disabled", "true")

    h.tabs = []
    rerender(withIntl(<MobileTitleBar />))
    expect(
      getByRole("menuitem", { name: "Share conversation" })
    ).toHaveAttribute("aria-disabled", "true")
  })

  it("omits mobile conversation sharing on other workbench pages", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    h.isConversations = false
    const { getByRole, queryByRole } = render(withIntl(<MobileTitleBar />))
    await user.click(getByRole("button", { name: "Workspace tools" }))
    expect(queryByRole("menuitem", { name: "Share conversation" })).toBeNull()
  })

  it("publishes only the chosen rounds without offering execution options", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    h.webServiceConfig.publicShareUrl = "https://maxcode.example.com"
    const { getByLabelText, getByRole, queryByRole } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))
    await waitFor(() =>
      expect(getByRole("button", { name: "Create share link" })).toBeEnabled()
    )
    expect(queryByRole("checkbox", { name: "Include tool logs" })).toBeNull()
    expect(queryByRole("checkbox", { name: "Include thinking" })).toBeNull()
    await user.click(getByRole("combobox"))
    await user.click(getByRole("option", { name: "Choose rounds" }))
    await user.click(getByRole("checkbox", { name: /Round 1/ }))
    await user.click(getByRole("checkbox", { name: /Round 2/ }))
    expect(getByRole("button", { name: "Create share link" })).toBeDisabled()
    await user.click(getByRole("checkbox", { name: /Round 2/ }))
    await user.click(getByRole("button", { name: "Create share link" }))
    await waitFor(() =>
      expect(h.createConversationShare).toHaveBeenCalledWith(1, {
        rounds: [2],
      })
    )
  })

  it("can revoke an existing link before publishing new content", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    h.sharePreview.active_share = true
    const { getByLabelText, getByRole, findByRole } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))
    await user.click(await findByRole("button", { name: "Stop sharing" }))
    await waitFor(() =>
      expect(h.revokeConversationShare).toHaveBeenCalledWith(1)
    )
    expect(h.createConversationShare).not.toHaveBeenCalled()
  })

  it("does not publish through a server that cannot confirm content selection", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    h.sharePreview.version = 1
    const { getByLabelText, getByRole, findByText } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))
    await findByText(/Could not create the share link/)
    expect(getByRole("button", { name: "Create share link" })).toBeDisabled()
    expect(h.createConversationShare).not.toHaveBeenCalled()
  })

  it("deletes the conversation the dialog was opened for, even after the active tab switches", async () => {
    // pointerEventsCheck off: Radix toggles body pointer-events while a menu is
    // open, which user-event's default guard would trip on in jsdom.
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const { rerender, getByLabelText, getByRole } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )

    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Delete" }))

    // Simulate a mid-dialog tab switch: same header instance, now scoped to B.
    rerender(withIntl(<ConversationDetailHeader {...B} />))

    await user.click(getByRole("button", { name: "Delete" }))

    await waitFor(() => {
      expect(h.deleteConversation).toHaveBeenCalledWith(1)
      expect(h.openDraftAfterConversationDelete).toHaveBeenCalledWith(
        1,
        A.folderId
      )
    })
    expect(h.deleteConversation).not.toHaveBeenCalledWith(2)
    expect(h.openDraftAfterConversationDelete).toHaveBeenCalledTimes(1)
  })

  it("renames the conversation the dialog was opened for, even after the active tab switches", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const { rerender, getByLabelText, getByRole } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )

    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Rename" }))

    rerender(withIntl(<ConversationDetailHeader {...B} />))

    const input = getByRole("textbox")
    await user.clear(input)
    await user.type(input, "renamed")
    await user.click(getByRole("button", { name: "Save" }))

    await waitFor(() => {
      expect(h.updateConversationTitle).toHaveBeenCalledWith(1, "renamed")
    })
    expect(h.updateConversationTitle).not.toHaveBeenCalledWith(2, "renamed")
  })

  it("asks for a public address once, saves it, and reuses it next time", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const { findByLabelText, getByLabelText, getByRole } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )

    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))

    const publicUrlInput = await findByLabelText("Public share address")
    expect(h.createConversationShare).not.toHaveBeenCalled()
    await user.type(publicUrlInput, "https://maxcode.example.com")
    await user.click(getByRole("button", { name: "Save and share" }))

    await waitFor(() => {
      expect(h.updateWebServiceConfig).toHaveBeenCalledWith({
        token: "server-token",
        port: 3080,
        autoStart: false,
        publicShareUrl: "https://maxcode.example.com",
      })
      expect(getByLabelText("Share link")).toHaveValue(
        "https://maxcode.example.com/share#0123456789abcdef0123456789abcdef"
      )
    })

    await user.click(getByRole("button", { name: "Done" }))
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))

    await waitFor(() => {
      expect(getByRole("button", { name: "Create share link" })).toBeEnabled()
    })
    await user.click(getByRole("button", { name: "Create share link" }))
    await waitFor(() => {
      expect(h.createConversationShare).toHaveBeenCalledTimes(2)
      expect(getByLabelText("Share link")).toHaveValue(
        "https://maxcode.example.com/share#0123456789abcdef0123456789abcdef"
      )
    })
    expect(h.updateWebServiceConfig).toHaveBeenCalledTimes(1)
  })

  it("can use the local address once without saving it", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const { findByLabelText, getByLabelText, getByRole } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )

    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))
    await findByLabelText("Public share address")
    await user.click(
      getByRole("button", { name: "Use local address this time" })
    )

    await waitFor(() => {
      expect(getByLabelText("Share link")).toHaveValue(
        "http://localhost:3000/share#0123456789abcdef0123456789abcdef"
      )
    })
    expect(h.updateWebServiceConfig).not.toHaveBeenCalled()
    expect(h.webServiceConfig.publicShareUrl).toBeNull()
  })

  it("adds the original full conversation and its link directly to the draft across a tab switch", async () => {
    h.conversations = [{ id: 1, agent_type: "codex" }]
    h.webServiceConfig.publicShareUrl = "https://maxcode.example.com"
    let finish!: (
      value: Awaited<ReturnType<typeof h.createConversationShare>>
    ) => void
    h.createConversationShare.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const { rerender, getByLabelText, getByRole, queryByRole } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: enMessages.Todos.title }))
    fireEvent.click(getByRole("menuitem", { name: "Add conversation to todo" }))
    await waitFor(() =>
      expect(h.createConversationShare).toHaveBeenCalledWith(1, {})
    )
    expect(queryByRole("dialog")).toBeNull()
    expect(h.getConversationSharePreview).not.toHaveBeenCalled()
    rerender(withIntl(<ConversationDetailHeader {...B} />))
    await act(async () =>
      finish({ version: 2, token: "a".repeat(32), shared_at: "2026-11-18" })
    )
    const link = "https://maxcode.example.com/share#" + "a".repeat(32)
    expect(h.requestCreateTodo).toHaveBeenCalledExactlyOnceWith({
      title: "conv-a",
      text: `conv-a\n\nSee conversation: ${link}`,
      sourceUrl: link,
      conversationId: 1,
      shareOptions: {},
      canIncludeCodexSession: true,
    })
  })

  it.each([false, true])(
    "offers native recovery in the resulting full-session draft (link already created: %s)",
    async (createLinkFirst) => {
      h.conversations = [{ id: 1, agent_type: "codex" }]
      h.webServiceConfig.publicShareUrl = "https://maxcode.example.com"
      const user = userEvent.setup({ pointerEventsCheck: 0 })
      const { getByLabelText, getByRole, findByLabelText, queryByRole } =
        render(withIntl(<ConversationDetailHeader {...A} />))
      await user.click(getByLabelText("More actions"))
      await user.click(getByRole("menuitem", { name: "Share conversation" }))
      await waitFor(() => expect(getByRole("combobox")).toBeEnabled())
      expect(queryByRole("checkbox")).toBeNull()
      if (createLinkFirst) {
        await user.click(getByRole("button", { name: "Create share link" }))
        await findByLabelText("Share link")
      }
      await user.click(getByRole("button", { name: "Share and draft todo" }))
      expect(h.requestCreateTodo).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 1,
          shareOptions: {},
          canIncludeCodexSession: true,
        })
      )
      expect(h.createConversationShare).toHaveBeenCalledTimes(1)
      expect(h.createConversationShare).toHaveBeenCalledWith(1, {})
    }
  )

  it("prefills a share link from the normal share dialog using the runtime address", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const { getByLabelText, getByRole, findByLabelText } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))
    await findByLabelText("Public share address")
    await user.click(getByRole("button", { name: "Share and draft todo" }))

    expect(h.requestCreateTodo).toHaveBeenCalledWith({
      title: "conv-a",
      text: "conv-a\n\nSee conversation: http://localhost:3000/share#0123456789abcdef0123456789abcdef",
      sourceUrl: "http://localhost:3000/share#0123456789abcdef0123456789abcdef",
      conversationId: 1,
      shareOptions: {},
    })
    expect(h.createConversationShare).toHaveBeenCalledWith(1, {})
    expect(h.updateWebServiceConfig).not.toHaveBeenCalled()
    expect(h.setRoute).not.toHaveBeenCalled()
  })

  it("reuses the existing share URL when prefilling a todo", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    h.webServiceConfig.publicShareUrl = "https://maxcode.example.com"
    const { getByLabelText, getByRole, findByLabelText } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))
    await waitFor(() =>
      expect(getByRole("button", { name: "Create share link" })).toBeEnabled()
    )
    await user.click(getByRole("button", { name: "Create share link" }))
    await findByLabelText("Share link")
    await user.click(getByRole("button", { name: "Share and draft todo" }))
    expect(h.createConversationShare).toHaveBeenCalledTimes(1)
    expect(h.requestCreateTodo).toHaveBeenCalledWith({
      title: "conv-a",
      text: "conv-a\n\nSee conversation: https://maxcode.example.com/share#0123456789abcdef0123456789abcdef",
      sourceUrl:
        "https://maxcode.example.com/share#0123456789abcdef0123456789abcdef",
      conversationId: 1,
      shareOptions: {},
    })
  })

  it("does not open the todo editor when sharing fails and allows retry", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const { getByLabelText, getByRole } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )
    h.createConversationShare.mockRejectedValueOnce(new Error("Offline"))
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: enMessages.Todos.title }))
    fireEvent.click(getByRole("menuitem", { name: "Add conversation to todo" }))
    await waitFor(() =>
      expect(h.createConversationShare).toHaveBeenCalledTimes(1)
    )
    expect(h.requestCreateTodo).not.toHaveBeenCalled()
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: enMessages.Todos.title }))
    fireEvent.click(getByRole("menuitem", { name: "Add conversation to todo" }))
    await waitFor(() => expect(h.requestCreateTodo).toHaveBeenCalledTimes(1))
  })

  it("ignores a late share result after the share dialog closes", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const { getByLabelText, getByRole } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )
    h.webServiceConfig.publicShareUrl = "https://maxcode.example.com"
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))
    await waitFor(() =>
      expect(
        getByRole("button", { name: "Share and draft todo" })
      ).toBeEnabled()
    )
    let finish!: (share: {
      version: number
      token: string
      shared_at: string
    }) => void
    h.createConversationShare.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    await user.click(getByRole("button", { name: "Share and draft todo" }))
    await waitFor(() =>
      expect(h.createConversationShare).toHaveBeenCalledTimes(1)
    )
    await user.click(getByRole("button", { name: "Cancel" }))
    await act(async () => {
      finish({
        version: 2,
        token: "0123456789abcdef0123456789abcdef",
        shared_at: "2026-10-15T00:00:00Z",
      })
    })
    await waitFor(() =>
      expect(getByLabelText("More actions")).toBeInTheDocument()
    )
    expect(h.requestCreateTodo).not.toHaveBeenCalled()
  })

  it("rejects an empty selected sharing scope before handing off a todo draft", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const { getByLabelText, getByRole } = render(
      withIntl(<ConversationDetailHeader {...A} />)
    )
    h.webServiceConfig.publicShareUrl = "https://maxcode.example.com"
    await user.click(getByLabelText("More actions"))
    await user.click(getByRole("menuitem", { name: "Share conversation" }))
    await waitFor(() =>
      expect(
        getByRole("button", { name: "Share and draft todo" })
      ).toBeEnabled()
    )
    await user.click(getByRole("combobox"))
    await user.click(getByRole("option", { name: "Choose rounds" }))
    await user.click(getByRole("checkbox", { name: /Round 1/ }))
    await user.click(getByRole("checkbox", { name: /Round 2/ }))
    expect(getByRole("button", { name: "Share and draft todo" })).toBeDisabled()
    expect(h.requestCreateTodo).not.toHaveBeenCalled()
  })
})
