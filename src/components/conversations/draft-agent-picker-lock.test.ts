/**
 * On the welcome screen the user can change agents while connecting.
 * Binding the first prompt locks the draft. The model panel uses an explicit handoff.
 *
 * `ConversationTabView` is too heavy to render here (see
 * tab-first-show-auto-connect.test.tsx), so this pins the wiring in its source.
 * The canvas card's picker is covered by a render test of its own
 * (canvas-conversation-surface.test.tsx).
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

describe("ConversationTabView agent picker", () => {
  const panel = readFileSync(
    resolve(
      process.cwd(),
      "src/components/conversations/conversation-detail-panel.tsx"
    ),
    "utf8"
  )
  const pickers = panel.match(/<AgentSelector\b[\s\S]*?\/>/g) ?? []

  it("locks the welcome picker while binding the first prompt and once saved", () => {
    expect(pickers).toHaveLength(2)
    expect(pickers[0]).toContain("disabled={switchBlocked}")
    expect(pickers[0]).toContain("handoff.choose(next)")
    expect(pickers[1]?.match(/\bdisabled=\{([^}]*)\}/)?.[1]).toBe(
      "dbConversationId != null || creatingConversation"
    )
  })

  it("ignores a pick once the tab is bound, whatever the picker shows", () => {
    expect(panel).toMatch(
      /const handleAgentSelect = useCallback\(\s+\(nextAgentType: AgentType\) => \{\s+if \(nextAgentType === selectedAgentRef\.current\) return\s+if \(dbConvIdRef\.current\) return/
    )
  })

  it("keeps stale clicks and automatic fallbacks off a first send in flight", () => {
    for (const handler of ["handleAgentSelect", "handleAgentFallback"]) {
      const start = panel.indexOf(`const ${handler} = useCallback(`)
      expect(panel.slice(start, start + 350)).toContain(
        "if (createConversationPendingRef.current) return"
      )
    }
  })
})
