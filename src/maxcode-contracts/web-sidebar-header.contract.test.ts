import { describe, expect, it } from "vitest"
import { source } from "./contract-source"

describe("sidebar header", () => {
  it("sizes the mobile sidebar to 90 percent of the viewport capped at 416px", () => {
    const layout = source("src/app/workspace/layout.tsx")
    expect(layout).toContain("mobile-sidebar-drawer w-[90vw] max-w-[26rem] p-0")
  })

  it("shares the wordmark row with tools without native window clearance", () => {
    const sidebar = source("src/components/layout/sidebar.tsx")
    expect(sidebar).toContain(
      "const compactHeader = isMobile || !platformIsMac || !isNativeDesktop()"
    )
    expect(sidebar).toContain("{!compactHeader && (\n          // Leave native")
    expect(sidebar).toContain("{compactHeader ? (")
    expect(sidebar).not.toContain('isMobile && view === "lab" && "pt-0"')
  })

  it("centers the macOS wordmark on the first rail icon in both sidebars", () => {
    const rail = source("src/components/layout/workspace-navigation-rail.tsx")
    // Rail center: 56 + 40 / 2. Wordmark center: 48 + 6 + 44 / 2.
    expect(rail).toContain('data-drag-region className="h-14 w-full shrink-0"')
    expect(rail).toContain("relative flex size-10 shrink-0 items-center")
    for (const path of [
      "src/components/layout/sidebar.tsx",
      "src/components/automations/automations-page.tsx",
    ]) {
      const sidebar = source(path)
      expect(sidebar).toContain('compactHeader ? "h-14 pl-4" : "h-12')
      const brandRow = sidebar
        .split("<SidebarWordmark />")[0]
        .split("pt-1.5")
        .pop()
      expect(sidebar).toContain("px-1.5 pt-1.5")
      expect(brandRow).toMatch(/className="[^"]*flex h-11 items-center/)
      expect(brandRow).toContain(
        '<span className="flex min-w-0 overflow-hidden">'
      )
    }
  })

  it("aligns the macOS brand and calendar with the Chats toolbar", () => {
    // Slash center 6 + 11 + 7 = 24, label starts at 24 + 7 + 9 = 40.
    // Calendar center 6 + 2 + 14 = 22 from the end, like the layout toggle.
    expect(source("src/components/layout/sidebar.tsx")).toContain(
      "h-11 items-center justify-between gap-2 ps-2.75 pe-0.5"
    )
    expect(source("src/components/layout/sidebar-wordmark.tsx")).toContain(
      'compact ? "gap-1.5" : "gap-2.25"'
    )
  })

  it("keeps a single 12px desktop gap below New chat and Todo board", () => {
    expect(source("src/components/layout/sidebar.tsx")).toContain(
      'isMobile ? "pt-1.5" : "pt-3"'
    )
    expect(
      source("src/components/conversations/sidebar-conversation-list.tsx")
    ).toContain("topGap={isMobile || row !== rows[0]}")
    expect(
      source("src/components/conversations/conversation-lab.tsx")
    ).toContain('mobile ? "pe-1.5 pb-2.5" : "pb-3"')
  })

  it("aligns the conversation filter at the tools end of the compact header", () => {
    const sidebar = source("src/components/layout/sidebar.tsx")
    expect(sidebar).toMatch(
      /className="[^"]*justify-between[^"]*">\s*<SidebarWordmark compact \/>\s*\{headerDateFilter\}/
    )
  })

  it("reserves the rail titlebar area only for native macOS desktop", () => {
    const rail = source("src/components/layout/workspace-navigation-rail.tsx")
    expect(rail).toContain("!mobile && platformIsMac && isNativeDesktop() ? (")
    expect(rail).toContain('className="h-2 w-full shrink-0"')
  })
})
