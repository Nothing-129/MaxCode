import { describe, expect, it } from "vitest"
import { source } from "./contract-source"

describe("MaxCode contract: mobile header conversation tools", () => {
  it("keeps the full left edge tappable while showing circular feedback", () => {
    const bar = source("src/components/layout/folder-title-bar.tsx")
    const sidebar = bar.split("<DrawerTrigger")[1].split("</DrawerTrigger>")[0]
    const [target, feedback] = sidebar.split("<span")
    expect(bar).not.toMatch(/<header[^>]*\bpx-/)
    expect(bar).toMatch(/h-full w-12 shrink-0 overflow-clip">\s*<DrawerTrigger/)
    expect(target).toContain("size-14")
    expect(target).toContain("justify-start")
    expect(target).toContain("rounded-none")
    expect(target).toContain("touch-manipulation")
    expect(target).not.toContain("onClick=")
    expect(feedback).toContain("pointer-events-none")
    expect(feedback).toContain("size-12")
    expect(feedback).toContain("rounded-full")
    expect(feedback).toContain(
      '<DesktopChromeIcon name="sidebar" className="size-5.5" />'
    )
    expect(bar.split("<DropdownMenuTrigger")[1]).toContain(
      "size-12 shrink-0 rounded-full"
    )
  })

  it("uses the active conversation menu without a duplicate new-chat entry", () => {
    const header = source(
      "src/components/conversations/conversation-detail-header.tsx"
    )
    expect(header).toContain(
      "<MobileHeaderActionsSlot active={activeTabId === tabId}>"
    )
    expect(header).toContain("{conversationMenuItems}")
    const titleBar = source("src/components/layout/folder-title-bar.tsx")
    expect(titleBar).toContain("{isConversations && conversationActions}")
    expect(titleBar).toContain(
      "{!(isConversations && conversationActions) && ("
    )
    expect(titleBar).toContain('<Ellipsis className="size-5" />')
    expect(titleBar).not.toContain("<Menu ")
    expect(titleBar).toContain("[&_[role=menuitem]]:min-h-11")
  })
})
