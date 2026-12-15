import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { MarkdownLink } from "@/components/ai-elements/markdown-link"

import { copyTextToClipboard } from "@/lib/utils"
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/lib/utils", async (original) => ({
  ...(await original<typeof import("@/lib/utils")>()),
  copyTextToClipboard: vi.fn(async () => true),
}))

vi.mock("@/components/ai-elements/link-safety", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/ai-elements/link-safety")
  >()),
  useStreamdownLinkSafety: () => ({ enabled: true }),
}))

describe("Markdown link cursor contract", () => {
  it.each([
    "https://example.com/docs",
    "mailto:hello@example.com",
    "tel:+15550100",
  ])("shows a pointer for the clickable link %s", (href) => {
    render(<MarkdownLink href={href}>开发者说明</MarkdownLink>)
    expect(screen.getByRole("button", { name: "开发者说明" })).toHaveClass(
      "cursor-pointer"
    )
  })

  it("does not suggest an incomplete streaming link is clickable", () => {
    render(
      <MarkdownLink href="streamdown:incomplete-link">开发者说明</MarkdownLink>
    )
    expect(screen.getByRole("button")).not.toHaveClass("cursor-pointer")
  })
})

it.each(["开发者说明", "https://example.com/docs?q=a%20b&lang=zh#intro"])(
  "copies the web target behind %s without opening it",
  async (label) => {
    const href = "https://example.com/docs?q=a%20b&lang=zh#intro"
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    try {
      render(<MarkdownLink href={href}>{label}</MarkdownLink>)
      const copy = screen.getByRole("button", { name: "copyLink" })
      expect(copy.textContent).toBe("")
      fireEvent.click(copy)
      expect(copyTextToClipboard).toHaveBeenCalledWith(href)
      expect(await screen.findByRole("button", { name: "copied" })).toBe(copy)
      expect(open).not.toHaveBeenCalled()
    } finally {
      open.mockRestore()
    }
  }
)
