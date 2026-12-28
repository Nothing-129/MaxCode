import {
  render,
  screen,
  waitFor,
  cleanup,
  act,
  fireEvent,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { createRef, type ComponentProps } from "react"
import type { Editor } from "@tiptap/core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ReplySuggestionSlotContext } from "@/components/chat/composer/reply-suggestion-options"
import type { RichComposerHandle } from "@/components/chat/composer/rich-composer"
import { serializeDocToText } from "@/components/chat/composer/to-prompt-blocks"
import {
  clearMessageInputDraftV2,
  loadMessageInputDraftV2,
  saveMessageInputDraftV2,
} from "@/lib/message-input-draft"

// MessageInput holds its RichComposer handle internally and does not forward a
// ref, so capture that handle through a partial mock that still renders the real
// composer. The "insertion position" tests below drive the very Tiptap editor
// the attach-to-chat event writes into — setting its content + caret — then
// assert where the badge lands.
const composerHandle = vi.hoisted(() => ({
  current: null as RichComposerHandle | null,
}))
vi.mock("@/components/chat/composer/rich-composer", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/chat/composer/rich-composer")
    >()
  const React = await import("react")
  const Captured = React.forwardRef<
    RichComposerHandle,
    ComponentProps<typeof actual.RichComposer>
  >((props, ref) => {
    const assign = (handle: RichComposerHandle | null) => {
      composerHandle.current = handle
      if (typeof ref === "function") ref(handle)
      else if (ref) ref.current = handle
    }
    return React.createElement(actual.RichComposer, { ...props, ref: assign })
  })
  Captured.displayName = "CapturedRichComposer"
  return { ...actual, RichComposer: Captured }
})

// Mock the data hooks / platform so MessageInput mounts without hitting the
// backend. The reference-search provider and slash sources are all empty: this
// is a wiring smoke test (does the RichComposer-based input mount and reflect
// empty/send state), not a data test.
vi.mock("@/hooks/use-shortcut-settings", () => ({
  useShortcutSettings: () => ({
    shortcuts: { send_message: "enter", newline_in_message: "shift+enter" },
  }),
}))
// A vi.fn (not a bare arrow) so the `$` autocomplete tests can land the disk
// scan mid-test; defaults to "no skills" for every other test in this file.
const agentSkills = vi.hoisted(() => vi.fn(() => [] as unknown[]))
vi.mock("@/hooks/use-agent-skills", () => ({ useAgentSkills: agentSkills }))
vi.mock("@/hooks/use-built-in-experts", () => ({ useBuiltInExperts: () => [] }))
vi.mock("@/hooks/use-built-in-science", () => ({ useBuiltInScience: () => [] }))
vi.mock("@/hooks/use-enabled-skill-ids", () => ({
  useEnabledSkillIds: () => ({
    enabledIds: new Set(),
    ready: false,
    supported: true,
  }),
}))
vi.mock("@/components/chat/conversation-context-bar", () => ({
  ConversationContextBar: ({
    extraContent,
  }: {
    extraContent?: React.ReactNode
  }) => <div data-testid="ctx-bar">{extraContent}</div>,
  // The composer imports these to render the below-input folder/branch row.
  // Keep it hidden here (visibility → false) so these tests exercise the bare
  // composer without pulling in the picker's tab-store/git dependencies.
  ConversationFolderBranchPicker: () => null,
  useConversationFolderBranchPickerVisible: () => false,
}))
vi.mock("@/lib/platform", () => ({
  isDesktop: () => false,
  openFileDialog: vi.fn(),
}))
vi.mock("@/lib/transport", () => ({
  getActiveRemoteConnectionId: () => null,
}))
// Real classifier only recognizes actual backend NoActiveTurn payloads; the
// steering tests flip this per-case to drive the enqueue fallback.
vi.mock("@/lib/turn-busy", () => ({
  isNoActiveTurnRejection: vi.fn(() => false),
}))
// Nothing here mounts a Toaster, so toasts would vanish silently — record them
// instead. The steering tests assert the uploading gate's honest signal.
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), dismiss: vi.fn() },
}))
// Wrap-mock (rich-composer pattern above): render the REAL attachments hook,
// but let a test stage image attachments — the drop/paste pipelines that
// normally populate them need real files and upload endpoints.
type ComposerAttachmentsApi = ReturnType<
  typeof import("@/components/chat/composer/use-composer-attachments").useComposerAttachments
>
const attachmentsOverride = vi.hoisted(() => ({
  current: null as Partial<ComposerAttachmentsApi> | null,
}))
vi.mock(
  "@/components/chat/composer/use-composer-attachments",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/chat/composer/use-composer-attachments")
      >()
    return {
      ...actual,
      useComposerAttachments: (
        ...args: Parameters<typeof actual.useComposerAttachments>
      ) => {
        const real = actual.useComposerAttachments(...args)
        const override = attachmentsOverride.current
        return override ? { ...real, ...override } : real
      },
    }
  }
)
// virtua renders 0 rows under jsdom — render children directly so the large
// (searchable + virtualized) model list is exercisable here too.
vi.mock("virtua", async () => {
  const { forwardRef, useImperativeHandle } = await import("react")
  return {
    Virtualizer: forwardRef(function VirtualizerMock(
      props: { children?: React.ReactNode },
      ref: React.Ref<{ scrollToIndex: () => void }>
    ) {
      useImperativeHandle(ref, () => ({ scrollToIndex: () => {} }))
      return <>{props.children}</>
    }),
  }
})

