import { strict as assert } from "node:assert"
import { bench, describe } from "vitest"
import { createThreadProjector } from "@/components/message/message-list-view"
import { extractLatestPlanEntriesFromMessages } from "@/lib/agent-plan"
import type { ConversationTimelineTurn } from "@/stores/conversation-runtime-store"

const labels = { attachedResources: "resources", toolCallFailed: "failed" }
const row = (i: number, live = false): ConversationTimelineTurn => ({
  key: String(i),
  phase: live ? "streaming" : "persisted",
  turn: {
    id: String(i),
    role: i % 2 ? "assistant" : "user",
    blocks: [{ type: "text", text: `Message ${i}` }],
    timestamp: "2026-01-01T00:00:00Z",
  },
})

for (const size of [121, 2001, 10001]) {
  describe(`render data: ${size} history turns + one streaming answer`, () => {
    for (const incremental of [false, true]) {
      const project = createThreadProjector()
      const history = Array.from({ length: size }, (_, i) => row(i))
      let batch = 0
      let previous = project(
        [...history, row(size, true)],
        labels,
        "pending",
        true
      )
      extractLatestPlanEntriesFromMessages(previous.nonStreamingAdapted)
      bench(
        incremental ? "unchanged prefix" : "full projection (warm adapter)",
        () => {
          // Equal data. Replacing one wrapper forces the full path but keeps the
          // underlying history, adapter and grouping caches warm in both cases.
          const live = row(size, true)
          live.turn.blocks = [{ type: "text", text: `Output ${++batch}` }]
          const timeline = [...history, live]
          if (!incremental) timeline[0] = { ...history[0] }
          const next = project(timeline, labels, "pending", true)
          const reused =
            next.nonStreamingAdapted === previous.nonStreamingAdapted
          assert.equal(reused, incremental)
          if (!reused)
            extractLatestPlanEntriesFromMessages(next.nonStreamingAdapted)
          previous = next
        },
        { time: 750, warmupTime: 150, iterations: 25 }
      )
    }
  })
}
