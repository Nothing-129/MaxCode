import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import type { PropsWithChildren } from "react"
import { afterEach, expect, it, vi } from "vitest"
import {
  AcpConnectionsProvider,
  useAcpActions,
} from "@/contexts/acp-connections-context"
import { useConnection } from "@/hooks/use-connection"
import { useConnectionLifecycle } from "@/hooks/use-connection-lifecycle"
import { useDraftStartupReady } from "@/hooks/use-draft-startup-ready"
import { source } from "./contract-source"
import { useConversationSelectorPreview } from "@/hooks/use-conversation-selector-preview"
import {
  resetAcpAgentsStore,
  useAcpAgents,
  useDraftAgentStatus,
} from "@/hooks/use-acp-agents"
import {
  getCachedSelectors,
  resetSelectorsCache,
} from "@/lib/selectors-cache-storage"
import type { AttachHandlers } from "@/lib/transport/types"
import type { LiveSessionSnapshot } from "@/lib/types"

const transport = vi.hoisted(() => ({
  attach: vi.fn<
    (
      id: string,
      seq: number | undefined,
      handlers: AttachHandlers
    ) => {
      detach: () => void
    }
  >(() => ({ detach: vi.fn() })),
  connect: vi.fn(),
  setOption: vi.fn(),
  prompt: vi.fn(),
  status: vi.fn(),
  list: vi.fn(),
}))

const installed = {
  agent_type: "codex",
  name: "Codex",
  sort_order: 0,
  enabled: true,
  available: true,
  installed_version: "1.0.0",
  is_acp_adapter: true,
}

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/contexts/alert-context", () => ({
  useAlertContext: () => ({ pushAlert: vi.fn() }),
}))
vi.mock("@/contexts/active-folder-context", () => ({
  useActiveFolder: () => ({ activeFolder: null }),
}))
vi.mock("@/lib/platform", () => ({
  getEventStream: () => ({ attach: transport.attach }),
  subscribe: async () => () => {},
  onTransportReconnect: () => () => {},
}))
vi.mock("@/lib/transport", () => ({ getTransport: () => ({}) }))
vi.mock("@/contexts/task-context", () => {
  const tasks = { addTask: vi.fn(), updateTask: vi.fn(), removeTask: vi.fn() }
  return { useTaskContext: () => tasks }
})
vi.mock("@/lib/api", () => ({
  acpGetAgentStatus: transport.status,
  acpListEnabledAgents: transport.list,
  acpFindConnectionForConversation: async () => null,
  acpConnect: transport.connect,
  acpSetConfigOption: transport.setOption,
  acpPrompt: transport.prompt,
  acpDisconnect: async () => {},
}))

afterEach(() => {
  cleanup()
  localStorage.removeItem("maxcode:enabled-acp-agents:v1")
  resetAcpAgentsStore()
  localStorage.removeItem("maxcode:selectors-cache:v1")
  localStorage.removeItem("maxcode:selector-prefs")
  resetSelectorsCache()
  vi.clearAllMocks()
})

function Wrapper({ children }: PropsWithChildren) {
  return <AcpConnectionsProvider>{children}</AcpConnectionsProvider>
}