// ModelOptionList mounts virtua only after the OverlayScrollbars viewport is
// surfaced via `onViewportRef`; jsdom never initializes OS, so drive it here.
vi.mock("@/components/ui/scroll-area", async () => {
  const { useEffect } = await import("react")
  return {
    ScrollArea: ({
      children,
      onViewportRef,
    }: {
      children?: React.ReactNode
      onViewportRef?: (el: HTMLElement | null) => void
    }) => {
      useEffect(() => {
        onViewportRef?.(document.createElement("div"))
      }, [onViewportRef])
      return <>{children}</>
    },
  }
})

// ModelOptionList sizes its scroll window in rem, so it reads the live zoom
// level — which throws outside an AppearanceProvider, and this suite renders the
// composer bare. Pin it at 100% (1rem = 16px). Spread the real module so the
// other appearance hooks keep their real (provider-requiring) behaviour instead
// of silently resolving to `undefined` if something here starts using one.
vi.mock("@/hooks/use-appearance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-appearance")>()),
  useZoomLevel: () => ({ zoomLevel: 100, setZoomLevel: () => {} }),
}))

import enMessages from "@/i18n/messages/en.json"
import type { PromptCapabilitiesInfo } from "@/lib/types"

import {
  MessageInput,
  type ComposerDraftHandle,
} from "@/components/chat/message-input"

const CAPS: PromptCapabilitiesInfo = {
  image: true,
  audio: false,
  embedded_context: true,
}

function renderInput(
  props: Partial<React.ComponentProps<typeof MessageInput>>
) {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <MessageInput onSend={vi.fn()} promptCapabilities={CAPS} {...props} />
    </NextIntlClientProvider>
  )
}

describe("ranked reply preview", () => {
  afterEach(() => {
    cleanup()
    attachmentsOverride.current = null
  })

  it("previews the hovered reply without writing a draft and restores the first on leave", async () => {
    const user = userEvent.setup()
    const slot = document.createElement("div")
    const onSend = vi.fn()
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <ReplySuggestionSlotContext.Provider value={{ slot, setSlot: vi.fn() }}>
          <MessageInput
            onSend={onSend}
            promptCapabilities={CAPS}
            promptSuggestion={["Run tests", "Show diff"]}
          />
        </ReplySuggestionSlotContext.Provider>
      </NextIntlClientProvider>
    )
    await screen.findByRole("textbox")
    const preview = () =>
      container.querySelector(".maxcode-composer-suggestion-preview")
    const reserved = () =>
      container.querySelector(
        '[data-composer-suggestion] > .invisible[aria-hidden="true"]'
      )
    expect(reserved()).toHaveTextContent(/^Show diff$/)
    expect(reserved()?.querySelector("button")).toBeNull()
    const second = slot.querySelectorAll("li button:first-child")[1]
    await user.hover(second)
    expect(preview()).toHaveTextContent(/^Show diff$/)
    expect(reserved()).toHaveTextContent(/^Run tests$/)
    expect(composerHandle.current!.isEmpty()).toBe(true)
    await user.unhover(second)
    expect(preview()).toHaveTextContent(/^Run tests$/)
    await user.hover(second)
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Tab" })
    expect(composerHandle.current!.getText()).toBe("Show diff")
    expect(reserved()).toBeNull()
    expect(onSend).not.toHaveBeenCalled()
  })

  it("keeps pills through typing and repeated replacements until the next turn", async () => {
    const slot = document.createElement("div")
    const onSend = vi.fn()
    const clearAttachments = vi.fn()
    attachmentsOverride.current = {
      imagePromptBlocks: () => [
        { type: "image", data: "aGk=", mime_type: "image/png" },
      ],
      clearAttachments,
    }
    const view = (isPrompting: boolean) => (
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <ReplySuggestionSlotContext.Provider value={{ slot, setSlot: vi.fn() }}>
          <MessageInput
            onSend={onSend}
            promptCapabilities={CAPS}
            promptSuggestion={["Run tests", "Show diff"]}
            isPrompting={isPrompting}
          />
        </ReplySuggestionSlotContext.Provider>
      </NextIntlClientProvider>
    )
    const { container, rerender } = render(view(false))
    await screen.findByRole("textbox")
    act(() => composerHandle.current!.setText("My draft"))
    expect(
      container.querySelector(".maxcode-composer-suggestion-preview")
    ).toBeNull()
    const insert = slot.querySelectorAll("li button:first-child")
    expect(insert).toHaveLength(2)
    fireEvent.click(insert[1])
    expect(composerHandle.current!.getText()).toBe("Show diff")
    fireEvent.click(insert[0])
    expect(composerHandle.current!.getText()).toBe("Run tests")
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.click(slot.querySelector('[aria-label="Send now: Show diff"]')!)
    expect(onSend).toHaveBeenCalledExactlyOnceWith(
      {
        blocks: [{ type: "text", text: "Show diff" }],
        displayText: "Show diff",
      },
      null
    )
    rerender(view(true))
    expect(slot).toBeEmptyDOMElement()
    expect(composerHandle.current!.getText()).toBe("Run tests")
    expect(clearAttachments).not.toHaveBeenCalled()
  })

  it.each(["Tab", "arrow"])(
    "previews and adopts only the top reply via %s",
    async (action) => {
      const onSend = vi.fn()
      const { container } = renderInput({
        promptSuggestion: ["Run the tests", "Show the diff"],
        onSend,
      })
      const editor = await screen.findByRole("textbox")
      const preview = container.querySelector(
        ".maxcode-composer-suggestion-preview"
      )
      expect(preview).toHaveTextContent(/^Run the tests$/)
      expect(composerHandle.current!.isEmpty()).toBe(true)
      if (action === "Tab") {
        fireEvent.keyDown(editor, { key: "Tab" })
      } else {
        fireEvent.click(
          screen.getByRole("button", {
            name: enMessages.Folder.chat.messageInput.acceptPromptSuggestion,
          })
        )
      }
      expect(composerHandle.current!.getText()).toBe("Run the tests")
      expect(onSend).not.toHaveBeenCalled()
    }
  )
})

