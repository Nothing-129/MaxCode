import { fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { WorkspaceNavigationRail } from "@/components/layout/workspace-navigation-rail"
import { AssistantEditor } from "@/components/personal-assistants/assistant-editor"
import {
  WorkbenchRoutePage,
  WorkbenchRouteStrip,
} from "@/components/workbench/workbench-content"
import { SidebarNavigationProvider } from "@/contexts/sidebar-navigation-context"
import { WorkbenchRouteProvider } from "@/contexts/workbench-route-context"
import en from "@/i18n/messages/en.json"
import type { PersonalAssistant } from "@/lib/personal-assistants-api"
import { source } from "./contract-source"

const { close, createAssistant, updateAssistant } = vi.hoisted(() => ({
  close: vi.fn(),
  createAssistant: vi.fn(),
  updateAssistant: vi.fn(),
}))

vi.mock("@/contexts/sidebar-context", () => ({
  useSidebarContext: () => ({ isOpen: true, toggle: vi.fn(), close }),
}))
vi.mock("@/contexts/automations-view-context", () => ({
  useAutomationsView: () => ({ unseenFailures: 0 }),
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
vi.mock("@/components/automations/automations-page", () => ({
  AutomationsPage: () => null,
  AutomationsPageTitle: () => null,
}))
vi.mock("@/components/canvas/canvas-page", () => ({
  CanvasPage: () => null,
  CanvasPageTitle: () => null,
}))
vi.mock("@/components/forge/forge-page", () => ({
  ForgePage: () => null,
  ForgePageTitle: () => null,
}))
vi.mock("@/components/forge/forge-chrome-actions", () => ({
  ForgeChromeActions: () => null,
}))
vi.mock("@/components/todos/todos-page", () => ({
  TodosPage: () => null,
  TodosPageTitle: () => null,
}))
vi.mock("@/components/todos/todos-chrome-actions", () => ({
  TodosChromeActions: () => null,
}))
vi.mock("@/components/token-usage/token-usage-page", () => ({
  TokenUsagePage: () => null,
  TokenUsagePageTitle: () => null,
}))
vi.mock("@/components/personal-assistants/personal-assistants-page", () => ({
  PersonalAssistantsPage: () => <div>Assistant workspace</div>,
  PersonalAssistantsPageTitle: () => <h1>Assistants</h1>,
}))
vi.mock("@/hooks/use-acp-agents", () => ({
  useAcpAgents: () => ({
    agents: [
      {
        agent_type: "grok",
        enabled: true,
        available: true,
        installed_version: "1.0.0",
      },
    ],
  }),
}))
vi.mock("@/lib/personal-assistants-api", () => ({
  personalAssistantCreate: createAssistant,
  personalAssistantUpdate: updateAssistant,
}))

function openWorkbench(mobile: boolean) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <WorkbenchRouteProvider>
        <SidebarNavigationProvider>
          <WorkspaceNavigationRail mobile={mobile} />
          <WorkbenchRouteStrip />
          <WorkbenchRoutePage />
        </SidebarNavigationProvider>
      </WorkbenchRouteProvider>
    </NextIntlClientProvider>
  )
}

function openEditor(assistant: PersonalAssistant | null) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AssistantEditor
        assistant={assistant}
        onCancel={vi.fn()}
        onSaved={vi.fn()}
      />
    </NextIntlClientProvider>
  )
  return within(screen.getByRole("dialog"))
}

beforeEach(() => {
  localStorage.clear()
  close.mockClear()
})

describe("personal assistant editor", () => {
  const labels = en.personalAssistants

  it("creates an assistant using the basic fields and default agents", async () => {
    const user = userEvent.setup()
    const editor = openEditor(null)
    const name = editor.getByLabelText(labels.name)
    const purpose = editor.getByLabelText(labels.purposeLabel)

    expect(name).toBeVisible()
    expect(purpose).toBeVisible()
    expect(purpose).toHaveAccessibleDescription(labels.purposeExample)
    for (const label of [
      labels.brain,
      labels.worker,
      labels.rules,
      labels.memory,
      labels.workInstructions,
    ]) {
      const field = editor.queryByLabelText(label)
      if (field) expect(field).not.toBeVisible()
    }

    await user.type(name, "Message assistant")
    await user.type(purpose, "List messages that need a reply.")
    await user.click(editor.getByRole("button", { name: labels.create }))
    expect(createAssistant).toHaveBeenCalledWith({
      name: "Message assistant",
      brain: "grok",
      worker: "grok",
      persona: "List messages that need a reply.",
      rules: "",
      memory: "",
      workInstructions: "",
    })
  })

  it("preserves advanced choices while editing the purpose", async () => {
    const user = userEvent.setup()
    const draft = {
      name: "Project assistant",
      brain: "codex",
      worker: "grok",
      persona: "Review projects.",
      rules: "Keep the original deadlines.",
      memory: "The team holds its review on Tuesdays.",
      workInstructions: "Report any missing checks.",
    } as const
    const id = "project-assistant"
    const editor = openEditor({ ...draft, id, conversationId: 42 })
    const advanced = editor.getByText(labels.advancedSettings)
    const purpose = editor.getByLabelText(labels.purposeLabel)

    expect(purpose).toHaveValue(draft.persona)
    await user.click(advanced)
    expect(editor.getByLabelText(labels.memory)).toBeVisible()
    expect(editor.getByLabelText(labels.memory)).toHaveValue(draft.memory)
    await user.click(advanced)

    await user.clear(purpose)
    await user.type(purpose, "List my next steps for each project.")
    await user.click(editor.getByRole("button", { name: labels.save }))
    expect(updateAssistant).toHaveBeenCalledWith(id, {
      ...draft,
      persona: "List my next steps for each project.",
    })
  })
})

describe("dedicated personal assistants workbench", () => {
  it("reserves the assistant area for its own list and content on desktop", () => {
    expect(source("src/app/workspace/layout.tsx")).toMatch(
      /sidebarOpenRequested\s*&&\s*routeId !== "tokenUsage"\s*&&\s*routeId !== "personalAssistants"/
    )
  })

  it.each([false, true])(
    "opens from the function rail (mobile: %s)",
    (mobile) => {
      openWorkbench(mobile)
      expect(screen.queryByText("Assistant workspace")).not.toBeInTheDocument()

      const assistants = screen.getByRole("button", { name: "Assistants" })
      fireEvent.click(assistants)
      expect(assistants).toHaveAttribute("aria-current", "page")
      expect(screen.getByRole("heading", { name: "Assistants" })).toBeVisible()
      expect(screen.getByText("Assistant workspace")).toBeVisible()
      expect(close).toHaveBeenCalledTimes(mobile ? 1 : 0)

      fireEvent.click(screen.getByRole("button", { name: "Chats" }))
      expect(assistants).not.toHaveAttribute("aria-current")
      expect(screen.queryByText("Assistant workspace")).not.toBeInTheDocument()
    }
  )

  it("restores the area after reopening the workbench", () => {
    const initial = openWorkbench(false)
    fireEvent.click(screen.getByRole("button", { name: "Assistants" }))
    initial.unmount()

    openWorkbench(false)
    expect(screen.getByRole("button", { name: "Assistants" })).toHaveAttribute(
      "aria-current",
      "page"
    )
    expect(screen.getByText("Assistant workspace")).toBeVisible()
  })
})