function pendingRegistry() {
  let resolve!: (agents: (typeof installed)[]) => void
  const promise = new Promise<(typeof installed)[]>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

it("shows the previous snapshot's model and thinking level while a new draft connects", async () => {
  transport.status.mockResolvedValue(installed)
  const snapshot: LiveSessionSnapshot = {
    connection_id: "first-connection",
    conversation_id: null,
    folder_id: null,
    status: "connected",
    external_id: "first-session",
    live_message: null,
    active_tool_calls: [],
    pending_permission: null,
    modes: null,
    current_mode: null,
    config_options: [
      {
        id: "model",
        name: "Model",
        category: "model",
        kind: {
          type: "select",
          groups: [],
          current_value: "gpt-5.4",
          options: [{ value: "gpt-5.4", name: "GPT-5.4" }],
        },
      },
      {
        id: "reasoning_effort",
        name: "Thinking level",
        category: "thought_level",
        kind: {
          type: "select",
          groups: [],
          current_value: "high",
          options: [{ value: "high", name: "High" }],
        },
      },
    ],
    prompt_capabilities: null,
    usage: null,
    fork_supported: false,
    available_commands: [],
    selectors_ready: true,
    event_seq: 5,
  }

  transport.connect.mockResolvedValueOnce("first-connection")
  const first = renderHook(() => useAcpActions(), { wrapper: Wrapper })
  await act(async () => {
    await first.result.current.connect("first", "codex", "/workspace")
  })
  const handlers = transport.attach.mock.calls[0][2]
  act(() => handlers.onSnapshot(snapshot, snapshot.event_seq))
  first.unmount()

  // Simulate a renderer restart: the next draft has only the persisted catalog.
  resetSelectorsCache()
  const next = renderHook(
    () => {
      const actions = useAcpActions()
      const draft = useConnection("next")
      const options = useConversationSelectorPreview({
        agentType: "codex",
        workingDir: "/workspace",
        conversationId: null,
        ready: draft.selectorsReady,
        configOptions: draft.configOptions,
      })
      return { actions, draft, options }
    },
    { wrapper: Wrapper }
  )
  act(() =>
    next.result.current.actions.markConnectPending(
      "next",
      "codex",
      "/workspace"
    )
  )

  expect(next.result.current.draft.status).toBe("connecting")
  expect(next.result.current.draft.selectorsReady).toBe(false)
  expect(next.result.current.draft.configOptions).toEqual(
    snapshot.config_options
  )
  transport.connect.mockResolvedValueOnce("second-connection")
  await act(async () => {
    await next.result.current.actions.connect("next", "codex", "/workspace")
  })
  const second = transport.attach.mock.calls[1][2]
  act(() => {
    second.onEvent({
      type: "session_started",
      session_id: "new-session",
      seq: 1,
      connection_id: "second-connection",
    })
    second.onEvent({
      type: "session_config_options",
      config_options: [],
      seq: 2,
      connection_id: "second-connection",
    })
  })
  expect(next.result.current.draft.sessionId).toBe("new-session")
  expect(next.result.current.draft.selectorsReady).toBe(false)
  expect(next.result.current.options).toEqual(snapshot.config_options)
  expect(getCachedSelectors("codex")?.configOptions).toEqual(
    snapshot.config_options
  )

  const updated = snapshot.config_options!.slice(0, 1)
  act(() =>
    second.onSnapshot(
      {
        ...snapshot,
        connection_id: "second-connection",
        external_id: "new-session",
        config_options: updated,
      },
      snapshot.event_seq
    )
  )
  expect(next.result.current.draft.selectorsReady).toBe(true)
  expect(next.result.current.options).toEqual(updated)
  expect(getCachedSelectors("codex")?.configOptions).toEqual(updated)

  act(() =>
    second.onEvent({
      type: "session_config_options",
      config_options: [],
      seq: 6,
      connection_id: "second-connection",
    })
  )
  expect(next.result.current.options).toEqual([])
  expect(getCachedSelectors("codex")?.configOptions).toEqual([])

  // Restoring an older chat preserves its own model and cannot reintroduce
  // a model the current CLI has removed from the draft picker.
  transport.connect.mockResolvedValueOnce("restored-connection")
  await act(async () => {
    await next.result.current.actions.connect(
      "history",
      "codex",
      "/workspace",
      "old-session",
      42
    )
  })
  const restored = transport.attach.mock.calls[2][2]
  act(() =>
    restored.onSnapshot(
      {
        ...snapshot,
        connection_id: "restored-connection",
        external_id: "old-session",
        conversation_id: 42,
      },
      snapshot.event_seq
    )
  )
  expect(getCachedSelectors("codex")?.configOptions).toEqual([])
})

it("paints the draft before autofocus or activation can start the CLI", async () => {
  vi.useFakeTimers()
  transport.status.mockResolvedValue(installed)
  transport.connect.mockResolvedValueOnce("painted-draft")
  try {
    const app = renderHook(
      ({ cwd }) => {
        const ready = useDraftStartupReady(true)
        return useConnectionLifecycle({
          contextKey: "welcome",
          agentType: "codex",
          workingDir: cwd,
          isActive: ready,
        })
      },
      { wrapper: Wrapper, initialProps: { cwd: "/old" } }
    )
    act(() => app.result.current.handleFocus())
    act(() => {
      vi.advanceTimersToNextFrame()
    })
    expect(transport.status).not.toHaveBeenCalled()
    expect(transport.connect).not.toHaveBeenCalled()
    app.rerender({ cwd: "/current" })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(transport.connect).toHaveBeenCalledOnce()
    expect(transport.connect.mock.calls[0]).toContain("/current")
    app.unmount()
  } finally {
    vi.useRealTimers()
  }
})

it("cancels an abandoned draft and never delays history or submitted work", () => {
  vi.useFakeTimers()
  try {
    const draft = renderHook(() => useDraftStartupReady(true))
    expect(draft.result.current).toBe(false)
    act(() => {
      vi.advanceTimersToNextFrame()
    })
    draft.unmount()
    expect(vi.getTimerCount()).toBe(0)
    const history = renderHook(() => useDraftStartupReady(false))
    expect(history.result.current).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
  const panel = source(
    "src/components/conversations/conversation-detail-panel.tsx"
  )
  expect(panel).toMatch(
    /useDraftStartupReady\(\s*!hasPersistedConversation && !hasSentMessage/
  )
  expect(panel).toContain(
    "isActive: isActive && startupReady && canAutoConnect"
  )
  expect(panel).toContain(
    "if (!startupReady || !isActive || !isChatDraft || workingDir) return"
  )
})

it("starts only the confirmed draft while the registry is pending, then reuses the live installation check", async () => {
  const registry = pendingRegistry()
  transport.list.mockReturnValueOnce(registry.promise)
  transport.status.mockResolvedValue(installed)
  transport.connect
    .mockResolvedValueOnce("first")
    .mockResolvedValueOnce("second")
  const initialProps: { confirmed: boolean; cwd?: string } = {
    confirmed: false,
    cwd: "/project",
  }
  const app = renderHook(
    ({ confirmed, cwd }) => {
      const agent = useDraftAgentStatus("codex", confirmed)
      const legacyAgent = useDraftAgentStatus("cline", true)
      const lifecycle = useConnectionLifecycle({
        contextKey: "first-draft",
        agentType: "codex",
        workingDir: cwd,
        isActive: agent.canStart,
      })
      return {
        lifecycle,
        agent,
        legacyAgent,
        actions: useAcpActions(),
        registry: useAcpAgents(),
      }
    },
    { wrapper: Wrapper, initialProps }
  )
  await waitFor(() => expect(transport.list).toHaveBeenCalledOnce())
  expect(app.result.current.agent.canQueue).toBe(true)
  expect(app.result.current.agent.canStart).toBe(false)
  expect(app.result.current.legacyAgent.canQueue).toBe(false)
  expect(app.result.current.legacyAgent.canStart).toBe(false)
  expect(transport.connect).not.toHaveBeenCalled()

  app.rerender({ confirmed: true, cwd: undefined })
  act(() => app.result.current.lifecycle.handleFocus())
  expect(transport.status).not.toHaveBeenCalled()
  app.rerender({ confirmed: true, cwd: "/project" })
  await waitFor(() => expect(transport.connect).toHaveBeenCalledOnce())
  expect(transport.status).toHaveBeenCalledExactlyOnceWith("codex")
  const { onEvent } = transport.attach.mock.calls[0][2]
  act(() => {
    onEvent({
      type: "status_changed",
      connection_id: "first",
      seq: 1,
      status: "connected",
    })
  })
  expect(app.result.current.lifecycle.selectorsLoading).toBe(true)
  act(() =>
    onEvent({ type: "selectors_ready", connection_id: "first", seq: 2 })
  )
  expect(app.result.current.lifecycle.selectorsLoading).toBe(false)
  const blocks = [{ type: "text" as const, text: "hello" }]
  await act(async () => {
    app.result.current.lifecycle.handleSend({ displayText: "hello", blocks })
  })
  expect(transport.prompt).toHaveBeenCalledExactlyOnceWith(
    "first",
    blocks,
    null,
    null,
    null
  )
  expect(app.result.current.registry.fresh).toBe(false)

  await act(async () => {
    registry.resolve([installed])
  })
  await act(async () => {
    await app.result.current.actions.connect(
      "second-draft",
      "codex",
      "/another-project"
    )
  })
  expect(transport.connect).toHaveBeenCalledTimes(2)
  expect(transport.status).toHaveBeenCalledOnce()

  // A settings refresh invalidates the shortcut before its list lands.
  const changed = pendingRegistry()
  transport.list.mockReturnValueOnce(changed.promise)
  transport.status.mockResolvedValueOnce({ ...installed, enabled: false })
  await act(async () => {
    void app.result.current.registry.refresh()
    await expect(
      app.result.current.actions.connect("third-draft", "codex", "/project")
    ).rejects.toThrow()
    changed.resolve([])
  })
  expect(transport.connect).toHaveBeenCalledTimes(2)
  expect(transport.status).toHaveBeenCalledTimes(2)
})

it.each([
  ["fast-mode", false, true],
  ["ultrafast-mode", false, true],
  ["model", "gpt-6.2-sol", "gpt-6.2-astra"],
  ["reasoning_effort", "high", "ultra"],
  ["mode", "read-only", "workspace-write"],
  ["collaboration_mode", "default", "plan"],
] as const)(
  "refreshes a live Codex picker when only %s changes",
  async (id, initial, changed) => {
    transport.status.mockResolvedValue(installed)
    transport.connect.mockResolvedValueOnce("speed-connection")
    const { result } = renderHook(
      () => ({ actions: useAcpActions(), draft: useConnection("speed") }),
      { wrapper: Wrapper }
    )
    await act(async () => {
      await result.current.actions.connect("speed", "codex", "/workspace")
    })
    const handlers = transport.attach.mock.calls[0][2]
    for (const [index, value] of [initial, changed, initial].entries()) {
      // The final reset comes from the server without a local edit.
      if (index === 1) {
        await act(async () => {
          await result.current.draft.setConfigOption(id, String(value))
        })
        expect(transport.setOption).toHaveBeenLastCalledWith(
          "speed-connection",
          id,
          String(value)
        )
      }
      act(() =>
        handlers.onEvent({
          type: "session_config_options",
          connection_id: "speed-connection",
          seq: index + 1,
          config_options: [
            {
              id,
              name: id,
              kind:
                typeof value === "boolean"
                  ? { type: "boolean", current_value: value }
                  : {
                      type: "select",
                      current_value: value,
                      groups: [],
                      options: [initial, changed].map((v) => ({
                        value: String(v),
                        name: String(v),
                      })),
                    },
            },
          ],
        })
      )
      expect(result.current.draft.configOptions?.[0].kind.current_value).toBe(
        value
      )
    }
  }
)

it.each([
  { options: [], groups: null },
  { options: [{ value: "x" }], groups: [] },
  {
    options: [],
    groups: [{ group: "provider", name: "Provider", options: null }],
  },
])(
  "ignores an incomplete cached selector before rendering a draft: %j",
  (fields) => {
    localStorage.setItem(
      "maxcode:selectors-cache:v1",
      JSON.stringify({
        codex: {
          configOptions: [
            {
              id: "model",
              name: "Model",
              kind: { type: "select", current_value: "x", ...fields },
            },
          ],
        },
        pi: {
          configOptions: [
            {
              id: "model",
              name: "Model",
              kind: {
                type: "select",
                current_value: "x",
                options: [],
                groups: [],
              },
            },
          ],
        },
      })
    )
    resetSelectorsCache()
    expect(getCachedSelectors("codex")).toBeNull()
    expect(getCachedSelectors("pi")?.configOptions?.[0].id).toBe("model")
  }
)