describe("shared chat model picker", () => {
  it.each([390, 1280])("aligns agent marks at %ipx", (width) => {
    vi.stubGlobal("innerWidth", width)
    try {
      for (const [agentType, label, size] of [
        ["codex", "Codex", "size-3"],
        ["pi", "Pi", "size-3"],
        ["deepseek", "DeepSeek Harness", "size-3.5"],
      ] as const) {
        const { unmount } = renderInput({ agentType, configOptions: [model] })
        const name = agentType === "codex" ? "Test" : "gpt-test"
        const trigger = screen.getByRole("button", { name })
        const icon = trigger.firstElementChild
        expect(icon).toHaveAttribute("title", label)
        expect(icon).toHaveClass("size-3.5", "items-center", "justify-center")
        expect(icon?.firstElementChild).toHaveClass(size)
        expect(icon?.firstElementChild).not.toHaveClass("opacity-60")
        expect(icon?.nextElementSibling).toHaveTextContent(name)
        unmount()
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  const model = {
    id: "model",
    name: "Model",
    kind: {
      type: "select" as const,
      current_value: "a/gpt-test",
      groups: [],
      options: [
        { value: "a/gpt-test", name: "a/gpt-test" },
        { value: "b/gpt-test", name: "b/gpt-test" },
      ],
    },
  }

  it.each([
    ["claude_code", "effort"],
    ["pi", "thinking-level"],
    ["grok", "reasoning_effort"],
    ["deepseek", "reasoning"],
    ["antigravity", "thought_level"],
    ["zcode", "thinking"],
  ] as const)(
    "combines %s settings and sends native values",
    (agentType, id) => {
      const change = vi.fn()
      renderInput({
        agentType,
        onConfigOptionChange: change,
        configOptions: [
          model,
          {
            id,
            name: "Thinking",
            kind: {
              type: "select",
              current_value: "basic",
              groups: [],
              options: [
                { value: "basic", name: "Basic" },
                { value: "extended", name: "Extended" },
              ],
            },
          },
          { ...model, id: "permission_mode", name: "Permissions" },
        ],
      })
      fireEvent.click(screen.getByRole("button", { name: "gpt-test · Basic" }))
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "b/gpt-test" },
      })
      fireEvent.click(screen.getByRole("button", { name: "gpt-test b" }))
      fireEvent.click(screen.getByRole("button", { name: "Extended" }))
      expect(screen.getByRole("button", { name: /Permissions:/ })).toBeVisible()
      expect(screen.queryByRole("button", { name: "Fast" })).toBeNull()
      expect(change.mock.calls).toEqual([
        ["model", "b/gpt-test"],
        [id, "extended"],
      ])
    }
  )

  it("keeps a model-only catalog searchable without a second column or footer", () => {
    const change = vi.fn()
    renderInput({
      agentType: "pi",
      onConfigOptionChange: change,
      configOptions: [
        {
          ...model,
          kind: {
            ...model.kind,
            options: Array.from({ length: 30 }, (_, i) => ({
              value: `id-${i}`,
              name: `Model ${i}`,
            })),
            current_value: "id-0",
          },
        },
      ],
    })
    fireEvent.click(screen.getByRole("button", { name: "Model 0" }))
    const input = screen.getByLabelText(
      enMessages.Folder.chat.messageInput.searchModelAria
    )
    fireEvent.change(input, { target: { value: "Model 29" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(change).toHaveBeenCalledWith("model", "id-29")
    expect(screen.getByRole("dialog").querySelectorAll("section")).toHaveLength(
      1
    )
    expect(screen.queryByRole("button", { name: "Standard" })).toBeNull()
  })
})

describe("editing a sent message", () => {
  it("replaces the draft immediately even while the connection is unavailable", async () => {
    const draftKey = "test:edit-sent-message"
    const composerDraftRef = createRef<ComposerDraftHandle>()
    const onSend = vi.fn()
    saveMessageInputDraftV2(draftKey, {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "draft" }] },
      ],
    })
    const view = renderInput({
      composerDraftRef,
      draftStorageKey: draftKey,
      disabled: true,
      onSend,
    })
    try {
      await waitFor(() =>
        expect(composerHandle.current?.getText()).toBe("draft")
      )
      act(() => {
        expect(composerDraftRef.current?.replaceText("再查下")).toBe(true)
        expect(composerHandle.current?.getText()).toBe("再查下")
      })
      await waitFor(() =>
        expect(composerHandle.current?.getEditor()?.view.dom).toHaveFocus()
      )
      expect(onSend).not.toHaveBeenCalled()
    } finally {
      view.unmount()
      clearMessageInputDraftV2(draftKey)
    }
  })
})

