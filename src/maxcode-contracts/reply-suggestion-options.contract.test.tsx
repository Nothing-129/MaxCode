import { createRef, useState } from "react"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { NextIntlClientProvider } from "next-intl"
import messages from "@/i18n/messages/en.json"
import { HistoricalMessageGroup } from "@/components/message/message-list-view"
import {
  ReplySuggestionOptions,
  ReplySuggestionSlotContext,
} from "@/components/chat/composer/reply-suggestion-options"
import {
  RichComposer,
  type RichComposerHandle,
} from "@/components/chat/composer/rich-composer"
import { clientSuggestion } from "@/lib/prediction-model"
import { source } from "./contract-source"

vi.mock("@/components/message/use-new-chat-from-message", () => ({
  useNewChatFromMessage: () => vi.fn(),
}))
vi.mock("@/components/message/use-todo-from-message", () => ({
  useTodoFromMessage: () => vi.fn(),
}))

it("drops final periods before deduplicating suggested replies", () => {
  expect(
    clientSuggestion(["截图。 ", "截图", "再试。看结果。", "好吗？"])
  ).toEqual(["截图", "再试。看结果", "好吗？"])
  expect(clientSuggestion("Check v1.2.")).toBe("Check v1.2")
  expect(clientSuggestion("Wait...")).toBe("Wait...")
  expect(clientSuggestion(["。", "."])).toBeNull()
})

const replies = ["Show the failure", "Fix the test", "Rerun the suite"]
afterEach(cleanup)

function mount(options: string[]) {
  const onSubmit = vi.fn()
  const editorRef = createRef<RichComposerHandle>()
  function Conversation() {
    const [slot, setSlot] = useState<HTMLDivElement | null>(null)
    return (
      <ReplySuggestionSlotContext.Provider value={{ slot, setSlot }}>
        <section aria-label="Transcript">
          <HistoricalMessageGroup
            group={{
              id: "reply",
              role: "assistant",
              parts: [{ type: "text", text: "One test failed." }],
              resources: [],
              images: [],
            }}
            showReplySuggestions
          />
        </section>
        <form onSubmit={onSubmit}>
          <RichComposer ref={editorRef} ariaLabel="Message" />
          <ReplySuggestionOptions
            editorRef={editorRef}
            options={options}
            onSend={vi.fn()}
          />
        </form>
      </ReplySuggestionSlotContext.Provider>
    )
  }
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <Conversation />
    </NextIntlClientProvider>
  )
  return { onSubmit, getEditor: () => editorRef.current }
}

it.each([0, 1, 2, 3, 4])(
  "shows up to three ranked options below the reply (%s returned)",
  (count) => {
    const options = [...replies, "Ignore the fourth"].slice(0, count)
    mount(options)
    const transcript = within(
      screen.getByRole("region", { name: "Transcript" })
    )
    expect(
      (transcript.queryByRole("list")
        ? within(transcript.getByRole("list")).getAllByTitle(
            "Insert into composer"
          )
        : []
      ).map((button) => button.textContent)
    ).toEqual(options.slice(0, 3))
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveTextContent(
      ""
    )
  }
)

it.each([0, 1, 3])(
  "pins the reply actions only for a populated suggestion slot (%s options)",
  (count) => {
    mount(replies.slice(0, count))
    const actions = screen
      .getByRole("button", { name: "Copy" })
      .closest(".maxcode-turn-actions")
    const selector =
      ".maxcode-turn-actions:has(+ .maxcode-reply-suggestions:not(:empty))"
    expect(source("src/app/globals.css")).toContain(
      `${selector} {\n  opacity: 1;`
    )
    expect(actions?.matches(selector)).toBe(count > 0)
  }
)

it("places suggestions directly after the reply actions, inside the reply row", () => {
  mount(replies)
  const suggestions = screen.getByRole("list")
  const actions = screen
    .getByRole("button", { name: "Copy" })
    .closest(".maxcode-turn-actions")
  expect(actions?.nextElementSibling).toBe(suggestions.parentElement)
  expect(suggestions).toHaveClass("pt-2")
})

it("isolates suggestion repaints without animating the button after pointer exit", () => {
  mount(replies)
  const list = screen.getByRole("list")
  expect(list).toHaveClass(
    "transform-gpu",
    "[-webkit-tap-highlight-color:initial]"
  )
  for (const button of within(list).getAllByRole("button")) {
    expect(button.parentElement).toHaveClass("hover:bg-interaction-hover")
    expect(button.className).not.toMatch(/hover:|active:|\btransition\b/)
    expect(button).toHaveClass("focus-visible:outline-2")
  }
})

it("keeps the borderless pills compact with a larger touch target", () => {
  mount(replies)
  const button = screen.getByRole("button", { name: replies[0] })
  expect(button.parentElement).toHaveClass(
    "text-[0.8125rem]",
    "min-h-7",
    "pointer-coarse:min-h-12",
    "bg-black/4",
    "rounded-[0.875rem]",
    "pointer-coarse:rounded-3xl"
  )
  expect(button).not.toHaveClass("border")
  const send = screen.getByRole("button", { name: `Send now: ${replies[0]}` })
  expect(send).toHaveAttribute("type", "button")
  expect(send.querySelector("svg")).toHaveClass(
    "lucide-corner-down-left",
    "size-4"
  )
  expect(send).toHaveClass(
    "pointer-coarse:opacity-100",
    "w-7",
    "pointer-coarse:w-9",
    "pointer-coarse:after:w-12",
    "after:-inset-y-0.5",
    "after:start-0",
    "after:w-9"
  )
  expect(screen.getByRole("list")).toHaveClass(
    "gap-1.25",
    "pointer-coarse:gap-1.5"
  )
})

it("replaces edited text with the selected option without submitting", () => {
  const { onSubmit, getEditor } = mount(replies)
  const button = screen.getByRole("button", { name: replies[1] })
  expect(button).toHaveAttribute("type", "button")
  fireEvent.click(button)
  expect(getEditor()?.getText()).toBe(replies[1])
  expect(onSubmit).not.toHaveBeenCalled()
  act(() => getEditor()?.setText("My edited draft"))
  fireEvent.click(screen.getByRole("button", { name: replies[0] }))
  expect(getEditor()?.getText()).toBe(replies[0])
  expect(onSubmit).not.toHaveBeenCalled()
})

it("normalizes server options without padding them and still accepts a legacy string", () => {
  expect(clientSuggestion([" ", " Try again ", "Try again"])).toEqual([
    "Try again",
  ])
  expect(clientSuggestion([])).toBeNull()
  expect(clientSuggestion(" Try again ")).toBe("Try again")
})
