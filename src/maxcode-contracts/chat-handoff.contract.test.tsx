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
import type { ReactNode } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  clearMessageInputDraftV2,
  loadMessageInputDraft,
  saveMessageInputDraft,
} from "@/lib/message-input-draft"
import { ChatInput } from "@/components/chat/chat-input"
import { ComposerModelSettings } from "@/components/chat/codex-composer-settings"
import {
  useAgentHandoff,
  recentContext,
} from "@/components/conversations/agent-handoff"
import messages from "@/i18n/messages/en.json"
import { MAINTAINED_AGENT_TYPES } from "@/lib/maintained-agents"

const { call, bind, refresh } = vi.hoisted(() => ({
  call: vi.fn(),
  bind: vi.fn(),
  refresh: vi.fn(),
}))
vi.mock("@/components/chat/message-queue-display", () => ({
  MessageQueueDisplay: () => null,
}))
vi.mock("@/components/chat/message-input", () => ({
  MessageInput: () => <textarea aria-label="Draft" />,
}))
vi.mock("@/lib/transport", () => ({ getTransport: () => ({ call }) }))
vi.mock("@/lib/platform", () => ({
  subscribe: async () => () => {},
  onTransportReconnect: () => () => {},
}))
vi.mock("@/contexts/tab-context", () => ({
  useTabStore: {
    getState: () => ({
      tabs: [{ id: "tab", conversationId: 1, title: "Review" }],
      bindConversationTab: bind,
    }),
  },
}))
vi.mock("@/stores/app-workspace-store", () => ({
  useAppWorkspaceStore: { getState: () => ({ refreshConversations: refresh }) },
}))
const wrapper = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale="en" messages={messages}>
    {children}
  </NextIntlClientProvider>
)
const history = Array.from({ length: 12 }, (_, i) => [
  { role: "user" as const, text: "Q" + i },
  { role: "assistant" as const, text: "A" + i },
]).flat()
const draft = {
  displayText: "go",
  blocks: [{ type: "text" as const, text: "go" }],
}
beforeEach(() => {
  vi.clearAllMocks()
  call.mockImplementation(async (name, { submit }) =>
    name === "chat_handoff_status"
      ? null
      : submit
        ? { target: 2 }
        : {
            messages: history,
            sessionId: null,
            revision: "snapshot",
            target: null,
          }
  )
})
afterEach(() => {
  clearMessageInputDraftV2("conv:1")
  clearMessageInputDraftV2("conv:2")
})

it.each([true, false])(
  "reconciles a lost handoff response without erasing another device's draft (own request %s)",
  async (own) => {
    const { result } = renderHook(() => useAgentHandoff("tab", 1, "codex"), {
      wrapper,
    })
    await act(() => result.current.choose("pi"))
    saveMessageInputDraft("conv:1", "go")
    let submitted: string | undefined
    call.mockImplementation(async (name, { submit }) => {
      if (name === "chat_handoff_status")
        return {
          source: 1,
          target: 2,
          agent: "pi",
          requestId: own ? submitted : "other-device",
        }
      submitted = submit.requestId
      throw new Error("truncated response")
    })
    await act(() => result.current.send("conn", draft))
    expect(submitted).toBeTruthy()
    expect(call.mock.calls.filter(([, args]) => args.submit)).toHaveLength(1)
    expect(bind).toHaveBeenCalledWith("tab", 2, "pi", "Review", 2)
    expect(loadMessageInputDraft("conv:1")).toBeNull()
    expect(loadMessageInputDraft("conv:2")).toBe(own ? null : "go")
  }
)

it("previews a folder without moving, then binds the same agent and new cwd on send", async () => {
  const folder = { id: 8, path: "/correct" }
  call.mockImplementation(async (name, { submit }) => {
    if (name === "chat_handoff_status") return null
    if (submit) return { target: 2 }
    return { folder, messages: history, revision: "folder", target: null }
  })
  const { result } = renderHook(() => useAgentHandoff("tab", 1, "codex"), {
    wrapper,
  })
  await act(() => result.current.choose("codex", undefined, 8))
  expect(result.current.preview?.folder).toEqual(folder)
  act(() => result.current.cancel())
  expect(result.current.preview).toBeNull()
  expect(bind).not.toHaveBeenCalled()
  await act(() => result.current.choose("codex", undefined, 8))
  await act(() => result.current.send("correct-connection", draft))
  expect(call).toHaveBeenLastCalledWith("chat_handoff", {
    agent: "codex",
    source: 1,
    folderId: 8,
    submit: expect.objectContaining({
      connectionId: "correct-connection",
      context: recentContext(history, 10),
    }),
  })
  expect(bind).toHaveBeenCalledWith(
    "tab",
    2,
    "codex",
    "Review",
    2,
    8,
    "/correct"
  )
})

