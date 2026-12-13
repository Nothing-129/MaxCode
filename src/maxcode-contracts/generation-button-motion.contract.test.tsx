import { cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import { GenerationActionIcon } from "@/components/chat/composer/generation-action-icon"
import { source } from "./contract-source"

afterEach(cleanup)

describe("generation button motion", () => {
  it("retains both decorative glyphs across repeated running/send changes", () => {
    const view = render(<GenerationActionIcon running={false} />)
    const icon = view.container.firstElementChild
    const stop = icon?.querySelector('[data-generation-glyph="stop"]')
    const send = icon?.querySelector('[data-generation-glyph="send"]')
    expect(stop).not.toBeNull()
    expect(send).not.toBeNull()
    expect(icon).toHaveAttribute("aria-hidden", "true")
    for (const running of [true, false, true, false]) {
      view.rerender(<GenerationActionIcon running={running} />)
      expect(view.container.firstElementChild).toBe(icon)
      expect(icon).toHaveAttribute("data-running", String(running))
      expect(icon?.querySelector('[data-generation-glyph="stop"]')).toBe(stop)
      expect(icon?.querySelector('[data-generation-glyph="send"]')).toBe(send)
    }
  })

  it("animates both real stop buttons and send without delaying their actions", () => {
    const input = source("src/components/chat/message-input.tsx")
    const stops = [
      ...input.matchAll(/<Button\s+onClick=\{onCancel\}[\s\S]*?<\/Button>/g),
    ]
    expect(stops).toHaveLength(2)
    for (const [stop] of stops) {
      expect(stop).toContain('data-generation-running="true"')
      expect(stop).toContain("maxcode-generation-button")
      expect(stop).toContain("<GenerationActionIcon running />")
      expect(stop).toContain('aria-label={t("cancel")}')
    }
    const send = input.slice(input.indexOf("// MaxCode 发送钮"))
    expect(send).toContain('data-generation-running="false"')
    expect(send).toContain(
      "<GenerationActionIcon running={false} ready={!sendDisabled} />"
    )
    expect(send).toContain("onClick={handleSend}")
  })

  it("rotates only a non-interactive inner arc while the stop button stays fixed", () => {
    const css = source("src/app/interaction-motion.css")
    expect(css).not.toContain("maxcode-generation-halo")
    const stop = '.maxcode-generation-button[data-generation-running="true"]'
    const arc = css.split(stop + "::after {")[1].split("}")[0]
    expect(arc).toContain("inset: 1.5px")
    expect(arc).toContain("pointer-events: none")
    expect(arc).toContain("mask: radial-gradient")
    expect(arc).toContain("animation: maxcode-stop-sweep 2s linear infinite")
    expect(arc).not.toContain("box-shadow")
    expect(css).toContain("transform: rotate(1turn)")
    expect(css).toContain(stop + "::after {\n  animation-play-state: paused")
    expect(css).not.toMatch(/\.maxcode-generation-button:(hover|active)/)
  })

  it("preserves send feedback and glyph transitions", () => {
    const css = source("src/app/interaction-motion.css")
    expect(css).toContain("transition: opacity 160ms ease-out")
    expect(css).toContain("scale: 1.04")
    expect(css).toContain("scale: 0.94")
    expect(css).not.toContain("prefers-reduced-motion")
  })
})