describe("tab-activation auto-focus", () => {
  afterEach(() => cleanup())
  const draftKey = "test:tab-activation-focus"
  // The browser's answer to the primary-pointer query. Every other query
  // keeps the setup's desktop answer. `setPointer` changes it mid-session the
  // way docking a 2-in-1 does, telling whoever listens.
  let pointerCoarse = false
  const pointerListeners = new Set<() => void>()
  function setPointer(coarse: boolean) {
    pointerCoarse = coarse
    pointerListeners.forEach((listener) => listener())
  }
  beforeEach(() => {
    const desktop = window.matchMedia
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      query === "(pointer: coarse)"
        ? ({
            media: query,
            get matches() {
              return pointerCoarse
            },
            addEventListener: (_type: string, listener: () => void) =>
              pointerListeners.add(listener),
            removeEventListener: (_type: string, listener: () => void) =>
              pointerListeners.delete(listener),
          } as unknown as MediaQueryList)
        : desktop(query)
    )
  })
  afterEach(() => {
    vi.mocked(window.matchMedia).mockRestore()
    pointerListeners.clear()
    pointerCoarse = false
    clearMessageInputDraftV2(draftKey)
  })

  const composer = (isActive: boolean) => (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <MessageInput
        onSend={vi.fn()}
        promptCapabilities={CAPS}
        draftStorageKey={draftKey}
        isActive={isActive}
      />
    </NextIntlClientProvider>
  )
  const nextFrame = () =>
    act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    })
  async function mountReady(isActive: boolean, coarse: boolean) {
    setPointer(coarse)
    saveMessageInputDraftV2(draftKey, {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "draft" }] },
      ],
    })
    const view = render(composer(isActive))
    await waitFor(
      () =>
        expect(
          view.container.querySelector('[role="textbox"]')?.textContent
        ).toBe("draft"),
      { timeout: 5000 }
    )
    return view
  }

  describe.each([
    ["coarse", "leaves the composer unfocused", true, false],
    ["fine", "focuses the composer", false, true],
  ] as const)(
    "on a %s pointer, tab activation %s",
    (_pointer, _outcome, coarse, focused) => {
      it("when the session opens in an active tab", async () => {
        const { container } = await mountReady(true, coarse)
        await nextFrame() // Tiptap's deferred DOM focus
        const editor = container.querySelector('[role="textbox"]')
        expect(document.activeElement).toBe(focused ? editor : document.body)
      })

      it("when switching to a session already open in the background", async () => {
        const { container, rerender } = await mountReady(false, coarse)
        // Still in the background, the composer holds no focus, so whatever
        // the assertion below sees is the switch's doing.
        await nextFrame() // Tiptap's deferred DOM focus, were one scheduled
        expect(document.activeElement).toBe(document.body)

        rerender(composer(true))
        await nextFrame() // the auto-focus effect's own frame
        await nextFrame() // Tiptap's deferred DOM focus
        const editor = container.querySelector('[role="textbox"]')
        expect(document.activeElement).toBe(focused ? editor : document.body)
      })
    }
  )

  // Passing through a tab, activating it and moving on before a frame is
  // drawn, must not leave the caret in a composer that is no longer active.
  // In a tiled group that composer is still on screen.
  it("drops the pending focus when the tab goes inactive before its frame", async () => {
    const { rerender } = await mountReady(false, false)
    rerender(composer(true))
    rerender(composer(false))
    await nextFrame() // the auto-focus effect's own frame
    await nextFrame() // Tiptap's deferred DOM focus
    expect(document.activeElement).toBe(document.body)
  })

  // A pointer change is not a reason to focus. The session stays as it was,
  // with no caret and no keyboard, until the user taps the composer.
  it("leaves focus alone when the pointer turns fine mid-session", async () => {
    await mountReady(true, true)
    await nextFrame() // Tiptap's deferred DOM focus, were one scheduled
    expect(document.activeElement).toBe(document.body)

    act(() => setPointer(false))
    await nextFrame() // an auto-focus effect's own frame, were one scheduled
    await nextFrame() // Tiptap's deferred DOM focus
    expect(document.activeElement).toBe(document.body)
  })
})