it("shares only selected recent questions and answers", () => {
  expect(recentContext(history, 0)).toBe("")
  expect(recentContext(history, 5)).toMatch(/^user: Q7\n/)
  expect(recentContext(history, 10)).toMatch(/^user: Q2\n/)
})
it("can cancel preview, then sends once and rebinds the same tab after confirmation", async () => {
  const { result } = renderHook(() => useAgentHandoff("tab", 1, "codex"), {
    wrapper,
  })
  await act(() => result.current.choose("pi"))
  expect(result.current.preview?.agent).toBe("pi")
  expect(bind).not.toHaveBeenCalled()
  act(() => result.current.cancel())
  expect(result.current.preview).toBeNull()
  await act(() => result.current.choose("pi"))
  await act(async () => {
    await Promise.all([
      result.current.send("conn", draft),
      result.current.send("conn", draft),
    ])
  })
  const submits = call.mock.calls.filter(([, input]) => input.submit)
  expect(submits).toHaveLength(1)
  expect(submits[0][1].submit.context).toBe(recentContext(history, 10))
  expect(bind).toHaveBeenCalledWith("tab", 2, "pi", "Review", 2)
})
it("does not revive an abandoned preview or bind on failure", async () => {
  const { result } = renderHook(() => useAgentHandoff("tab", 1, "codex"), {
    wrapper,
  })
  await act(async () => {
    const pending = result.current.choose("pi")
    result.current.cancel()
    await pending
  })
  expect(result.current.preview).toBeNull()
  await act(() => result.current.choose("pi"))
  call.mockRejectedValueOnce(new Error("offline"))
  await act(() => result.current.send("conn", draft))
  expect(result.current.preview?.agent).toBe("pi")
  expect(bind).not.toHaveBeenCalled()
})
it.each(MAINTAINED_AGENT_TYPES.map((agent_type) => ({ agent_type })))(
  "uses the full heading for agents without hiding active choices ($agent_type)",
  ({ agent_type }) => {
    const onSelect = vi.fn()
    const model = {
      key: "m",
      title: "Model",
      currentLabel: "Sample",
      currentValue: "x",
      groups: [
        {
          key: "a",
          name: null,
          options: [
            { value: "x", name: "Sample" },
            { value: "y", name: "Other" },
          ],
        },
      ],
      onSelect,
    }
    render(
      <ComposerModelSettings
        agentType={agent_type}
        agentSwitcher={<button>Agent row</button>}
        codex={agent_type === "codex"}
        model={model}
        reasoning={{
          ...model,
          title: "Effort",
          currentLabel: "High",
          groups: [],
        }}
      />,
      { wrapper }
    )
    fireEvent.click(screen.getByRole("button", { name: /Sample/ }))
    const popup = within(screen.getByRole("dialog"))
    expect(popup.getByText("Agent row")).toBeVisible()
    expect(popup.queryByRole("searchbox")).toBeNull()
    expect(popup.getAllByText("Sample")).toHaveLength(1)
    fireEvent.click(popup.getByText("Other"))
    expect(onSelect).toHaveBeenCalledWith("y")
  }
)

it.each(["empty", "edited", "recent"])(
  "requires review of a stale %s preview without resending",
  async (choice) => {
    function Chat() {
      const handoff = useAgentHandoff("tab", 1, "codex")
      return (
        <>
          <button onClick={() => void handoff.choose("pi")}>Pi</button>
          <button onClick={() => void handoff.send("conn", draft)}>Send</button>
          {handoff.banner}
        </>
      )
    }
    render(<Chat />, { wrapper })
    fireEvent.click(screen.getByRole("button", { name: "Pi" }))
    const t = messages.Folder.chat.handoff
    fireEvent.click(await screen.findByRole("button", { name: /Codex → Pi/ }))
    const editor = await screen.findByLabelText(t.edit)
    if (choice === "empty") fireEvent.click(screen.getByText(t.empty))
    if (choice === "edited")
      fireEvent.change(editor, { target: { value: "share this only" } })
    if (choice === "recent")
      fireEvent.click(screen.getByText(t.rounds.replace("{count}", "5")))
    call.mockRejectedValueOnce({
      code: "invalid_input",
      message: "stale",
      i18n_key: "Folder.chat.handoff.stale",
    })
    fireEvent.click(screen.getByText("Send"))
    expect(await screen.findByRole("alert")).toHaveTextContent(t.stale)
    fireEvent.click(screen.getByText("Send"))
    expect(call.mock.calls.filter(([, args]) => args.submit)).toHaveLength(1)
    const more = [...history, { role: "user" as const, text: "Latest" }]
    call.mockResolvedValueOnce({
      messages: more,
      target: null,
      sessionId: null,
      revision: "new",
    })
    fireEvent.click(screen.getByRole("button", { name: t.refresh }))
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
    expect(await screen.findByLabelText(t.edit)).toHaveValue(
      choice === "empty"
        ? ""
        : choice === "edited"
          ? "share this only"
          : recentContext(more, 5)
    )
    expect(bind).not.toHaveBeenCalled()
  }
)

