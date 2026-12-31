import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { SearchCommandDialog } from "@/components/conversations/search-command-dialog"
import {
  SearchDialogProvider,
  useSearchDialog,
} from "@/contexts/search-dialog-context"
import { listAllConversations, listConversationAgents } from "@/lib/api"
import enMessages from "@/i18n/messages/en.json"
import { requestSearchJump, useSearchJump } from "@/lib/message-search-jump"

// The active folder and its conversations, per test: the agent filter chips
// only render once the folder holds more than one agent type.
const workspace = vi.hoisted(() => ({
  deferred: false,
  openTab: vi.fn(() => true),
  resetFileTree: vi.fn(),
  activeFolderId: null as number | null,
  conversations: [] as { folder_id: number; agent_type: string }[],
}))

vi.mock("@/components/agent-icon", () => ({ AgentIcon: () => null }))

vi.mock("@/lib/api", () => ({
  listAllConversations: vi.fn(async () => []),
  searchConversationMessages: async function* (ids: number[], query: string) {
    yield [
      {
        conversationId: ids[0],
        turnIndex: 15,
        turnId: "answer",
        blockIndex: 1,
        snippet: `Answer: ${query}`,
      },
    ]
  },
  listConversationAgents: vi.fn(async () => ["grok", "codex"]),
}))

vi.mock("@/contexts/tab-context", () => ({
  useTabActions: () => ({ openTab: workspace.openTab }),
}))

vi.mock("@/contexts/workbench-route-context", () => ({
  useWorkbenchRoute: () => ({ openConversations: vi.fn() }),
}))

vi.mock("@/contexts/workspace-context", () => ({
  useWorkspaceActions: () => ({ openFilePreview: vi.fn() }),
}))

vi.mock("@/contexts/aux-panel-context", () => ({
  useAuxPanelContext: () => ({ revealInFileTree: vi.fn() }),
}))

vi.mock("@/contexts/active-folder-context", () => ({
  useActiveFolder: () => ({
    activeFolder: null,
    activeFolderId: workspace.activeFolderId,
  }),
}))

vi.mock("@/stores/app-workspace-store", () => ({
  useAppWorkspaceStore: (selector: (s: unknown) => unknown) =>
    selector({
      conversations: workspace.conversations,
      deferSettled: workspace.deferred,
      allFolders: [
        { id: 1, name: "backend", path: "/backend", kind: "project" },
        {
          id: 2,
          name: "frontend",
          alias: "Website",
          path: "/frontend",
          kind: "project",
        },
        { id: 3, name: "Hidden chat", path: "/chat", kind: "chat" },
      ],
    }),
}))

vi.mock("@/hooks/use-file-tree", () => ({
  useFileTree: () => ({
    allFiles: [],
    loading: false,
    reset: workspace.resetFileTree,
  }),
}))

function renderDialog() {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <SearchCommandDialog open onOpenChange={() => {}} />
    </NextIntlClientProvider>
  )
}