describe("MaxCode pending steering draft preservation", () => {
  afterEach(() => {
    cleanup()
    composerHandle.current = null
    attachmentsOverride.current = null
    vi.clearAllMocks()
  })

  const MI = enMessages.Folder.chat.messageInput

  async function mountPrompting(
    props: Partial<React.ComponentProps<typeof MessageInput>> = {}
  ) {
    renderInput({
      isPrompting: true,
      disabled: true,
      onCancel: vi.fn(),
      onEnqueue: vi.fn(),
      // The prop defaults to the weaker `pull` promise, so the native cases
      // below have to say so explicitly; the pull case overrides it back.
      steerChannel: "native",
      ...props,
    })
    await waitFor(
      () => expect(composerHandle.current?.getEditor()).toBeTruthy(),
      { timeout: 5000 }
    )
    const editor = composerHandle.current?.getEditor()
    if (!editor) throw new Error("composer editor not mounted")
    return editor
  }

  function typeDraft(editor: Editor, text: string) {
    // insertContent dispatches a real transaction, so the composer's
    // empty-tracking flips (plain setContent doesn't emit an update).
    act(() => {
      editor.commands.insertContent(text)
    })
  }

  function enter(editor: Editor, options: KeyboardEventInit = {}) {
    fireEvent.keyDown(editor.view.dom, {
      key: "Enter",
      code: "Enter",
      ...options,
    })
  }

  it.each([true, false])(
    "shows the responding hint during Codex replies (live feedback %s)",
    async (enabled) => {
      const editor = await mountPrompting({
        agentType: "codex",
        onSteer: enabled ? vi.fn() : undefined,
        placeholder: "Codex is responding...",
        promptSuggestion: "Previous suggestion",
      })
      const hint = editor.view.dom.querySelector("[data-placeholder]")
      expect(hint).toHaveAttribute("data-placeholder", "Codex is responding...")
      expect(editor.view.dom).toHaveAttribute(
        "aria-label",
        "Codex is responding..."
      )
      expect(screen.queryByText("Previous suggestion")).toBeNull()
      typeDraft(editor, "More context")
      expect(editor.view.dom.querySelector("[data-placeholder]")).toBeNull()
    }
  )

  it("Pi can queue by tapping without a steering channel or stopping the reply", async () => {
    const user = userEvent.setup()
    const onEnqueue = vi.fn()
    const onCancel = vi.fn()
    const onSend = vi.fn()
    const editor = await mountPrompting({
      agentType: "pi",
      onEnqueue,
      onCancel,
      onSend,
    })
    expect(screen.queryByTitle(MI.queueMessage)).toBeNull()
    typeDraft(editor, "next task")
    const queue = await screen.findByRole("button", { name: MI.queueMessage })
    expect(screen.getByTitle(MI.cancel)).toBeInTheDocument()
    expect(screen.queryByLabelText(MI.steerIntoTurn)).toBeNull()
    await user.click(queue)
    expect(onEnqueue).toHaveBeenCalledTimes(1)
    expect(onEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ displayText: "next task" }),
      null
    )
    expect(onCancel).not.toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTitle(MI.queueMessage)).toBeNull())
  })

  it.each(["codex", "pi", "claude_code", "deepseek", "zcode"] as const)(
    "%s sends Enter and the primary button to the running turn and queues only when requested",
    async (agentType) => {
      const user = userEvent.setup()
      const onSteer = vi.fn().mockResolvedValue(undefined)
      const onEnqueue = vi.fn()
      const onCancel = vi.fn()
      const onSend = vi.fn()
      const editor = await mountPrompting({
        agentType,
        onSteer,
        onEnqueue,
        onCancel,
        onSend,
      })
      typeDraft(editor, "use the current turn")
      const stop = screen.getByTitle(MI.cancel)
      const steer = screen.getByTitle(MI.steerIntoTurn)
      for (const button of [stop, steer]) {
        expect(button).toHaveClass("h-8", "w-8", "rounded-full")
      }
      expect(stop.parentElement).toHaveClass("items-center")
      expect(stop.parentElement).toContainElement(steer)
      expect(stop).toHaveClass("bg-[#216ae4]", "text-white")
      expect(steer).toHaveClass("bg-[#216ae4]/10", "text-[#216ae4]")
      expect(steer.querySelector("svg")).toHaveClass("fill-current")
      enter(editor)
      await waitFor(() => expect(editor.isEmpty).toBe(true))
      expect(onSteer).toHaveBeenCalledWith("use the current turn", undefined)
      expect(onEnqueue).not.toHaveBeenCalled()

      typeDraft(editor, "after this turn")
      await user.click(screen.getByLabelText(MI.queueMessage))
      await user.click(
        await screen.findByRole("menuitem", { name: MI.queueMessage })
      )
      expect(onEnqueue).toHaveBeenCalledWith(
        expect.objectContaining({ displayText: "after this turn" }),
        null
      )
      expect(onSteer).toHaveBeenCalledTimes(1)
      typeDraft(editor, "steer again")
      await user.click(screen.getByTitle(MI.steerIntoTurn))
      expect(onSteer).toHaveBeenLastCalledWith("steer again", undefined)
      expect(onSteer).toHaveBeenCalledTimes(2)
      expect(onEnqueue).toHaveBeenCalledTimes(1)
      expect(onCancel).not.toHaveBeenCalled()
      expect(onSend).not.toHaveBeenCalled()
    }
  )

  it.each(["codex", "pi", "claude_code", "deepseek", "zcode"] as const)(
    "does not steer %s or enqueue when Enter confirms an IME candidate",
    async (agentType) => {
      const onSteer = vi.fn()
      const onEnqueue = vi.fn()
      const editor = await mountPrompting({
        agentType,
        onSteer,
        onEnqueue,
      })
      typeDraft(editor, "输入")
      fireEvent.compositionStart(editor.view.dom)
      enter(editor, { isComposing: true })
      fireEvent.compositionEnd(editor.view.dom)
      expect(onSteer).not.toHaveBeenCalled()
      expect(onEnqueue).not.toHaveBeenCalled()
      expect(editor.getText()).toContain("输入")
    }
  )

  it("Codex keeps Shift+Enter as a line break and locks rapid Enter until delivery", async () => {
    let resolve!: () => void
    const onSteer = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done
        })
    )
    const onEnqueue = vi.fn()
    const editor = await mountPrompting({
      agentType: "codex",
      onSteer,
      onEnqueue,
    })
    typeDraft(editor, "first line")
    enter(editor, { shiftKey: true })
    expect(onSteer).not.toHaveBeenCalled()
    typeDraft(editor, "second line")
    enter(editor)
    enter(editor)
    expect(onSteer).toHaveBeenCalledTimes(1)
    expect(onSteer).toHaveBeenCalledWith("first line\nsecond line", undefined)
    expect(screen.getByLabelText(MI.queueMessage)).toBeDisabled()
    typeDraft(editor, " new draft")
    await act(async () => resolve())
    expect(serializeDocToText(editor.state.doc)).toContain("new draft")
    expect(onEnqueue).not.toHaveBeenCalled()
  })

  it("keeps send locked if the Codex turn ends before steering is acknowledged", async () => {
    let acknowledge!: () => void
    const delivery = new Promise<void>((resolve) => {
      acknowledge = resolve
    })
    const onSteer = vi.fn(() => delivery)
    const onSend = vi.fn()
    const onEnqueue = vi.fn()
    const props = { agentType: "codex" as const, onSend, onEnqueue }
    const view = renderInput({
      ...props,
      isPrompting: true,
      disabled: true,
      onCancel: vi.fn(),
      steerChannel: "native",
      onSteer,
    })
    await waitFor(() =>
      expect(composerHandle.current?.getEditor()).toBeTruthy()
    )
    const editor = composerHandle.current!.getEditor()!
    typeDraft(editor, "one instruction")
    enter(editor)
    expect(onSteer).toHaveBeenCalledTimes(1)

    view.rerender(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <MessageInput promptCapabilities={CAPS} {...props} />
      </NextIntlClientProvider>
    )
    const send = screen.getByTitle(MI.send)
    expect(send).toBeDisabled()
    enter(editor)
    expect(onSend).not.toHaveBeenCalled()
    expect(onEnqueue).not.toHaveBeenCalled()
    typeDraft(editor, " edited")
    await act(async () => acknowledge())
    expect(send).toBeEnabled()
    expect(serializeDocToText(editor.state.doc)).toBe("one instruction edited")
    expect(onSteer).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])(
    "Codex Enter preserves attachments on rejection (turn ended: %s)",
    async (turnEnded) => {
      const { isNoActiveTurnRejection } = await import("@/lib/turn-busy")
      vi.mocked(isNoActiveTurnRejection).mockReturnValue(turnEnded)
      const image = {
        type: "image" as const,
        data: "aGk=",
        mime_type: "image/png",
      }
      const clearAttachments = vi.fn()
      attachmentsOverride.current = {
        imagePromptBlocks: () => [image],
        clearAttachments,
      }
      const onSteer = vi.fn().mockRejectedValue(new Error("rejected"))
      const onEnqueue = vi.fn()
      const editor = await mountPrompting({
        agentType: "codex",
        onSteer,
        onEnqueue,
      })
      typeDraft(editor, "follow the sketch")
      await act(async () => enter(editor))
      const blocks = [{ type: "text", text: "follow the sketch" }, image]
      expect(onSteer).toHaveBeenCalledWith("follow the sketch", blocks)
      expect(onSteer).toHaveBeenCalledTimes(1)
      if (turnEnded) {
        expect(onEnqueue).toHaveBeenCalledWith(
          expect.objectContaining({ blocks }),
          null
        )
        expect(onEnqueue).toHaveBeenCalledTimes(1)
        expect(editor.isEmpty).toBe(true)
      } else {
        expect(onEnqueue).not.toHaveBeenCalled()
        expect(clearAttachments).not.toHaveBeenCalled()
        expect(serializeDocToText(editor.state.doc)).toBe("follow the sketch")
      }
    }
  )

  it("queues a complete ZCode draft rather than steering just the caption", async () => {
    const image = {
      type: "image" as const,
      data: "aGk=",
      mime_type: "image/png",
    }
    attachmentsOverride.current = { imagePromptBlocks: () => [image] }
    const onSteer = vi.fn()
    const onEnqueue = vi.fn()
    const editor = await mountPrompting({
      agentType: "zcode",
      onSteer,
      onEnqueue,
    })
    typeDraft(editor, "caption")
    await act(async () => enter(editor))
    expect(onSteer).not.toHaveBeenCalled()
    expect(onEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        blocks: [{ type: "text", text: "caption" }, image],
      }),
      null
    )
  })

  it("blocks Codex Enter during an upload", async () => {
    attachmentsOverride.current = { hasUploadingImage: true }
    const onSteer = vi.fn()
    const onEnqueue = vi.fn()
    const editor = await mountPrompting({
      agentType: "codex",
      onSteer,
      onEnqueue,
    })
    typeDraft(editor, "still uploading")
    enter(editor)
    expect(onSteer).not.toHaveBeenCalled()
    expect(onEnqueue).not.toHaveBeenCalled()
    expect(serializeDocToText(editor.state.doc)).toBe("still uploading")
  })

  it("saves edits to a queue item instead of steering the current Codex turn", async () => {
    const onSteer = vi.fn()
    const onSaveQueueEdit = vi.fn()
    const editor = await mountPrompting({
      agentType: "codex",
      onSteer,
      onSaveQueueEdit,
      isEditingQueueItem: true,
      editingItemId: "queued",
      editingDraftText: "later",
    })
    await waitFor(() => expect(editor.getText()).toBe("later"))
    typeDraft(editor, " please")
    enter(editor)
    expect(onSaveQueueEdit).toHaveBeenCalledOnce()
    expect(onSteer).not.toHaveBeenCalled()
  })

  it.each([
    ["codex", "pull"],
    ["claude_code", "pull"],
    ["grok", "native"],
    ["pi", "pull"],
    ["deepseek", "pull"],
    ["antigravity", "native"],
    ["zcode", "pull"],
  ] as const)(
    "Enter still queues for %s on %s",
    async (agentType, steerChannel) => {
      const onSteer = vi.fn()
      const onEnqueue = vi.fn()
      const editor = await mountPrompting({
        agentType,
        steerChannel,
        onSteer,
        onEnqueue,
      })
      typeDraft(editor, "later")
      enter(editor)
      expect(onEnqueue).toHaveBeenCalledOnce()
      expect(onSteer).not.toHaveBeenCalled()
    }
  )

  it("keeps Enter queued when Codex live feedback is off", async () => {
    const onEnqueue = vi.fn()
    const editor = await mountPrompting({ agentType: "codex", onEnqueue })
    typeDraft(editor, "afterwards")
    enter(editor)
    expect(onEnqueue).toHaveBeenCalledOnce()
    expect(screen.queryByTitle(MI.steerIntoTurn)).toBeNull()
  })

  it.each([
    ["native", false],
    ["pull", false],
    ["native", true],
    ["pull", true],
  ] as const)(
    "preserves edits during a %s steer (turn ended: %s)",
    async (steerChannel, turnEnded) => {
      const user = userEvent.setup()
      const { isNoActiveTurnRejection } = await import("@/lib/turn-busy")
      vi.mocked(isNoActiveTurnRejection).mockReturnValue(turnEnded)
      let finish: () => void = () => {}
      const onSteer = vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            finish = () =>
              turnEnded ? reject(new Error("no active turn")) : resolve()
          })
      )
      const onEnqueue = vi.fn()
      const editor = await mountPrompting({
        onSteer,
        onEnqueue,
        steerChannel,
      })
      typeDraft(editor, "original instruction")
      const label =
        steerChannel === "native" ? MI.steerIntoTurn : MI.steerAsNote
      await user.click(screen.getByLabelText(label))
      await user.click(await screen.findByRole("menuitem", { name: label }))
      typeDraft(editor, " additional instruction")
      await act(async () => finish())
      expect(serializeDocToText(editor.state.doc)).toContain(
        "additional instruction"
      )
      if (turnEnded) {
        expect(onEnqueue).toHaveBeenCalledWith(
          expect.objectContaining({ displayText: "original instruction" }),
          null
        )
      }
    }
  )
})

