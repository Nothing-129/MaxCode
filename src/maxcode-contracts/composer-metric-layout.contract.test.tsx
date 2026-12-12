import { act, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ComposerGenerationStats,
  GenerationMetricItems,
} from "@/components/chat/composer-generation-stats"
import { source } from "./contract-source"

const stats = vi.hoisted(() => ({ decode_ms: 1000, decode_tokens: 12 }))

vi.mock("@/contexts/tab-context", () => ({ useTabStore: () => 1 }))
vi.mock("@/stores/conversation-runtime-store", () => ({
  selectTimelineTurns: () => [],
  useConversationRuntimeStore: (select: (state: unknown) => unknown) =>
    select({
      byConversationId: new Map([
        [1, { sessionStats: { generation_stats: stats } }],
      ]),
    }),
}))
vi.mock("next-intl", () => ({
  useTranslations: () => (_: string, values: { throughput: string }) =>
    values.throughput + "tok/s",
}))

afterEach(() => {
  vi.unstubAllGlobals()
  stats.decode_tokens = 12
})

describe("MaxCode: composed metric layout", () => {
  it("updates speed without measuring the row again until the label resizes", async () => {
    let resize = () => {}
    const observe = vi.fn()
    const disconnect = vi.fn()
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback
        }
        observe = observe
        disconnect = disconnect
      }
    )
    const row = (context = "12%") => (
      <div>
        <div />
        <div>
          <ComposerGenerationStats tabId="tab" />
          <span data-composer-usage="">
            {context}
            <span data-composer-cost-group="">$1</span>
          </span>
        </div>
      </div>
    )
    const { container, rerender } = render(row())
    const full = container.querySelector<HTMLElement>(
      '[data-generation-stats="measure-full"]'
    )!
    const speed = container.querySelector(
      '[data-generation-stats="measure-throughput"]'
    )
    expect(observe).toHaveBeenCalledWith(full)
    expect(observe).toHaveBeenCalledWith(speed)
    expect(full).toHaveTextContent("12tok/s")
    const read = vi.spyOn(full, "getBoundingClientRect")
    stats.decode_tokens = 13
    rerender(row())
    await act(async () => {})
    expect(full).toHaveTextContent("13tok/s")
    expect(disconnect).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    act(() => resize())
    expect(read).toHaveBeenCalledTimes(1)
    const usage = container.querySelector<HTMLElement>("[data-composer-usage]")!
    const cost = container.querySelector<HTMLElement>(
      "[data-composer-cost-group]"
    )!
    const outer = container.firstElementChild!
    let width = 90
    Object.defineProperty(outer, "clientWidth", { get: () => width })
    vi.spyOn(usage, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 120, 20)
    )
    vi.spyOn(cost, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 50, 20)
    )
    rerender(row("13%"))
    await act(async () => {})
    expect(usage.style.display).toBe("inline-flex")
    expect(cost.style.display).toBe("none")
    width = 50
    act(() => resize())
    expect(usage.style.display).toBe("none")
    width = 200
    act(() => resize())
    expect(cost.style.display).toBe("inline-flex")
    expect(usage.style.display).toBe("inline-flex")
  })

  it.each(["zh-CN", "zh-TW"])(
    "places the Chinese round label before the count in %s",
    (locale) => {
      expect(source(`src/i18n/messages/${locale}.json`)).toContain(
        '"roundCount": "回合{count}"'
      )
    }
  )

  it("separates performance values with vertical bars and uses the same layout for measurement", () => {
    const { container } = render(
      <GenerationMetricItems parts={["回合2", "首字4.2s", "13tok/s"]} />
    )
    expect(container.querySelectorAll("[data-generation-metric]")).toHaveLength(
      3
    )
    expect(container.firstElementChild).toHaveClass("inline-flex")
    expect(container.textContent).toBe("回合2｜首字4.2s｜13tok/s")
    const stats = source("src/components/chat/composer-generation-stats.tsx")
    expect(stats).toContain("<GenerationMetricItems parts={displayedParts} />")
    expect(stats).toContain("<GenerationMetricItems parts={parts} />")
    expect(stats).toContain(
      "<GenerationMetricItems parts={[throughputLabel]} />"
    )
  })

  it("separates usage and cost without a pill and aligns connection controls", () => {
    const usage = source("src/components/chat/composer-context-usage.tsx")
    const trigger = usage.slice(
      usage.indexOf("<PopoverTrigger"),
      usage.indexOf("</PopoverTrigger>")
    )
    expect(trigger).toContain('data-composer-usage=""')
    expect(trigger).toContain("h-6 items-center tabular-nums")
    expect(trigger).not.toContain("bg-foreground")
    expect(trigger).toContain("｜")
    expect(source("src/app/globals.css").replace(/\s+/g, " ")).toContain(
      '[aria-hidden="false"] ~ [data-composer-usage]::before'
    )
    expect(trigger).not.toMatch(/border-s|border-l/)
    const connection = source(
      "src/components/chat/composer-connection-status.tsx"
    )
    expect(connection).toContain(
      "size-6 shrink-0 items-center justify-center rounded-full"
    )
    const input = source("src/components/chat/message-input.tsx")
    const row = input.slice(
      input.indexOf('data-composer-status-row=""'),
      input.indexOf(
        "<ConversationFolderBranchPicker",
        input.indexOf('data-composer-status-row=""')
      )
    )
    expect(row).not.toMatch(/opacity-/)
  })
})