const smartPreview = {
  messages: history,
  revision: "fresh",
  target: null,
  sessionId: null,
  smart: {
    original: "#1 user: Build the picker",
    decisions: ["#8 user: Only show enabled agents"],
    recent: ["#55 user: Test mobile", "#56 assistant: Ready"],
    results: ["#54 result: shell: completed, 35 passed"],
    beforeTurn: 48,
  },
  canRead: true,
}

function SmartChat() {
  const handoff = useAgentHandoff("tab", 1, "codex")
  return (
    <>
      <button onClick={() => void handoff.choose("claude_code")}>Switch</button>
      <button onClick={() => void handoff.send("conn", draft)}>Send</button>
      <ChatInput
        handoffBanner={handoff.banner}
        status="connected"
        promptCapabilities={{
          image: false,
          audio: false,
          embedded_context: false,
        }}
        onSend={vi.fn()}
        onCancel={vi.fn()}
      />
    </>
  )
}
async function openSmart(canRead = true) {
  call.mockImplementation(async (name, { submit, beforeTurn }) => {
    if (name === "chat_handoff_status") return null
    if (submit) return { target: 2 }
    if (beforeTurn)
      return {
        revision: "fresh",
        page: {
          items: [
            { role: "user", text: beforeTurn === 48 ? "#47 one" : "#35 two" },
          ],
          next_before_turn: beforeTurn === 48 ? 36 : undefined,
        },
      }
    return { ...smartPreview, canRead }
  })
  render(<SmartChat />, { wrapper })
  fireEvent.click(screen.getByText("Switch"))
  const t = messages.Folder.chat.handoff
  const trigger = await screen.findByRole("button", {
    name: /Codex → Claude Code/,
  })
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(trigger.closest("[data-agent-handoff]")?.nextElementSibling).toBe(
    screen.getByLabelText("Draft")
  )
  fireEvent.click(trigger)
  const editor = (await screen.findByLabelText(t.edit)) as HTMLTextAreaElement
  return { editor, t }
}
async function submitSmart() {
  await act(async () => {
    fireEvent.click(screen.getByText("Send"))
  })
  const sends = call.mock.calls.filter(([, args]) => args.submit)
  expect(sends).toHaveLength(1)
  return sends[0][1].submit
}

it("defaults to an editable smart handoff and sends the visible bounded history reference", async () => {
  const { editor, t } = await openSmart()
  expect(screen.getByRole("button", { name: t.smart })).toHaveAttribute(
    "aria-pressed",
    "true"
  )
  expect(editor.value).toContain(t.original)
  expect(editor.value).toContain("Build the picker")
  expect(editor.value).toContain("Only show enabled agents")
  expect(editor.value).toContain("Test mobile")
  expect(editor.value).toContain("35 passed")
  expect(
    screen.getByRole("checkbox", { name: /Allow the next agent/ })
  ).toBeChecked()
  const link = "get_session_info(session_id=1, before_turn=48)"
  expect(screen.getByText(link)).toBeVisible()
  const submit = await submitSmart()
  expect(submit.context).toBe(editor.value + "\n\n" + link)
  expect(submit.historyBefore).toBe(48)
})

it.each(["off", "empty", "manual", "fixed"])(
  "does not grant history access for %s",
  async (choice) => {
    const { editor, t } = await openSmart()
    if (choice === "off") fireEvent.click(screen.getByRole("checkbox"))
    if (choice === "empty") fireEvent.click(screen.getByText(t.empty))
    if (choice === "manual")
      fireEvent.change(editor, { target: { value: "share this only" } })
    if (choice === "fixed")
      fireEvent.click(screen.getByText(t.rounds.replace("{count}", "5")))
    const value = editor.value
    const submit = await submitSmart()
    expect(submit.historyBefore).toBeUndefined()
    expect(submit.context).toBe(value)
    expect(submit.context).not.toContain("get_session_info")
    if (choice === "empty") expect(value).toBe("")
    if (choice === "fixed") expect(value).toBe(recentContext(history, 5))
    if (choice === "manual") expect(value).toBe("share this only")
  }
)