describe("MaxCode attachments edited during steering", () => {
  afterEach(() => {
    cleanup()
    attachmentsOverride.current = null
    composerHandle.current = null
    vi.clearAllMocks()
  })
  it.each([false, true])(
    "keeps a newly added image when delivery settles (turn ended: %s)",
    async (turnEnded) => {
      const user = userEvent.setup()
      const { isNoActiveTurnRejection } = await import("@/lib/turn-busy")
      vi.mocked(isNoActiveTurnRejection).mockReturnValue(turnEnded)
      let finish: () => void = () => {}
      const onSteer = vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            finish = () =>
              turnEnded ? reject(new Error("no active turn")) : resolve()
          })
      )
      const onEnqueue = vi.fn()
      const clearAttachments = vi.fn()
      attachmentsOverride.current = { clearAttachments }
      const props = {
        isPrompting: true,
        disabled: true,
        onCancel: vi.fn(),
        onSteer,
        onEnqueue,
        steerChannel: "native" as const,
      }
      const view = renderInput(props)
      await waitFor(() =>
        expect(composerHandle.current?.getEditor()).toBeTruthy()
      )
      const editor = composerHandle.current!.getEditor()!
      act(() => {
        editor.commands.insertContent("original instruction")
      })
      const label = enMessages.Folder.chat.messageInput.steerIntoTurn
      await user.click(screen.getByLabelText(label))
      await user.click(await screen.findByRole("menuitem", { name: label }))
      const image = {
        type: "image" as const,
        data: "aGk=",
        mime_type: "image/png",
      }
      attachmentsOverride.current = {
        clearAttachments,
        imagePromptBlocks: () => [image],
      }
      view.rerender(
        <NextIntlClientProvider locale="en" messages={enMessages}>
          <MessageInput onSend={vi.fn()} promptCapabilities={CAPS} {...props} />
        </NextIntlClientProvider>
      )
      await act(async () => finish())
      expect(clearAttachments).not.toHaveBeenCalled()
      expect(serializeDocToText(editor.state.doc)).toBe("original instruction")
      expect(onSteer).toHaveBeenCalledTimes(1)
      expect(onSteer.mock.calls[0]).toEqual(["original instruction", undefined])
      if (turnEnded)
        expect(onEnqueue).toHaveBeenCalledWith(
          expect.objectContaining({
            blocks: [{ type: "text", text: "original instruction" }],
          }),
          null
        )
    }
  )
})

