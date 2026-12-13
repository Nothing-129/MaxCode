import { describe, expect, it } from "vitest"
import { source } from "./contract-source"

describe("Codex native steering", () => {
  it("uses the selected agent's own switch and requires the live connection's channel", () => {
    const panel = source(
      "src/components/conversations/conversation-detail-panel.tsx"
    )
    expect(panel).toContain("useFeedbackEnabled(selectedAgent)")
    expect(panel).toContain("enabled: feedbackEnabled && !connIsForOtherAgent")
    expect(panel).toContain(
      "feedback.featureEnabled && feedback.steerAvailable"
    )
    expect(panel).toContain("steerChannel={feedback.channel}")
  })

  it("addresses the live turn without patching an adapter or replaying an ambiguous send", () => {
    const policy = source("src-tauri/src/acp/codex_steering.rs")
    expect(policy).toContain("codex-native-steering.contract.rs")
    expect(policy).not.toContain("patch_source")
    const connection = source("src-tauri/src/acp/connection.rs")
    expect(connection).not.toContain("codex_steering::prepare(")
    const turns = source("src-tauri/src/acp/connection/codex/turns.rs")
    expect(turns).toContain('"turn/steer"')
    expect(turns).toContain('"expectedTurnId"')
    expect(turns).toContain("state.turns_completed != admitted")
    expect(turns).toContain(
      "!self.rpc.broken && crate::acp::codex_steering::not_consumed"
    )
    expect(turns).not.toContain("_session/steering")
  })
})
