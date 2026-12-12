import { describe, expect, it } from "vitest"
import { source } from "./contract-source"

describe("MaxCode contract: mobile header conversation tools", () => {
  it("extends both mobile touch targets to the edges without shifting the title", () => {
    const bar = source("src/components/layout/folder-title-bar.tsx")
    expect(bar.match(/className="size-12 shrink-0 rounded-full/g)).toHaveLength(
      2
    )
    expect(bar).not.toMatch(/<header[^>]*\bpx-/)
    expect(bar).toContain("onClick={toggle}")
    expect(bar).toContain(
      '<DesktopChromeIcon name="sidebar" className="size-6" />'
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
    expect(titleBar).toContain('<Ellipsis className="size-5.5" />')
    expect(titleBar).not.toContain("<Menu ")
    expect(titleBar).toContain("[&_[role=menuitem]]:min-h-11")
  })
})
