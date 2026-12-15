import { createRef } from "react"
import type { StickToBottomContext } from "use-stick-to-bottom"
import { act, cleanup, render } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  MessageThread,
  MessageThreadContent,
} from "@/components/ai-elements/message-thread"
import { VirtualizedMessageThread } from "@/components/message/virtualized-message-thread"

const observers = new Map<Element, Set<ResizeObserverCallback>>()

beforeEach(() => {
  observers.clear()
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private elements = new Set<Element>()

      constructor(private callback: ResizeObserverCallback) {}

      observe(element: Element) {
        const callbacks = observers.get(element) ?? new Set()
        callbacks.add(this.callback)
        observers.set(element, callbacks)
        this.elements.add(element)
      }

      unobserve(element: Element) {
        observers.get(element)?.delete(this.callback)
        this.elements.delete(element)
      }

      disconnect() {
        for (const element of this.elements) this.unobserve(element)
      }
    }
  )
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1)
  )
  vi.stubGlobal("cancelAnimationFrame", vi.fn())
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(10000)
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(500)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it("positions the real virtualized thread at the bottom before any animation frame", () => {
  const context = createRef<StickToBottomContext>()
  render(
    <MessageThread entryKey="loaded-task" active ready contextRef={context}>
      <VirtualizedMessageThread
        items={["first", "last"]}
        getItemKey={(item) => item}
        renderItem={(item) => <div>{item}</div>}
      />
    </MessageThread>
  )
  expect(context.current?.scrollRef.current).toBeInstanceOf(HTMLElement)
  expect(context.current?.scrollRef.current?.scrollTop).toBe(9499)
  expect(context.current?.state.isAtBottom).toBe(true)
})

it("positions after history arrives and on reactivation, while ordinary rerenders preserve reading", () => {
  const context = createRef<StickToBottomContext>()
  const view = (active: boolean, ready: boolean) => (
    <MessageThread
      entryKey="loaded-task"
      active={active}
      ready={ready}
      contextRef={context}
    >
      <VirtualizedMessageThread
        items={["first", "last"]}
        getItemKey={(item) => item}
        renderItem={(item) => <div>{item}</div>}
      />
    </MessageThread>
  )
  const { rerender } = render(view(true, false))
  expect(context.current?.scrollRef.current?.scrollTop).toBe(0)
  rerender(view(true, true))
  expect(context.current?.scrollRef.current?.scrollTop).toBe(9499)
  context.current!.scrollRef.current!.scrollTop = 100
  rerender(view(true, true))
  expect(context.current?.scrollRef.current?.scrollTop).toBe(100)
  rerender(view(false, true))
  rerender(view(true, true))
  expect(context.current?.scrollRef.current?.scrollTop).toBe(9499)
})

