import { cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ScrollArea } from "@/components/ui/scroll-area"
import { OverlayScrollbarsInit } from "@/components/overlay-scrollbars-init"
import { MessageThread } from "@/components/ai-elements/message-thread"

const { area, initOptions, init } = vi.hoisted(() => ({
  area: vi.fn(),
  initOptions: vi.fn(),
  init: vi.fn(),
}))

vi.mock("overlayscrollbars-react", () => ({
  OverlayScrollbarsComponent: (props: { children: React.ReactNode }) => {
    area(props)
    return <div>{props.children}</div>
  },
  useOverlayScrollbars: (options: unknown) => {
    initOptions(options)
    return [init]
  },
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe("MaxCode contract: scroll-triggered overlay scrollbars", () => {
  const scrollbars = { autoHide: "scroll", autoHideDelay: 800 }

  it("hides shared scrollbars after scrolling stops without requiring pointer leave", () => {
    render(<ScrollArea>Conversations</ScrollArea>)
    expect(area).toHaveBeenCalledWith(
      expect.objectContaining({
        defer: true,
        options: expect.objectContaining({
          scrollbars: expect.objectContaining(scrollbars),
          overflow: { x: "hidden", y: "scroll" },
        }),
      })
    )
  })

  it("can initialize a virtual list viewport without waiting for browser idle", () => {
    render(<ScrollArea defer={false}>Conversations</ScrollArea>)
    expect(area).toHaveBeenCalledWith(expect.objectContaining({ defer: false }))
  })

  it("applies the same idle behavior to document scrollbars", () => {
    render(<OverlayScrollbarsInit />)
    expect(initOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          scrollbars: expect.objectContaining(scrollbars),
        }),
      })
    )
    expect(init).toHaveBeenCalledWith(document.body)
  })

  it("skips local transcript and counter updates but observes container changes", () => {
    const { getByTestId } = render(
      <>
        <OverlayScrollbarsInit />
        <MessageThread data-testid="thread">
          <p data-testid="reply">text</p>
        </MessageThread>
        <div data-testid="outside">outside</div>
        <span data-generation-metric="" data-testid="metric">
          123
        </span>
      </>
    )
    const { ignoreMutation } = initOptions.mock.calls[0][0].options.update
    const reply = getByTestId("reply")
    expect(ignoreMutation({ target: reply.firstChild })).toBe(true)
    expect(ignoreMutation({ target: reply })).toBe(true)
    expect(ignoreMutation({ target: getByTestId("thread") })).toBe(false)
    expect(ignoreMutation({ target: getByTestId("outside") })).toBe(false)
    const metric = getByTestId("metric")
    expect(
      ignoreMutation({ target: metric.firstChild, type: "characterData" })
    ).toBe(true)
    expect(ignoreMutation({ target: metric, type: "childList" })).toBe(false)
    expect(
      ignoreMutation({
        target: getByTestId("outside").firstChild,
        type: "characterData",
      })
    ).toBe(false)
  })
})