it("lets agents without MCP receive selected older text without sharing the other pages", async () => {
  const { editor, t } = await openSmart(false)
  expect(screen.queryByRole("checkbox")).toBeNull()
  expect(call.mock.calls.filter(([, a]) => a.beforeTurn)).toHaveLength(0)
  fireEvent.click(screen.getByText(t.empty))
  fireEvent.click(screen.getByText(t.older))
  expect(await screen.findByText("user: #47 one")).toBeVisible()
  fireEvent.click(screen.getByText(t.more))
  fireEvent.click(await screen.findByText("user: #35 two"))
  expect(editor.value).toBe("user: #35 two")
  const submit = await submitSmart()
  expect(submit.historyBefore).toBeUndefined()
  expect(submit.context).toBe("user: #35 two")
})

it("does not restore access after opt-out on refresh or append excerpts from another revision", async () => {
  const { editor, t } = await openSmart()
  fireEvent.click(screen.getByRole("checkbox"))
  call.mockResolvedValueOnce({
    revision: "other",
    page: { items: [{ role: "user", text: "wrong page" }] },
  })
  await act(async () => {
    fireEvent.click(screen.getByText(t.older))
  })
  expect(screen.queryByText(/wrong page/)).toBeNull()
  expect(editor.value).not.toContain("wrong page")
  expect(await screen.findByRole("alert")).toHaveTextContent(t.stale)
  fireEvent.click(screen.getByText("Send"))
  expect(call.mock.calls.filter(([, args]) => args.submit)).toHaveLength(0)
  call.mockResolvedValueOnce({
    ...smartPreview,
    revision: "latest",
    smart: { ...smartPreview.smart, recent: ["Updated"] },
  })
  fireEvent.click(screen.getByRole("button", { name: t.refresh }))
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  expect(
    ((await screen.findByLabelText(t.edit)) as HTMLTextAreaElement).value
  ).toContain("Updated")
  expect(screen.getByRole("checkbox", { hidden: true })).not.toBeChecked()
})

it.each([true, false])(
  "only requests AI after opt-in, shows the actual source and sends reviewed text (success %s)",
  async (success) => {
    try {
      const { t } = await openSmart()
      expect(call).toHaveBeenCalledWith(
        "chat_handoff",
        expect.objectContaining({ ai: false })
      )
      call.mockResolvedValueOnce({
        ...smartPreview,
        aiSummary: success ? "Review changes" : null,
      })
      await act(async () => {
        fireEvent.click(screen.getByRole("switch"))
      })
      expect(call).toHaveBeenCalledWith(
        "chat_handoff",
        expect.objectContaining({ ai: true })
      )
      expect(
        screen.getByRole("button", { name: /Codex → Claude Code/ })
      ).toHaveTextContent(success ? t.ai : t.fallback)
      if (!success)
        expect(screen.getByRole("status")).toHaveTextContent(t.fallback)
      const editor = screen.getByLabelText(t.edit) as HTMLTextAreaElement
      expect(editor.value).toContain(
        success ? "Review changes" : "Build the picker"
      )
      fireEvent.change(editor, { target: { value: "Reviewed text" } })
      const submit = await submitSmart()
      expect(submit.context).toEqual("Reviewed text")
      expect(submit.historyBefore).toBeUndefined()
    } finally {
      localStorage.removeItem("maxcode.handoff.ai")
    }
  }
)

it.each([false, true])(
  "keeps edits when the handoff panel closes and cancels only on explicit request (mobile %s)",
  async (mobile) => {
    const match = window.matchMedia
    const media = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query) =>
        query === "(max-width: 767px)"
          ? { ...match(query), matches: mobile }
          : match(query)
      )
    try {
      const { editor, t } = await openSmart()
      const panel = screen.getByRole("dialog")
      expect(panel).toHaveAttribute(
        "data-slot",
        mobile ? "drawer-popup" : "popover-content"
      )
      expect(panel).toHaveTextContent(
        t.onSend.replace("{agent}", "Claude Code")
      )
      fireEvent.change(editor, { target: { value: "My handoff" } })
      fireEvent.click(within(panel).getByRole("button", { name: t.done }))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
      const trigger = screen.getByRole("button", {
        name: /Codex → Claude Code/,
      })
      expect(trigger).toHaveTextContent(t.edited)
      fireEvent.click(trigger)
      expect(await screen.findByLabelText(t.edit)).toHaveValue("My handoff")
      fireEvent.click(screen.getByRole("button", { name: t.cancel }))
      expect(screen.queryByRole("dialog")).toBeNull()
      expect(
        screen.queryByRole("button", { name: /Codex → Claude Code/ })
      ).toBeNull()
      expect(bind).not.toHaveBeenCalled()
      expect(call.mock.calls.some(([, args]) => args.submit)).toBe(false)
    } finally {
      media.mockRestore()
    }
  }
)
