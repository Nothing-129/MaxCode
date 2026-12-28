import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AutomationEditor } from "@/components/automations/automation-editor"
import {
  useAppWorkspaceStore,
  resetAppWorkspaceStore,
} from "@/stores/app-workspace-store"
import en from "@/i18n/messages/en.json"
import type {
  AgentOptionsSnapshot,
  AutomationDraft,
  SessionConfigOptionInfo,
} from "@/lib/types"

const { getSnapshot } = vi.hoisted(() => ({ getSnapshot: vi.fn() }))

vi.mock("@/components/chat/agent-selector", () => ({
  AgentSelector: () => null,
}))
vi.mock("@/components/chat/composer/rich-composer", () => ({
  RichComposer: () => null,
}))
vi.mock("@/components/automations/composer-invocations", () => ({
  ComposerInvocationsPopup: () => null,
  useComposerInvocations: () => ({}),
}))
vi.mock("@/components/automations/use-agent-options", () => ({
  useAgentOptions: (agent: string) => ({
    snapshot: getSnapshot(),
    snapshotAgentType: agent,
    ensure: async () => getSnapshot(),
  }),
}))
vi.mock("@/components/automations/cron-builder-dialog", () => ({
  CronBuilderDialog: () => null,
}))
vi.mock("@/components/automations/automation-todo-picker", () => ({
  AutomationTodoPicker: () => null,
}))
vi.mock("@/components/automations/automation-branch-picker", () => ({
  AutomationBranchPicker: () => <div data-testid="branch-picker" />,
}))
vi.mock("@/components/shared/folder-select", () => ({
  FolderSelect: ({
    value,
    allLabel,
    onSelectAll,
  }: {
    value: number | null
    allLabel?: string
    onSelectAll?: () => void
  }) => (
    <div>
      <span data-testid="target">
        {value == null ? allLabel : String(value)}
      </span>
      {allLabel && <button onClick={onSelectAll}>{allLabel}</button>}
    </div>
  ),
}))

const draft: AutomationDraft = {
  name: "Daily chat check",
  enabled: true,
  trigger_kind: "manual",
  cron: null,
  timezone: "Asia/Shanghai",
  agent_type: "codex",
  root_folder_id: 1,
  isolation: "shared_in_root",
  branch: "main",
  is_remote_branch: false,
  config: {
    display_text: "Check today's unfinished items",
    prompt_blocks: [],
    mode_id: null,
    config_values: {},
  },
}
function mount(value: AutomationDraft) {
  const submit = vi.fn().mockResolvedValue(undefined)
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AutomationEditor
        automation={value}
        onSubmit={submit}
        onCancel={() => {}}
      />
    </NextIntlClientProvider>
  )
  return submit
}

function configOption(
  id: string,
  name: string,
  options: { value: string; name: string; description?: string }[]
): SessionConfigOptionInfo {
  return {
    id,
    name,
    kind: {
      type: "select",
      current_value: options[0].value,
      options,
      groups: [],
    },
  }
}