describe("submitted todo draft cleanup", () => {
  const oldKey = "draft:todo-submitted-test"
  const rowKey = "conv:todo-submitted-test"
  const newKey = "draft:other-folder-test"
  afterEach(() => {
    cleanup()
    for (const key of [oldKey, rowKey, newKey]) clearMessageInputDraftV2(key)
  })
  const doc = (text: string) => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  })

  it("does not resurrect a retired draft through a timer after the row key changes", async () => {
    saveMessageInputDraftV2(oldKey, doc("Todo content"))
    const tree = (key: string) => (
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <MessageInput
          onSend={vi.fn()}
          promptCapabilities={CAPS}
          draftStorageKey={key}
        />
      </NextIntlClientProvider>
    )
    const view = render(tree(oldKey))
    await waitFor(() =>
      expect(composerHandle.current?.getText()).toBe("Todo content")
    )
    act(() => composerHandle.current!.setText("Pending editor change"))
    // The server row was created: this key is no longer a draft.
    clearMessageInputDraftV2(oldKey)
    view.rerender(tree(rowKey))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350))
    })
    expect(loadMessageInputDraftV2(oldKey)).toBeNull()
    expect(JSON.stringify(loadMessageInputDraftV2(rowKey))).toContain(
      "Pending editor change"
    )
  })

  it("starts another folder's new composer empty after sending imported todo content", async () => {
    const send = vi.fn()
    saveMessageInputDraftV2(oldKey, doc("Imported task to send once"))
    const view = renderInput({ onSend: send, draftStorageKey: oldKey })
    await waitFor(() =>
      expect(composerHandle.current?.getText()).toBe(
        "Imported task to send once"
      )
    )
    await userEvent.click(
      view.container.querySelector<HTMLButtonElement>(
        `button[title="${enMessages.Folder.chat.messageInput.send}"]`
      )!
    )
    expect(send).toHaveBeenCalledTimes(1)
    expect(loadMessageInputDraftV2(oldKey)).toBeNull()
    view.unmount()
    renderInput({ draftStorageKey: newKey })
    await waitFor(() =>
      expect(composerHandle.current?.getEditor()).toBeTruthy()
    )
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })
    expect(composerHandle.current?.getText()).toBe("")
    expect(loadMessageInputDraftV2(newKey)).toBeNull()
  })
})