describe("conversation search scope contract", () => {
  it("searches message bodies independently of titles and forwards the original anchor", async () => {
    const user = userEvent.setup()
    vi.mocked(listAllConversations).mockResolvedValueOnce([
      {
        id: 42,
        folder_id: 2,
        title: "Unrelated title",
        agent_type: "codex",
      } as Awaited<ReturnType<typeof listAllConversations>>[number],
    ])
    renderDialog()
    await user.click(screen.getByRole("button", { name: "Messages" }))
    await user.type(
      screen.getByPlaceholderText(enMessages.Folder.search.messagePlaceholder),
      "数据库"
    )
    await user.click(await screen.findByText("Answer: 数据库"))
    expect(listAllConversations).toHaveBeenCalledWith({
      folder_ids: null,
      agent_type: null,
      search: null,
    })
    expect(useSearchJump.getState()).toEqual({
      query: "数据库",
      conversationId: 42,
      turnId: "answer",
      turnIndex: 15,
    })
    requestSearchJump(null)
  })

  it("starts a fresh global search each time the sidebar icon opens it", async () => {
    const user = userEvent.setup()
    function Harness() {
      const { open, setOpen } = useSearchDialog()
      return (
        <>
          <button onClick={() => setOpen(true)}>Start fresh</button>
          <SearchCommandDialog open={open} onOpenChange={setOpen} />
        </>
      )
    }
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <SearchDialogProvider>
          <Harness />
        </SearchDialogProvider>
      </NextIntlClientProvider>
    )
    await user.click(screen.getByText("Start fresh"))
    const input = screen.getByPlaceholderText(
      enMessages.Folder.search.placeholder
    )
    expect(input).toHaveValue("")
    await user.type(input, "MaxCode")
    await waitFor(() =>
      expect(listAllConversations).toHaveBeenCalledWith({
        search: "MaxCode",
        folder_ids: null,
        agent_type: null,
      })
    )
    await user.clear(input)
    await user.type(input, "build")
    expect(input).toHaveValue("build")
    await user.keyboard("{Escape}")
    await user.click(screen.getByText("Start fresh"))
    expect(
      screen.getByPlaceholderText(enMessages.Folder.search.placeholder)
    ).toHaveValue("")
  })

  beforeEach(() => {
    vi.clearAllMocks()
    workspace.deferred = false
    workspace.activeFolderId = 1
    workspace.conversations = [
      { folder_id: 1, agent_type: "codex" },
      { folder_id: 2, agent_type: "grok" },
    ]
  })

  it("finds and opens an agent's settled thread even when no archive page is cached", async () => {
    workspace.deferred = true
    workspace.conversations = [{ folder_id: 1, agent_type: "codex" }]
    const user = userEvent.setup()
    const thread = {
      id: 74,
      folder_id: 2,
      title: "Archived notes",
      agent_type: "grok",
      status: "pending_review",
      lab_settled_at: 123,
      updated_at: new Date().toISOString(),
    } as Awaited<ReturnType<typeof listAllConversations>>[number]
    vi.mocked(listAllConversations).mockResolvedValueOnce([thread])
    renderDialog()
    await user.click(await screen.findByRole("button", { name: "Grok" }))
    expect(listConversationAgents).toHaveBeenCalledWith(null)
    await user.click(await screen.findByText("Archived notes"))
    expect(listAllConversations).toHaveBeenCalledWith({
      folder_ids: null,
      agent_type: "grok",
      search: null,
    })
    expect(workspace.openTab).toHaveBeenCalledWith(
      2,
      74,
      "grok",
      "Archived notes"
    )
  })

  it("searches globally despite an active folder and supports explicit folders", async () => {
    const user = userEvent.setup()
    renderDialog()
    const scope = screen.getByRole("button", { name: "Search" })
    expect(scope).toHaveTextContent("All folders")
    expect(screen.getByRole("button", { name: "Grok" })).toBeVisible()
    await user.type(
      screen.getByPlaceholderText(enMessages.Folder.search.placeholder),
      "auth"
    )
    await waitFor(() =>
      expect(listAllConversations).toHaveBeenLastCalledWith({
        folder_ids: null,
        search: "auth",
        agent_type: null,
      })
    )
    await user.click(scope)
    await user.click(screen.getByText("Website"))
    await waitFor(() =>
      expect(listAllConversations).toHaveBeenLastCalledWith({
        folder_ids: [2],
        search: "auth",
        agent_type: null,
      })
    )
    await user.click(scope)
    await user.click(screen.getByText("All folders"))
    await waitFor(() =>
      expect(listAllConversations).toHaveBeenLastCalledWith({
        folder_ids: null,
        search: "auth",
        agent_type: null,
      })
    )
  })

  it("keeps the folder selector compact and leaves room for the close button", () => {
    renderDialog()
    const scope = screen.getByRole("button", { name: "Search" })
    const close = screen.getByRole("button", { name: "Close" })

    expect(scope).toHaveClass("h-7", "w-auto", "max-w-[16rem]")
    expect(scope).not.toHaveClass("flex-1")
    expect(scope.parentElement).toHaveClass("min-w-0", "pr-16")
    expect(scope.parentElement).not.toContainElement(close)
    expect(close).toBeVisible()
  })

  it("keeps matches in last-updated order and shows their update times", async () => {
    const user = userEvent.setup()
    const now = Date.now()
    const daysAgo = (days: number) =>
      new Date(now - days * 86_400_000).toISOString()
    const recentlyUpdated = {
      id: 1,
      folder_id: 1,
      title: "Repair backend authentication",
      title_locked: false,
      agent_type: "codex",
      status: "completed",
      kind: "regular",
      model: null,
      git_branch: null,
      external_id: null,
      message_count: 0,
      child_count: 0,
      created_at: daysAgo(30),
      updated_at: daysAgo(1),
      pinned_at: null,
    } satisfies Awaited<ReturnType<typeof listAllConversations>>[number]
    vi.mocked(listAllConversations).mockResolvedValueOnce([
      recentlyUpdated,
      {
        ...recentlyUpdated,
        id: 2,
        title: "auth",
        created_at: daysAgo(10),
        updated_at: daysAgo(3),
      },
    ])
    renderDialog()
    await user.type(
      screen.getByPlaceholderText(enMessages.Folder.search.placeholder),
      "auth"
    )
    const options = await screen.findAllByRole("option")
    expect(options.map((option) => option.textContent)).toEqual([
      "Repair backend authenticationCodex1 day ago",
      "authCodex3 days ago",
    ])
  })

  it("shows and searches folder remarks in the app menu and supports keyboard selection", async () => {
    const user = userEvent.setup()
    renderDialog()
    await user.click(screen.getByRole("button", { name: "Search" }))
    expect(screen.getByText("Website")).toBeVisible()
    expect(screen.getByRole("option", { name: "Website" })).toHaveAttribute(
      "title",
      "/frontend"
    )
    expect(screen.queryByText("Hidden chat")).not.toBeInTheDocument()
    const search = screen.getByPlaceholderText(
      enMessages.Folder.conversationContextBar.searchFolder
    )
    await user.type(search, "Website")
    expect(screen.queryByText("backend")).not.toBeInTheDocument()
    await user.keyboard("{ArrowDown}{ArrowUp}{Enter}")
    expect(screen.getByRole("button", { name: "Search" })).toHaveTextContent(
      "Website"
    )
    expect(
      screen.queryByPlaceholderText(
        enMessages.Folder.conversationContextBar.searchFolder
      )
    ).not.toBeInTheDocument()
    expect(screen.getByRole("dialog")).toBeVisible()
  })

  it("restores all folders after closing and reopening", async () => {
    const user = userEvent.setup()
    const view = renderDialog()
    await user.click(screen.getByRole("button", { name: "Search" }))
    await user.click(screen.getByText("Website"))
    const dialog = (open: boolean) => (
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <SearchCommandDialog open={open} onOpenChange={() => {}} />
      </NextIntlClientProvider>
    )
    view.rerender(dialog(false))
    view.rerender(dialog(true))
    expect(screen.getByRole("button", { name: "Search" })).toHaveTextContent(
      "All folders"
    )
  })
})
