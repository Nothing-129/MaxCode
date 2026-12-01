import { describe, expect, it } from "vitest"

import { adaptMessageTurn } from "@/lib/adapters/ai-elements-adapter"
import { denormalizeSnapshot } from "@/lib/snapshot-denormalize"
import type { LiveSessionSnapshot, MessageTurn } from "@/lib/types"
import { buildStreamingTurnsFromLiveMessage } from "@/stores/conversation-runtime-store"

describe("MaxCode: Antigravity failure display", () => {
  it("shows the same failure line on a live reattach and when reopening saved history", () => {
    const startedAt = "2026-12-01T00:00:00Z"
    const message = "Usage Limit Reached\n\nYour limit will reset in 2 hours."
    const snapshot: LiveSessionSnapshot = {
      connection_id: "agy-conn",
      conversation_id: 42,
      folder_id: null,
      status: "prompting",
      external_id: "agy-session",
      live_message: {
        id: "reply",
        role: "assistant",
        started_at: startedAt,
        content: [],
        turn_error: message,
      },
      active_tool_calls: [],
      pending_permission: null,
      modes: null,
      current_mode: null,
      config_options: null,
      prompt_capabilities: null,
      usage: null,
      fork_supported: false,
      available_commands: [],
      selectors_ready: true,
      event_seq: 2,
    }
    const { liveMessage } = denormalizeSnapshot(snapshot)
    if (!liveMessage) throw new Error("Missing live failure")
    const { turns } = buildStreamingTurnsFromLiveMessage(42, liveMessage)

    const saved: MessageTurn = {
      id: "agy-2-error",
      role: "system",
      blocks: [{ type: "turn_error", message }],
      timestamp: startedAt,
    }
    const labels = {
      attachedResources: "Attachments",
      toolCallFailed: "Failed",
    }
    const uiFailure = adaptMessageTurn(saved, labels)
    expect(turns).toHaveLength(1)
    expect(turns[0].role).toBe("system")
    expect(adaptMessageTurn(turns[0], labels).content).toEqual(
      uiFailure.content
    )
    expect(uiFailure.content).toEqual([{ type: "turn-error", message }])
  })
})
