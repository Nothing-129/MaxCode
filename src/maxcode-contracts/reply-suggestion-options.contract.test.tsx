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
import {
  ReplySuggestionOptions,
  ReplySuggestionSlot,
  ReplySuggestionSlotContext,
} from "@/components/chat/composer/reply-suggestion-options"
import {
  RichComposer,
  type RichComposerHandle,
} from "@/components/chat/composer/rich-composer"
import { clientSuggestion } from "@/lib/prediction-model"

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
          <p>One test failed.</p>
          <ReplySuggestionSlot />
        </section>
        <form onSubmit={onSubmit}>
          <RichComposer ref={editorRef} ariaLabel="Message" />
          <ReplySuggestionOptions editorRef={editorRef} options={options} />
        </form>
      </ReplySuggestionSlotContext.Provider>
    )
  }
  render(<Conversation />)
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
      transcript.queryAllByRole("button").map((button) => button.textContent)
    ).toEqual(options.slice(0, 3))
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveTextContent(
      ""
    )
  }
)

it("fills exactly the selected option as an editable draft and does not submit", () => {
  const { onSubmit, getEditor } = mount(replies)
  const button = screen.getByRole("button", { name: replies[1] })
  expect(button).toHaveAttribute("type", "button")
  fireEvent.click(button)
  expect(getEditor()?.getText()).toBe(replies[1])
  expect(onSubmit).not.toHaveBeenCalled()
  act(() => getEditor()?.setText("My edited draft"))
  fireEvent.click(screen.getByRole("button", { name: replies[0] }))
  expect(getEditor()?.getText()).toBe("My edited draft")
})

it("normalizes server options without padding them and still accepts a legacy string", () => {
  expect(clientSuggestion([" ", " Try again ", "Try again"])).toEqual([
    "Try again",
  ])
  expect(clientSuggestion([])).toBeNull()
  expect(clientSuggestion(" Try again ")).toBe("Try again")
})