function resizeElement(element: Element, height: number) {
  act(() => {
    for (const callback of observers.get(element) ?? []) {
      callback(
        [
          {
            target: element,
            contentRect: { height },
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver
      )
    }
  })
}

function resizeContent(context: StickToBottomContext, height = 2000) {
  resizeElement(context.contentRef.current!, height)
}

function flushFrame() {
  const callbacks = vi.mocked(requestAnimationFrame).mock.calls.slice()
  vi.mocked(requestAnimationFrame).mockClear()
  act(() => {
    for (const [callback] of callbacks) callback(performance.now())
  })
}

it("keeps following when the browser clamps the scroll position as a reply ends", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const context = createRef<StickToBottomContext>()
  const viewportHeight = vi
    .spyOn(HTMLElement.prototype, "clientHeight", "get")
    .mockReturnValue(400)
  const view = (streaming: boolean) => (
    <MessageThread
      entryKey="active-reply"
      streaming={streaming}
      contextRef={context}
    >
      <MessageThreadContent>Latest reply</MessageThreadContent>
    </MessageThread>
  )
  const { rerender } = render(view(true))
  const viewport = context.current!.scrollRef.current!
  resizeElement(viewport, 400)
  expect(viewport.scrollTop).toBe(9599)
  act(() => {
    viewport.dispatchEvent(new Event("scroll"))
    vi.advanceTimersByTime(2)
  })

  // The live stats bar disappears at completion. With more room, the browser
  // limits scrollTop to the new maximum and emits a native scroll event.
  viewportHeight.mockReturnValue(500)
  rerender(view(false))
  act(() => {
    viewport.scrollTop = 9500
    viewport.dispatchEvent(new Event("scroll"))
  })
  resizeElement(viewport, 500)
  flushFrame()
  act(() => vi.advanceTimersByTime(2))

  // The final reply can still grow after the layout change.
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(10300)
  resizeContent(context.current!, 10300)
  expect(viewport.scrollTop).toBe(9799)
})

it("reconciles a shrinking virtual history after its anchor adjustment", () => {
  const context = createRef<StickToBottomContext>()
  render(
    <MessageThread entryKey="refreshed-task" contextRef={context}>
      <VirtualizedMessageThread
        items={["first", "last"]}
        getItemKey={(item) => item}
        renderItem={(item) => <div>{item}</div>}
      />
    </MessageThread>
  )
  resizeContent(context.current!, 10000)
  flushFrame()
  // Measured rows are shorter than their estimates. Virtua restores an
  // earlier anchor after the content observer has delivered the new size.
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(2000)
  resizeContent(context.current!)
  context.current!.scrollRef.current!.scrollTop = 900
  flushFrame()
  expect(context.current!.scrollRef.current!.scrollTop).toBe(1499)

  // A user escape between observation and the frame cancels correction.
  resizeContent(context.current!)
  act(() => context.current!.stopScroll())
  context.current!.scrollRef.current!.scrollTop = 400
  flushFrame()
  expect(context.current!.scrollRef.current!.scrollTop).toBe(400)

  resizeContent(context.current!)
  flushFrame()
  expect(context.current!.scrollRef.current!.scrollTop).toBe(400)
})

it("keeps the latest message pinned in the same frame as entry measurements", () => {
  const context = createRef<StickToBottomContext>()
  render(
    <MessageThread entryKey="cold-task" contextRef={context}>
      <VirtualizedMessageThread
        items={["first", "last"]}
        getItemKey={(item) => item}
        renderItem={(item) => <div>{item}</div>}
      />
    </MessageThread>
  )
  const viewport = context.current!.scrollRef.current!
  resizeElement(viewport, 500)
  resizeContent(context.current!, 10000)

  // The visible rows grow once the real message heights replace estimates.
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(10300)
  resizeContent(context.current!, 10300)
  expect(viewport.scrollTop).toBe(9799)

  // The composer settles on a taller layout and reduces the reading area.
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(420)
  resizeElement(viewport, 420)
  expect(viewport.scrollTop).toBe(9879)

  act(() => context.current!.stopScroll())
  viewport.scrollTop = 400
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(380)
  resizeElement(viewport, 380)
  flushFrame()
  expect(viewport.scrollTop).toBe(400)
})

it("keeps a settled transcript near the bottom from snapping during row remeasurement", () => {
  const context = createRef<StickToBottomContext>()
  render(
    <MessageThread entryKey="idle-history" contextRef={context}>
      <VirtualizedMessageThread
        items={["first", "last"]}
        getItemKey={(item) => item}
        renderItem={(item) => <div>{item}</div>}
      />
    </MessageThread>
  )
  const thread = context.current!
  const viewport = thread.scrollRef.current!
  resizeContent(thread, 10000)
  flushFrame()

  // The reader has approached the last reply, inside the library’s near-bottom
  // threshold, but still has another 50px to scroll after measuring the rows.
  viewport.scrollTop = 9429
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(9980)
  resizeContent(thread, 9980)
  expect(viewport.scrollTop).toBe(9429)
  flushFrame()
  expect(viewport.scrollTop).toBe(9429)
  expect(viewport).toHaveClass("overscroll-y-none")
})

it.each(["overlay", "resized window"])(
  "pins a streaming phone conversation in the keyboard resize frame (%s)",
  (mode) => {
    const keyboardViewport = { height: 800 }
    vi.stubGlobal("visualViewport", keyboardViewport)
    vi.stubGlobal("innerHeight", 800)
    const matchMedia = window.matchMedia
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query === "(pointer: coarse)",
    }))
    const context = createRef<StickToBottomContext>()
    render(
      <MessageThread entryKey="phone" streaming contextRef={context}>
        <MessageThreadContent>Latest reply</MessageThreadContent>
      </MessageThread>
    )
    const viewport = context.current!.scrollRef.current!
    const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get")
    const resize = (screenHeight: number, threadHeight: number) => {
      if (mode === "overlay") keyboardViewport.height = screenHeight
      else vi.stubGlobal("innerHeight", screenHeight)
      clientHeight.mockReturnValue(threadHeight)
      resizeElement(viewport, threadHeight)
    }
    resize(800, 500)
    resize(500, 200)
    expect(viewport.scrollTop).toBe(9799)
    resize(800, 500)
    expect(viewport.scrollTop).toBe(9499)
    act(() => context.current!.stopScroll())
    viewport.scrollTop = 400
    resize(500, 200)
    expect(viewport.scrollTop).toBe(400)
  }
)
