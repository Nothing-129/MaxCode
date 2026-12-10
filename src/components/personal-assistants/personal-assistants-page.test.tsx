import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/i18n/messages/en.json"
import type { PersonalAssistant } from "@/lib/personal-assistants-api"
import type { WorkTask } from "@/lib/types"
import { PersonalAssistantsPage } from "./personal-assistants-page"

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  openChat: vi.fn(),
  tasks: vi.fn(),
  dispatch: vi.fn(),
  getFolder: vi.fn(),
  getConversation: vi.fn(),
  subscribe: vi.fn(async () => () => {}),
  workspace: {
    folders: [
      {
        id: 11,
        name: "Job project",
        kind: "regular",
        parent_id: null,
        git_branch: null,
      },
    ],
  },
}))

vi.mock("@/lib/personal-assistants-api", () => ({
  personalAssistantList: mocks.list,
  personalAssistantCreate: mocks.create,
  personalAssistantUpdate: mocks.update,
  personalAssistantOpenChat: mocks.openChat,
  personalAssistantTasks: mocks.tasks,
  personalAssistantDispatch: mocks.dispatch,
}))
vi.mock("@/lib/api", () => ({
  getFolder: mocks.getFolder,
  getFolderConversation: mocks.getConversation,
}))
vi.mock("@/lib/platform", () => ({
  onTransportReconnect: () => () => {},
  subscribe: mocks.subscribe,
}))
vi.mock("@/hooks/use-acp-agents", () => ({
  useAcpAgents: () => ({ agents: [] }),
}))
vi.mock("@/components/agent-icon", () => ({ AgentIcon: () => null }))
vi.mock("@/stores/app-workspace-store", () => ({
  useAppWorkspaceStore: (
    selector: (state: typeof mocks.workspace) => unknown
  ) => selector(mocks.workspace),
}))
vi.mock("@/components/canvas/canvas-conversation-surface", () => ({
  CanvasConversationSurface: ({
    conversationId,
    draftTarget,
  }: {
    conversationId: number
    draftTarget: { workingDir: string }
  }) => <output>{`${conversationId}:${draftTarget.workingDir}`}</output>,
}))
vi.mock("@/components/tasks/task-card", () => ({ StatusChip: () => null }))
vi.mock("./assistant-task-detail", () => ({
  AssistantTaskDetail: ({ task }: { task: WorkTask }) => (
    <p data-testid="task-details">{task.title}</p>
  ),
}))

const assistant: PersonalAssistant = {
  id: "test-assistant",
  name: "Release assistant",
  brain: "codex",
  worker: "grok",
  persona: "Verify releases",
  rules: "Keep the evidence",
  memory: "",
  workInstructions: "",
  conversationId: null,
}

function renderPage() {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <PersonalAssistantsPage />
    </NextIntlClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue([assistant])
  mocks.tasks.mockResolvedValue([])
})

describe("personal assistants", () => {
  it("creates an assistant and opens its own chat inside the page", async () => {
    const user = userEvent.setup()
    mocks.list.mockResolvedValue([])
    mocks.create.mockResolvedValue(assistant)
    mocks.openChat.mockResolvedValue({ ...assistant, conversationId: 42 })
    mocks.getConversation.mockResolvedValue({ summary: { folder_id: 12 } })
    mocks.getFolder.mockResolvedValue({ id: 12, path: "/assistant-home" })
    renderPage()

    await user.click(
      await screen.findByRole("button", { name: "Create assistant" })
    )
    const form = within(screen.getByRole("dialog"))
    await user.type(form.getByLabelText("Name"), assistant.name)
    await user.type(
      form.getByLabelText("What would you like it to help with?"),
      assistant.persona
    )
    await user.click(form.getByText("Advanced settings"))
    await user.selectOptions(form.getByLabelText("Task agent"), "grok")
    await user.click(form.getByRole("button", { name: "Create assistant" }))
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: assistant.name,
        brain: "codex",
        worker: "grok",
        persona: assistant.persona,
      })
    )

    await user.click(
      await screen.findByRole("button", { name: "Start conversation" })
    )
    expect(await screen.findByText("42:/assistant-home")).toBeVisible()
    expect(mocks.openChat).toHaveBeenCalledWith(assistant.id)
    expect(mocks.getFolder).toHaveBeenCalledWith(12)
    mocks.list.mockResolvedValue([
      {
        ...assistant,
        conversationId: 42,
        memory: "A lesson from the live chat",
      },
    ])
    await user.click(screen.getByRole("button", { name: "Edit assistant" }))
    await user.click(await screen.findByText("Advanced settings"))
    expect(screen.getByLabelText("Conversation agent")).toBeDisabled()
    expect(screen.getByLabelText("Memory")).toHaveValue(
      "A lesson from the live chat"
    )
  })

  it("finds the repaired conversation when the saved conversation was deleted", async () => {
    const user = userEvent.setup()
    mocks.list.mockResolvedValue([{ ...assistant, conversationId: 41 }])
    mocks.getConversation.mockRejectedValueOnce(
      new Error("Conversation not found")
    )
    mocks.getConversation.mockResolvedValueOnce({ summary: { folder_id: 12 } })
    mocks.getFolder.mockResolvedValue({ id: 12, path: "/assistant-home" })
    mocks.openChat.mockResolvedValue({ ...assistant, conversationId: 42 })
    renderPage()
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Conversation not found"
    )
    await user.click(screen.getByRole("button", { name: "Retry" }))
    expect(await screen.findByText("42:/assistant-home")).toBeVisible()
    expect(mocks.getConversation.mock.calls.map(([id]) => id)).toEqual([41, 42])
  })

  it("retries a failed dispatch with the same request ID and opens the linked task", async () => {
    const user = userEvent.setup()
    const task = {
      id: 18,
      title: "Verify the first result",
      folder_id: 11,
      status: "review",
      result_summary: "First result observed",
    }
    mocks.dispatch
      .mockRejectedValueOnce(new Error("Connection interrupted"))
      .mockImplementationOnce(async () => {
        mocks.tasks.mockResolvedValue([task])
        return task
      })
    renderPage()
    await user.click(await screen.findByRole("tab", { name: "Tasks" }))
    await user.selectOptions(screen.getByLabelText("Project"), "11")
    await user.type(screen.getByLabelText("Task title"), task.title)
    await user.type(
      screen.getByLabelText("Task request"),
      "  Check the first result\n  Keep a timestamp"
    )
    await user.click(screen.getByRole("button", { name: "Dispatch task" }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connection interrupted"
    )
    await user.click(screen.getByRole("button", { name: "Dispatch task" }))
    expect(await screen.findByText("First result observed")).toBeVisible()
    expect(mocks.dispatch).toHaveBeenNthCalledWith(
      2,
      mocks.dispatch.mock.calls[0][0]
    )
    expect(mocks.dispatch.mock.calls[0][0]).toMatchObject({
      id: assistant.id,
      folderId: 11,
      request: "  Check the first result\n  Keep a timestamp",
    })
    await user.click(screen.getByRole("button", { name: /Task details/ }))
    await waitFor(() =>
      expect(screen.getByTestId("task-details")).toHaveTextContent(task.title)
    )
  })
})
