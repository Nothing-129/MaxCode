import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import { WorkspaceNavigationRail } from "@/components/layout/workspace-navigation-rail"
import { TodosPage } from "@/components/todos/todos-page"
import { TodosViewProvider } from "@/contexts/todos-view-context"
import en from "@/i18n/messages/en.json"
import {
  todoCall,
  todoOriginCall,
  todoUnreadCount,
  type TodoState,
} from "@/lib/todos"

const events = vi.hoisted(
  () => new Set<(payload: { scope_id: string }) => void>()
)
vi.mock("@/lib/platform", async (original) => ({
  ...(await original<typeof import("@/lib/platform")>()),
  subscribe: async (
    event: string,
    listener: (payload: { scope_id: string }) => void
  ) => {
    if (event === "todos://changed") events.add(listener)
    return () => events.delete(listener)
  },
  onTransportReconnect: () => () => {},
}))
vi.mock("@/lib/todos", async (original) => ({
  ...(await original<typeof import("@/lib/todos")>()),
  todoCall: vi.fn(),
  todoOriginCall: vi.fn(),
  todoUnreadCount: vi.fn(),
}))
vi.mock("@/lib/todo-team-events", () => ({
  subscribeRemoteTodoChanges: vi.fn(),
}))
vi.mock("@/contexts/sidebar-navigation-context", () => ({
  useSidebarNavigation: () => ({
    order: ["tasks"],
    view: "home",
    setView: vi.fn(),
  }),
}))
vi.mock("@/contexts/sidebar-context", () => ({
  useSidebarContext: () => ({ isOpen: true, toggle: vi.fn(), close: vi.fn() }),
}))
vi.mock("@/contexts/workbench-route-context", () => ({
  isTaskWorkspaceRoute: (route: string) => route === "tasks",
  useWorkbenchRoute: () => ({ routeId: "tasks", setRoute: vi.fn() }),
  useOptionalWorkbenchRoute: () => null,
}))
vi.mock("@/contexts/automations-view-context", () => ({
  useAutomationsView: () => ({ unseenFailures: 0 }),
}))
vi.mock("@/components/providers/update-provider", () => ({
  useAppUpdate: () => null,
}))
vi.mock("@/components/layout/sidebar-codex-quota", () => ({
  SidebarCodexQuota: () => null,
}))
vi.mock("@/components/layout/status-bar-alerts", () => ({
  StatusBarAlerts: () => null,
}))
vi.mock("@/components/settings/settings-about", () => ({
  SettingsAbout: () => null,
}))
vi.mock("@/components/todos/use-new-chat-from-todo", () => ({
  useNewChatFromTodo: () => vi.fn(),
}))

it("shows unread counts across scopes and only clears the opened todo on both clients", async () => {
  const state: TodoState = {
    mode: "personal",
    active_team_id: null,
    self_id: "personal",
    members: [],
    teams: [{ id: "joined", name: "Team", is_local: false, url: null }],
    team_code: null,
    public_url: null,
    todos: [
      {
        id: "todo",
        title: "Review the changes",
        content: "Details",
        status: "unclaimed",
        assignee_id: null,
        creator_id: "personal",
        revision: 1,
        unread: true,
        source_url: null,
        created_at: "2026-12-08T00:00:00Z",
        updated_at: "2026-12-08T00:00:00Z",
      },
    ],
  }
  let teamCount = 1
  vi.mocked(todoCall).mockImplementation(async () => structuredClone(state))
  vi.mocked(todoUnreadCount).mockImplementation(async (scope) =>
    scope === "personal" ? Number(state.todos[0].unread) : teamCount
  )
  vi.mocked(todoOriginCall).mockImplementation(async (request) => {
    expect(request).toEqual({
      action: "mark_read",
      origin: { scope_id: "personal", todo_id: "todo" },
    })
    state.todos[0].unread = false
    events.forEach((listener) => listener({ scope_id: "personal" }))
    return {
      origin: request.origin,
      todo: { ...state.todos[0] },
      mode: "personal",
      scope_key: "personal",
      scope_name: "Personal",
      self_id: "personal",
      members: [],
    }
  })
  const user = userEvent.setup()
  function client(mobile = false) {
    return within(
      render(
        <NextIntlClientProvider locale="en" messages={en}>
          <TodosViewProvider>
            <WorkspaceNavigationRail mobile={mobile} />
            <TodosPage />
          </TodosViewProvider>
        </NextIntlClientProvider>
      ).container
    )
  }

  const desktop = client()
  const mobile = client(true)
  for (const view of [desktop, mobile]) {
    expect(
      await view.findByRole("button", { name: "To-dos, 2 unread" })
    ).toHaveTextContent("2")
    expect(
      view.getByRole("button", { name: /Unread Review the changes/ })
    ).toBeVisible()
  }
  await user.click(desktop.getByRole("button", { name: "To-dos, 2 unread" }))
  expect(todoOriginCall).not.toHaveBeenCalled()
  await user.click(
    desktop.getByRole("button", { name: /Unread Review the changes/ })
  )
  expect(await screen.findByRole("dialog")).toBeVisible()
  await user.keyboard("{Escape}")

  for (const view of [desktop, mobile]) {
    expect(
      await view.findByRole("button", { name: "To-dos, 1 unread" })
    ).toHaveTextContent("1")
    expect(
      view.getByRole("button", { name: /^Review the changes/ })
    ).toBeVisible()
  }
  expect(todoOriginCall).toHaveBeenCalledTimes(1)

  await act(async () => {
    teamCount = 0
    events.forEach((listener) => listener({ scope_id: "joined" }))
  })
  await waitFor(() => {
    expect(
      desktop.getByRole("button", { name: en.Folder.sidebar.navigation.tasks })
    ).toBeVisible()
    expect(
      mobile.getByRole("button", { name: en.Folder.sidebar.navigation.tasks })
    ).toBeVisible()
  })
})
