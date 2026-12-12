import { act, cleanup, render, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useAdaptiveStreamingText } from "@/hooks/use-adaptive-streaming-text"
import { MessageResponse } from "@/components/ai-elements/message"
import { source } from "./contract-source"

vi.mock("@/lib/code-highlighter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/code-highlighter")>()),
  createCodePlugin: () => ({
    name: "shiki",
    type: "code-highlighter",
    highlight: vi.fn(),
    supportsLanguage: () => false,
  }),
}))
vi.mock("@/contexts/workspace-context", () => ({
  useOptionalWorkspaceActions: () => null,
  useWorkspaceActions: () => ({}),
}))

let now = 100
let nextId = 0
const frames = new Map<number, FrameRequestCallback>()
function advance(ms: number) {
  for (let passed = 0; passed < ms; passed += 16) {
    now += 16
    const pending = [...frames.values()]
    frames.clear()
    act(() => pending.forEach((callback) => callback(now)))
  }
}

beforeEach(() => {
  now = 100
  frames.clear()
  const matchMedia = window.matchMedia
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...matchMedia(query),
    matches: query === "(prefers-reduced-motion: no-preference)",
  }))
  vi.spyOn(performance, "now").mockImplementation(() => now)
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextId, callback)
    return nextId
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("adaptive assistant streaming", () => {
  it("buffers new text and accelerates large bursts without losing content", () => {
    const small = renderHook(
      ({ text }) => useAdaptiveStreamingText(text, true),
      {
        initialProps: { text: "" },
      }
    )
    const large = renderHook(
      ({ text }) => useAdaptiveStreamingText(text, true),
      {
        initialProps: { text: "" },
      }
    )
    small.rerender({ text: "字".repeat(20) })
    large.rerender({ text: "字".repeat(2000) })
    expect(large.result.current).toBe("")
    advance(160)
    expect(small.result.current.length).toBeGreaterThan(0)
    expect(large.result.current.length).toBeGreaterThan(
      small.result.current.length
    )
    expect(large.result.current.length).toBeLessThan(2000)
    advance(1600)
    expect(small.result.current).toBe("字".repeat(20))
    expect(large.result.current).toBe("字".repeat(2000))
  })

  it("keeps making progress when deltas arrive every frame", () => {
    const hook = renderHook(
      ({ text }) => useAdaptiveStreamingText(text, true),
      {
        initialProps: { text: "" },
      }
    )
    for (let i = 1; i <= 30; i++) {
      hook.rerender({ text: "文".repeat(i * 2) })
      advance(16)
    }
    expect(hook.result.current.length).toBeGreaterThan(10)
    advance(1500)
    expect(hook.result.current).toBe("文".repeat(60))
  })

  it("shares the pending frame across bursts and discards cancelled text", () => {
    const hook = renderHook(
      ({ text }) => useAdaptiveStreamingText(text, true),
      { initialProps: { text: "开头" } }
    )
    hook.rerender({ text: "开头一" })
    const [first] = frames.keys()
    expect(first).toBeDefined()
    for (let i = 2; i < 50; i++) {
      hook.rerender({ text: "开头" + "一".repeat(i) })
      expect([...frames.keys()]).toEqual([first])
    }
    hook.rerender({ text: "开头" })
    expect(frames.size).toBe(0)
    advance(64)
    expect(hook.result.current).toBe("开头")
  })

  it("never reveals half an emoji or combining grapheme", () => {
    const units = ["👨‍👩‍👧‍👦", "é", "🇨🇳", "你好"]
    const text = units.join("")
    const boundaries = [
      ...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
        text
      ),
    ].map(({ index, segment }) => text.slice(0, index + segment.length))
    const hook = renderHook(
      ({ text }) => useAdaptiveStreamingText(text, true),
      {
        initialProps: { text: "" },
      }
    )
    hook.rerender({ text })
    for (let i = 0; i < 30; i++) {
      advance(32)
      expect(["", ...boundaries]).toContain(hook.result.current)
    }
    expect(hook.result.current).toBe(text)
  })

  it("shows history, replacements and finished/stopped text immediately", () => {
    const hook = renderHook(
      ({ text, live }) => useAdaptiveStreamingText(text, live),
      { initialProps: { text: "已有正文", live: true } }
    )
    expect(hook.result.current).toBe("已有正文")
    hook.rerender({ text: "已有正文" + "新文字".repeat(100), live: true })
    advance(64)
    hook.rerender({ text: "替换内容", live: true })
    expect(hook.result.current).toBe("替换内容")
    hook.rerender({ text: "替换内容" + "结束".repeat(100), live: false })
    expect(hook.result.current).toBe("替换内容" + "结束".repeat(100))
    expect(frames.size).toBe(0)
  })

  it("flushes background queues and cancels frames on unmount", () => {
    const hook = renderHook(
      ({ text }) => useAdaptiveStreamingText(text, true),
      {
        initialProps: { text: "" },
      }
    )
    hook.rerender({ text: "后台文字".repeat(100) })
    act(() => document.dispatchEvent(new Event("visibilitychange")))
    expect(hook.result.current).toBe("后台文字".repeat(100))
    expect(frames.size).toBe(0)
    hook.rerender({ text: "后台文字".repeat(200) })
    hook.unmount()
    expect(frames.size).toBe(0)
  })

  it("fades characters revealed together without restarting existing fades", () => {
    const { container, rerender } = render(
      <MessageResponse mode="streaming" parseIncompleteMarkdown>
        {"已有文字"}
      </MessageResponse>
    )
    const first = container.querySelector("[data-sd-animate]")
    expect(first).toHaveTextContent("已有文字")
    rerender(
      <MessageResponse mode="streaming" parseIncompleteMarkdown>
        {"已有文字新增文字"}
      </MessageResponse>
    )
    advance(64)
    const spans = [
      ...container.querySelectorAll<HTMLElement>("[data-sd-animate]"),
    ]
    expect(spans[0]).toBe(first)
    expect(first).toHaveTextContent("已有文字")
    expect(spans[1]).toHaveTextContent("新")
    rerender(<MessageResponse>{"已有文字新增文字"}</MessageResponse>)
    expect(container.textContent).toBe("已有文字新增文字")
    expect(container.querySelector("[data-sd-animate]")).toBeNull()
    expect(source("src/app/globals.css")).toContain(
      '@import "streamdown/styles.css"'
    )
    expect(source("src/app/globals.css")).toContain(
      '@import "./streaming-text.css"'
    )
    const css = source("src/app/streaming-text.css")
    expect(css).toContain("animation-duration: 350ms")
    expect(css).toContain("animation-timing-function: ease-out")
    expect(css).toContain("animation-fill-mode: none")
  })

  it("bounds the number of fading runs in a growing paragraph and preserves graphemes", () => {
    const unit = "中文👨‍👩‍👧‍👦é🇨🇳"
    const text = unit.repeat(500)
    const { container, rerender } = render(
      <MessageResponse mode="streaming">{""}</MessageResponse>
    )
    rerender(<MessageResponse mode="streaming">{text}</MessageResponse>)
    const boundaries = new Set(
      [
        ...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
          text
        ),
      ].map(({ index }) => index)
    )
    for (let i = 0; i < 60; i++) {
      advance(32)
      const runs = container.querySelectorAll("[data-sd-animate]")
      expect(runs.length).toBeGreaterThan(0)
      expect(runs.length).toBeLessThanOrEqual(12)
      let end = container.textContent!.length
      expect(container.textContent).toBe(text.slice(0, end))
      for (const run of [...runs].reverse()) {
        end -= run.textContent!.length
        expect(boundaries.has(end)).toBe(true)
      }
    }
    expect(container.textContent).toBe(text)
  })

  it("keeps an extended grapheme in its original run across network chunks", () => {
    const { container, rerender } = render(
      <MessageResponse mode="streaming">{"文e"}</MessageResponse>
    )
    rerender(<MessageResponse mode="streaming">{"文é完成"}</MessageResponse>)
    advance(200)
    expect(container.querySelector("[data-sd-animate]")?.textContent).toBe(
      "文é"
    )
    expect(container.textContent).toBe("文é完成")
  })

  it("does not replay a long settled prefix when the end is corrected", () => {
    const prefix = "保留原来的正文".repeat(100)
    const live = (text: string) => (
      <MessageResponse mode="streaming">{text}</MessageResponse>
    )
    const { container, rerender } = render(live(""))
    rerender(live(prefix + "初稿"))
    advance(1800)
    expect(container.textContent).toBe(prefix + "初稿")
    rerender(live(prefix + "修正后"))
    expect(container.textContent).toBe(prefix + "修正后")
    expect(container.querySelector("[data-sd-animate]")).toBeNull()
    rerender(live(prefix + "修正后继续"))
    advance(200)
    expect(container.textContent).toBe(prefix + "修正后继续")
    expect(container.querySelector("[data-sd-animate]")).toHaveTextContent("继")
  })

  it.each([
    ["Android browser", "Mozilla/5.0 (Linux; Android 15) Chrome Mobile Safari"],
    ["Android app", "Mozilla/5.0 (X11; Linux) MaxCodeAndroid/1.0"],
    ["iPhone browser", "Mozilla/5.0 (iPhone; CPU iPhone OS) Mobile Safari"],
    ["iOS app", "Mozilla/5.0 (Macintosh; Intel Mac OS X) MaxCodeiOS/0.1.0"],
  ])("streams Markdown on %s without wrapping each character", (_, ua) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua)
    const prefix = "**开头**"
    const added = "继续输出".repeat(15)
    const { container, rerender } = render(
      <MessageResponse mode="streaming">{prefix}</MessageResponse>
    )
    rerender(
      <MessageResponse mode="streaming">{prefix + added}</MessageResponse>
    )
    advance(96)
    expect(
      container.querySelector('[data-streamdown="strong"]')
    ).toHaveTextContent("开头")
    expect(container.textContent).toMatch(/^开头继/)
    expect(container.textContent).not.toBe("开头" + added)
    expect(container.querySelector("[data-sd-animate]")).toBeNull()
    advance(2000)
    expect(container.textContent).toBe("开头" + added)
    expect(container.querySelector("[data-sd-animate]")).toBeNull()
  })

  it("preserves inline formatting, checkboxes and list marker fades", () => {
    const { container } = render(
      <MessageResponse mode="streaming">
        {"- [x] 已完成 **检查**\n- 下一项\n\n---\n\n正文"}
      </MessageResponse>
    )
    expect(
      container.querySelectorAll("li[data-sd-animate-marker]")
    ).toHaveLength(2)
    expect(container.querySelector("li input[data-sd-animate]")).toBeChecked()
    expect(
      container.querySelector('[data-streamdown="strong"] [data-sd-animate]')
    ).toHaveTextContent("检查")
    expect(
      container.querySelector(
        '[data-streamdown="horizontal-rule"][data-sd-animate]'
      )
    ).toBeInTheDocument()
  })

  it("continues typing when reduced motion is requested", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query) =>
        ({
          matches: query === "(prefers-reduced-motion: reduce)",
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList
    )
    const { container, rerender } = render(
      <MessageResponse mode="streaming">{"开头"}</MessageResponse>
    )
    rerender(
      <MessageResponse mode="streaming">{"开头新增文字"}</MessageResponse>
    )
    expect(container.textContent).toBe("开头")
    expect(frames.size).toBeGreaterThan(0)
  })
})
