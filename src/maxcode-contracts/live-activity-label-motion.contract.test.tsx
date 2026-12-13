import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { NextIntlClientProvider } from "next-intl"
import { CompletedTurnContent } from "@/components/message/completed-turn-content"
import { ContentPartsRenderer } from "@/components/message/content-parts-renderer"
import zhMessages from "@/i18n/messages/zh-CN.json"
import type { AdaptedContentPart } from "@/lib/adapters/ai-elements-adapter"
import { source } from "./contract-source"

afterEach(cleanup)

it("animates only the processing heading through the reply lifecycle", () => {
  const turn = (
    parts: AdaptedContentPart[],
    pendingLabel?: string,
    completed = false
  ) => (
    <NextIntlClientProvider locale="zh-CN" messages={zhMessages}>
      <CompletedTurnContent
        completed={completed}
        parts={parts}
        pendingLabel={pendingLabel}
      />
    </NextIntlClientProvider>
  )
  const view = render(turn([], "待确认"))
  expect(screen.getByText("待确认")).not.toHaveClass(
    "maxcode-live-activity-label"
  )
  view.rerender(turn([], "处理中..."))
  expect(screen.getByText("处理中...")).toHaveClass(
    "maxcode-live-activity-label"
  )
  const reply: AdaptedContentPart[] = [{ type: "text", text: "开始检查" }]
  view.rerender(turn(reply, "处理中..."))
  expect(screen.getByText("正在工作中...")).not.toHaveClass(
    "maxcode-live-activity-label"
  )
  view.rerender(turn(reply, undefined, true))
  expect(screen.getByText("工作已结束")).not.toHaveClass(
    "maxcode-live-activity-label"
  )
})

it("uses a steady CSS highlight and stops it for accessibility and hidden views", () => {
  const css = source("src/app/motion.css")
  const rules = css.slice(
    css.indexOf("/* Live transcript labels:"),
    css.indexOf("/* Reserve the complete greeting")
  )
  expect(rules).toContain("maxcode-waiting-shine 1.8s linear infinite")
  expect(rules).not.toMatch(/opacity:|transform:/)
  // Match the original Shimmer: a light sweep on light themes, a dark
  // sweep on dark themes. Foreground-colored sweeps look almost static.
  expect(rules).toContain("var(--background) 50%")
  expect(rules).not.toContain("var(--foreground) 50%")
  expect(rules).not.toContain("prefers-reduced-motion: reduce")
  expect(rules).toContain("animation: none")
  expect(rules).toContain("animation-play-state: paused")
  expect(rules).toContain("color: CanvasText")
})

it("updates command, search and thought counts without a sweep", () => {
  const tools: AdaptedContentPart = {
    type: "tool-group",
    isStreaming: true,
    items: ["bash", "grep"].map((toolName) => ({
      type: "tool-call" as const,
      toolName,
      toolCallId: toolName,
      input: "{}",
      state: "input-available" as const,
    })),
  }
  const work: AdaptedContentPart = {
    type: "reasoning",
    content: "Inspecting",
    isStreaming: false,
  }
  const timeline = (parts: AdaptedContentPart[], streaming = true) => (
    <NextIntlClientProvider locale="zh-CN" messages={zhMessages}>
      <ContentPartsRenderer
        parts={parts}
        role="assistant"
        isStreaming={streaming}
        isResponseComplete={!streaming}
      />
    </NextIntlClientProvider>
  )
  const view = render(timeline([tools, work]))
  const expectStatic = (name: string) => {
    const summary = screen.getByRole("button", { name })
    expect(
      summary.querySelector(".maxcode-live-activity-label, .bg-clip-text")
    ).toBeNull()
  }
  expectStatic("搜索 1 次 · 运行 1 个命令 · 思考 1 次")
  const parts = [tools, work, work]
  view.rerender(timeline(parts))
  expectStatic("搜索 1 次 · 运行 1 个命令 · 思考 2 次")
  view.rerender(timeline([...parts, { type: "text", text: "更新" }, work]))
  expectStatic("搜索 1 次 · 运行 1 个命令 · 思考 2 次")
  expectStatic("思考 1 次")
  view.rerender(timeline(parts, false))
  expectStatic("搜索 1 次 · 运行 1 个命令 · 思考 2 次")

  // Standalone tool groups render their own title outside assistant intervals.
  view.rerender(
    <NextIntlClientProvider locale="zh-CN" messages={zhMessages}>
      <ContentPartsRenderer parts={[tools]} isStreaming />
    </NextIntlClientProvider>
  )
  expectStatic("搜索 1 次 · 运行 1 个命令")
})
