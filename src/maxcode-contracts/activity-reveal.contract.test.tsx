import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ActivityReveal } from "@/components/message/activity-reveal"
import { CompletedTurnContent } from "@/components/message/completed-turn-content"
import enMessages from "@/i18n/messages/en.json"
import type { AdaptedContentPart } from "@/lib/adapters/ai-elements-adapter"

const cancel = vi.fn()
const animate = vi.fn(() => ({ cancel, onfinish: null }))
const original = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "animate"
)
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }))
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    height: 24,
  } as DOMRect)
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value: animate,
  })
})
afterEach(() => {
  cleanup()
  if (original)
    Object.defineProperty(HTMLElement.prototype, "animate", original)
  else Reflect.deleteProperty(HTMLElement.prototype, "animate")
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
it("opens only the height of arriving live activity and does not replay count updates", () => {
  const view = render(<ActivityReveal live>抓取 1 个资源</ActivityReveal>)
  expect(animate).toHaveBeenCalledWith(
    [{ height: "0px" }, { height: "24px" }],
    { duration: 320, easing: "cubic-bezier(0.25, 0.1, 0.25, 1)" }
  )
  view.rerender(<ActivityReveal live>抓取 2 个资源</ActivityReveal>)
  expect(animate).toHaveBeenCalledTimes(1)
  fireEvent.pointerDown(screen.getByText("抓取 2 个资源"))
  expect(cancel).toHaveBeenCalled()
  expect(screen.getByText("抓取 2 个资源").style.overflow).toBe("")
})
it("keeps history static even if the conversation later resumes", () => {
  const view = render(<ActivityReveal live={false}>History</ActivityReveal>)
  view.rerender(<ActivityReveal live>History</ActivityReveal>)
  expect(animate).not.toHaveBeenCalled()
})
it("animates expansion regardless of system motion preferences", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }))
  render(<ActivityReveal live>Activity</ActivityReveal>)
  expect(animate).toHaveBeenCalled()
})

function liveTurn(parts: AdaptedContentPart[]) {
  return (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <CompletedTurnContent completed={false} parts={parts} />
    </NextIntlClientProvider>
  )
}

const read = {
  type: "tool-call",
  toolCallId: "read-1",
  toolName: "Read",
  input: "{}",
  state: "output-available",
  output: "file",
} as const

it("reveals the first live tool after waiting but not a count update", () => {
  const view = render(liveTurn([]))
  view.rerender(liveTurn([read]))
  expect(animate).toHaveBeenCalledTimes(1)
  view.rerender(liveTurn([read, { ...read, toolCallId: "read-2" }]))
  expect(screen.getByText("Read files 2 times")).toBeVisible()
  expect(animate).toHaveBeenCalledTimes(1)
})

it("restores recycled live summaries at full height and reveals only new intervals", () => {
  const view = render(liveTurn([]))
  view.rerender(liveTurn([read]))
  // On a downward scroll virtua drops the buffer above the viewport, then
  // restores it on scroll end. The older turn can still be in flight.
  view.rerender(null)
  animate.mockClear()
  view.rerender(liveTurn([{ ...read }]))
  expect(screen.getByText("Read files 1 time")).toBeVisible()
  expect(animate).not.toHaveBeenCalled()

  view.rerender(
    liveTurn([
      read,
      { type: "text", text: "Checking another file" },
      { ...read, toolCallId: "read-2" },
    ])
  )
  expect(screen.getAllByText("Read files 1 time")).toHaveLength(2)
  expect(animate).toHaveBeenCalledTimes(1)
})