describe("Chat automation editor", () => {
  beforeEach(() => {
    getSnapshot.mockReset().mockReturnValue(null)
    resetAppWorkspaceStore()
    useAppWorkspaceStore.setState({
      folders: [
        {
          id: 1,
          name: "Project",
          path: "/tmp/project",
          kind: "regular",
          parent_id: null,
        },
      ] as ReturnType<typeof useAppWorkspaceStore.getState>["folders"],
    })
  })
  it.each(["fast-mode", "fast_mode"])(
    "shows saved %s on as Fast when the probe now returns a boolean",
    async (id) => {
      getSnapshot.mockReturnValue({
        modes: null,
        available_commands: [],
        config_options: [
          configOption("model", "Model", [
            { value: "gpt-6.2-sol", name: "GPT-6.2-Sol" },
          ]),
          {
            id: "fast-mode",
            name: "Fast",
            kind: { type: "boolean", current_value: false },
          },
        ],
      })
      const submit = mount({
        ...draft,
        config: { ...draft.config, config_values: { [id]: "on" } },
      })
      fireEvent.click(screen.getByRole("button", { name: "6.2 Sol · Fast" }))
      expect(screen.getByRole("button", { name: "Fast" })).toHaveAttribute(
        "aria-pressed",
        "true"
      )
      fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
      await waitFor(() =>
        expect(submit).toHaveBeenCalledWith(
          expect.objectContaining({
            config: expect.objectContaining({
              config_values: { model: "gpt-6.2-sol", "fast-mode": "true" },
            }),
          })
        )
      )
    }
  )

  it("lets non-Codex jobs choose permission without replacing a block-only prompt", async () => {
    getSnapshot.mockReturnValue({
      modes: null,
      available_commands: [],
      config_options: [
        configOption("model", "Model", [
          { value: "sonnet", name: "Sonnet" },
          { value: "opus", name: "Opus" },
        ]),
        configOption("permission_mode", "Permission", [
          { value: "default", name: "Default" },
          { value: "acceptEdits", name: "Accept edits" },
        ]),
      ],
    })
    const blocks = [{ type: "text" as const, text: "Read the report" }]
    const submit = mount({
      ...draft,
      agent_type: "claude_code",
      config: { ...draft.config, display_text: "", prompt_blocks: blocks },
    })
    fireEvent.click(screen.getByRole("button", { name: "Sonnet" }))
    fireEvent.click(screen.getByRole("button", { name: "Permission: Default" }))
    fireEvent.click(screen.getByRole("button", { name: "Accept edits" }))
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Agent settings" })).getByRole(
        "button",
        { name: "Opus" }
      )
    )
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            display_text: "Read the report",
            prompt_blocks: blocks,
            config_values: { model: "opus", permission_mode: "acceptEdits" },
          }),
        })
      )
    )
  })

  it("edits Pi thinking only inside the model picker without pinning a conflicting mode", async () => {
    const levels = ["medium", "high"].map((value) => ({
      value,
      name: `Thinking: ${value}`,
    }))
    getSnapshot.mockReturnValue({
      modes: {
        current_mode_id: "medium",
        available_modes: levels.map(({ value, name }) => ({ id: value, name })),
      },
      available_commands: [],
      config_options: [
        configOption("model", "Model", [{ value: "astra", name: "Astra" }]),
        configOption("thought_level", "Thinking", levels),
      ],
    })
    const submit = mount({
      ...draft,
      agent_type: "pi",
      config: { ...draft.config, mode_id: "high" },
    })
    const user = userEvent.setup()
    expect(screen.queryByText(/^Thinking:/)).toBeNull()
    await user.click(screen.getByRole("button", { name: /Astra.*High/ }))
    await user.click(await screen.findByText("Medium"))
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            mode_id: null,
            config_values: { model: "astra", thought_level: "medium" },
          }),
        })
      )
    )
  })
  it("shows separate agent modes alongside models and persists the selection", async () => {
    getSnapshot.mockReturnValue({
      modes: {
        current_mode_id: "ask",
        available_modes: [
          { id: "ask", name: "Ask" },
          { id: "auto", name: "Auto" },
        ],
      },
      available_commands: [],
      config_options: [
        configOption("model", "Model", [{ value: "gem", name: "Gem" }]),
      ],
    })
    const submit = mount({ ...draft, agent_type: "grok" })
    const user = userEvent.setup()
    await user.click(screen.getByRole("button", { name: /Ask/ }))
    await user.click(
      await screen.findByRole("menuitemradio", { name: /^Auto/ })
    )
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({ mode_id: "auto" }),
        })
      )
    )
  })

  it("keeps a saved Full access preset when editing an existing scheduled task", async () => {
    getSnapshot.mockReturnValue({
      modes: null,
      available_commands: [],
      config_options: [
        configOption("model", "Model", [{ value: "astra", name: "Astra" }]),
        configOption("collaboration_mode", "Collaboration mode", [
          { value: "default", name: "Default" },
          { value: "plan", name: "Plan" },
        ]),
        configOption("mode", "Approval Preset", [
          { value: "read-only", name: "Read-only" },
          { value: "agent-full-access", name: "Full access" },
        ]),
      ],
    })
    const submit = mount({
      ...draft,
      trigger_kind: "schedule",
      cron: "30 18 * * *",
      config: { ...draft.config, config_values: { mode: "agent-full-access" } },
    })
    const user = userEvent.setup()
    expect(
      screen.queryByRole("button", { name: /Default|Full access/ })
    ).toBeNull()
    await user.click(screen.getByRole("button", { name: "Astra" }))
    const panel = within(screen.getByRole("dialog", { name: "Agent settings" }))
    expect(
      panel.getByRole("button", { name: "Approval Preset: Full access" })
    ).toBeInTheDocument()
    expect(panel.queryByText(/^(Default|Plan)$/)).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            config_values: { model: "astra", mode: "agent-full-access" },
          }),
        })
      )
    )
  })

  it("switches between Codex Fast and Ultrafast without saving both", async () => {
    getSnapshot.mockReturnValue({
      modes: null,
      available_commands: [],
      config_options: [
        configOption("model", "Model", [{ value: "astra", name: "Astra" }]),
        ...["fast-mode", "ultrafast-mode"].map((id) => ({
          id,
          name: id,
          kind: { type: "boolean", current_value: false },
        })),
      ],
    })
    const submit = mount({
      ...draft,
      config: { ...draft.config, config_values: { "ultrafast-mode": "true" } },
    })
    fireEvent.click(screen.getByRole("button", { name: "Astra · Ultrafast" }))
    fireEvent.click(screen.getByRole("button", { name: "Fast" }))
    expect(
      screen.getByRole("button", { name: "Astra · Fast" })
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            config_values: {
              model: "astra",
              "fast-mode": "true",
              "ultrafast-mode": "false",
            },
          }),
        })
      )
    )
  })

  it("uses the Codex chat picker and saves changes with the automation", async () => {
    const snapshot: AgentOptionsSnapshot = {
      modes: null,
      available_commands: [],
      config_options: [
        configOption("model", "Model", [
          { value: "gpt-6.2-sol", name: "GPT-6.2-Sol" },
          {
            value: "gpt-6.1",
            name: "GPT-6.1",
            description: "Previous generation model.",
          },
        ]),
        configOption("reasoning_effort", "Reasoning", [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ]),
        {
          id: "fast_mode",
          name: "Fast",
          kind: { type: "boolean", current_value: false },
        },
        configOption("approval_policy", "Permission", [
          { value: "workspace", name: "Workspace" },
          { value: "read-only", name: "Read only" },
        ]),
      ],
    }
    getSnapshot.mockReturnValue(snapshot)
    const submit = mount({
      ...draft,
      config: { ...draft.config, config_values: { model: "gpt-6.1" } },
    })
    expect(screen.queryByRole("button", { name: /^Reasoning:/ })).toBeNull()
    expect(
      screen.queryByRole("button", { name: "Permission: Workspace" })
    ).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "6.1 · Low" }))
    const panel = within(screen.getByRole("dialog", { name: "Agent settings" }))
    expect(panel.getByRole("button", { name: "6.1" })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
    const search = panel.getByRole("searchbox")
    fireEvent.change(search, { target: { value: "sol" } })
    expect(panel.queryByRole("button", { name: "6.1" })).toBeNull()
    fireEvent.keyDown(search, { key: "Enter", isComposing: true })
    expect(
      screen.getByRole("button", { name: "6.1 · Low" })
    ).toBeInTheDocument()
    fireEvent.keyDown(search, { key: "Enter" })
    expect(submit).not.toHaveBeenCalled()
    fireEvent.click(panel.getByRole("button", { name: "High" }))
    fireEvent.click(panel.getByRole("button", { name: "Fast" }))
    fireEvent.click(
      panel.getByRole("button", { name: "Permission: Workspace" })
    )
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Permission" })).getByRole(
        "button",
        { name: "Read only" }
      )
    )
    expect(
      screen.getByRole("button", { name: "6.2 Sol · High · Fast" })
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            config_values: {
              model: "gpt-6.2-sol",
              reasoning_effort: "high",
              fast_mode: "true",
              approval_policy: "read-only",
            },
          }),
        })
      )
    )
  })
  it("switches a pinned project automation to chat and clears its Git fields", async () => {
    const submit = mount(draft)
    expect(screen.getByTestId("branch-picker")).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: en.Automations.targetChat })
    )
    expect(screen.queryByTestId("branch-picker")).not.toBeInTheDocument()
    expect(
      screen.queryByRole("checkbox", { name: en.Automations.isolationWorktree })
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          root_folder_id: null,
          branch: null,
          is_remote_branch: false,
          isolation: "shared_in_root",
        })
      )
    )
  })
  it("preserves a saved chat target when project folders are available", async () => {
    const submit = mount({ ...draft, root_folder_id: null, branch: null })
    expect(screen.getByTestId("target")).toHaveTextContent(
      en.Automations.targetChat
    )
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({ root_folder_id: null })
      )
    )
  })
  it("requires a project for task-board automations even when no folders exist", async () => {
    useAppWorkspaceStore.setState({ folders: [] })
    const submit = mount({
      ...draft,
      root_folder_id: null,
      config: { ...draft.config, action: "enqueue_task" },
    })
    expect(
      screen.queryByRole("button", { name: en.Automations.targetChat })
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      en.Automations.errorFolder
    )
    expect(submit).not.toHaveBeenCalled()
  })
  it("switches a project automation to a reusable chat", async () => {
    const submit = mount(draft)
    fireEvent.click(screen.getByText(en.Automations.advancedExecution))
    fireEvent.click(
      screen.getByRole("button", { name: en.Automations.sessionReuse })
    )
    expect(screen.getByTestId("target")).toHaveTextContent(
      en.Automations.targetChat
    )
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          root_folder_id: null,
          branch: null,
          config: expect.objectContaining({ session_mode: "reuse_chat" }),
        })
      )
    )
  })
  it("offers only schedule and manual triggers for new automations", () => {
    mount(draft)
    expect(
      screen.queryByRole("button", { name: en.Automations.triggerMessage })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: en.Automations.triggerSchedule })
    ).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: en.Automations.triggerManual })
    ).toBeInTheDocument()
    expect(
      screen.queryByLabelText(en.Automations.messageKeywords)
    ).not.toBeInTheDocument()
  })
  it("offers event batching and saves message triggers without a cron or a project", async () => {
    const submit = mount({
      ...draft,
      trigger_kind: "message",
      root_folder_id: null,
      branch: null,
      config: { ...draft.config, session_mode: "reuse_chat" },
    })
    fireEvent.click(screen.getByText(en.Automations.advancedExecution))
    expect(
      screen.getByRole("button", { name: en.Automations.sessionNew })
    ).toBeDisabled()
    expect(screen.queryByTestId("branch-picker")).not.toBeInTheDocument()
    expect(
      screen.getByText(
        en.Automations.messageBatchMinutes.replace("{minutes}", "10")
      )
    ).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(en.Automations.messageKeywords), {
      target: { value: "todo" },
    })
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          trigger_kind: "message",
          cron: null,
          root_folder_id: null,
          config: expect.objectContaining({
            session_mode: "reuse_chat",
            message_trigger: {
              scope: "at-me",
              target: "",
              profile: "",
              keywords: "todo",
              batch_minutes: 10,
            },
          }),
        })
      )
    )
  })
  it("validates a saved group listener before allowing a blank target", async () => {
    const submit = mount({
      ...draft,
      root_folder_id: null,
      trigger_kind: "message",
      branch: null,
      config: {
        ...draft.config,
        session_mode: "reuse_chat",
        message_trigger: {
          scope: "group",
          target: "",
          profile: "",
          keywords: "",
          batch_minutes: 0,
        },
      },
    })
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    expect(await screen.findByRole("alert")).toHaveTextContent(
      en.Automations.errorMessageTarget
    )
    expect(submit).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(en.Automations.messageGroup), {
      target: { value: "Operations" },
    })
    fireEvent.click(screen.getByRole("button", { name: en.Automations.save }))
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
  })
})
