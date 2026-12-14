import { describe, expect, it } from "vitest"
import { COMPOSER_SIZING } from "@/components/chat/composer/composer-sizing"
import { source } from "./contract-source"

describe("suggestions share the editor's scrollable area", () => {
  it("sizes one shared grid row to the wrapped preview and aligns the arrow with its last line", () => {
    const css = source("src/app/globals.css")
    const preview = css.match(
      /\.maxcode-composer \.maxcode-composer-suggestion-preview\s*\{([^}]+)\}/
    )?.[1]

    expect(css).toMatch(/\[data-composer-suggestion\]\s*\{\s*display: grid;/)
    expect(css).toMatch(
      /\[data-composer-suggestion\] > \*\s*\{\s*grid-area: 1 \/ 1;/
    )
    expect(preview).not.toContain("position: absolute")
    expect(preview).toContain("align-items: flex-end")
  })

  it("keeps suggestion adoption outside the 32px action row", () => {
    const input = source("src/components/chat/message-input.tsx")
    expect(input).toContain(
      "maxcode-composer-actions flex min-h-8 shrink-0 items-center"
    )
    expect(
      input.slice(input.indexOf('className="maxcode-composer-actions'))
    ).not.toContain("<AcceptPromptSuggestion")

    // Unlayered motion CSS overrides Tailwind utilities even when the
    // utility is more specific. It must leave action-row geometry alone.
    const motion = source("src/app/interaction-motion.css")
    const rowRules = [...motion.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
      ([, selector]) =>
        selector
          .split(",")
          .some((part) => part.trim() === ".maxcode-composer-actions")
    )
    for (const [, , declarations] of rowRules) {
      expect(declarations).not.toMatch(/(?:min-|max-)?height\s*:/)
    }
  })

  it("keeps compact and tall floors with the original action row", () => {
    for (const { boxRem, editable } of Object.values(COMPOSER_SIZING)) {
      const editableRem = Number(editable.match(/\[([\d.]+)rem\]/)![1])
      // 32px actions + 4px bottom padding + two 1px borders, at 16px/rem.
      expect(editableRem + 2 + 0.25 + 0.125).toBe(boxRem)
      // One 21px line and 28px editor padding fit without growing the box.
      expect(editableRem * 16).toBeGreaterThanOrEqual(21 + 28)
    }
  })
})
