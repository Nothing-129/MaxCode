import { expect, it } from "vitest"
import { createThreadProjector } from "@/components/message/message-list-view"
import {
  buildHistoryMessageRailEntries,
  railPreview,
  withLiveAnswer,
} from "@/components/message/conversation-message-rail"
import type { ConversationTimelineTurn } from "@/stores/conversation-runtime-store"

const labels = { attachedResources: "files", toolCallFailed: "failed" }
function row(
  id: string,
  text: string,
  role: "user" | "assistant" = "user",
  streaming = false
): ConversationTimelineTurn {
  return {
    key: id,
    phase: streaming ? "streaming" : "persisted",
    turn: {
      id,
      role,
      blocks: [{ type: "text", text }],
      timestamp: "2026-01-01T00:00:00Z",
    },
  }
}
const reply = (text: string) => row("live", text, "assistant", true)

it("keeps a previous merged row intact when a later turn changes its position", () => {
  const project = createThreadProjector()
  const history = [
    row("q1", "first"),
    row("a1", "one", "assistant"),
    row("a2", "two", "assistant"),
  ]
  const before = project(history, labels, "pending", false).threadItems[1]
  expect(before).toMatchObject({
    isLastAssistantRun: true,
    previousUserIndex: 0,
  })
  const later = project(
    [row("earlier", "earlier"), ...history, row("q2", "next"), reply("latest")],
    labels,
    "pending",
    false
  ).threadItems[2]
  expect(later).toMatchObject({
    isLastAssistantRun: false,
    previousUserIndex: 1,
  })
  expect(before).toMatchObject({
    isLastAssistantRun: true,
    previousUserIndex: 0,
  })
})

it("reuses the plan input and navigation prefix but renders a fresh assistant for each batch", () => {
  const project = createThreadProjector()
  const history = [
    row("q1", "first"),
    row("a1", "old", "assistant"),
    row("q2", "next"),
  ]
  const first = project([...history, reply("one")], labels, "pending", true)
  for (const text of ["two", "三".repeat(900), "", "new output"]) {
    const next = [...history, reply(text)]
    const result = project(next, labels, "changed-key", false)
    const full = createThreadProjector()(next, labels, "changed-key", false)
    expect(result.threadItems).toEqual(full.threadItems)
    expect(result.nonStreamingAdapted).toBe(first.nonStreamingAdapted)
    expect(result.navigationItems).toBe(first.navigationItems)
    expect(result.threadItems[0]).toBe(first.threadItems[0])
    const tail = result.threadItems[result.threadItems.length - 1]
    expect(tail).not.toBe(first.threadItems[first.threadItems.length - 1])
    if (tail.kind !== "turn") throw new Error("missing live answer")
    for (const outline of [
      null,
      [history[2].turn, row("earlier", "before").turn],
    ]) {
      const base = buildHistoryMessageRailEntries(
        result.navigationItems,
        outline,
        2
      )
      const answer = railPreview(tail.group.parts)
      const current = result.navigationItems.length - 1
      const updated = base.map((entry) =>
        withLiveAnswer(entry, current, answer)
      )
      expect(updated).toEqual(
        buildHistoryMessageRailEntries(result.threadItems, outline, 2)
      )
      base.forEach((entry, index) => {
        if (entry.threadIndex !== current || !answer)
          expect(updated[index]).toBe(entry)
      })
    }
  }
})

it("invalidates on same-length edits, prepends, steering, live tools, completion and localization", () => {
  const prompt = row("user", "prompt")
  const project = createThreadProjector()
  const tool = reply("tool")
  tool.turn.blocks = [
    {
      type: "tool_use",
      tool_use_id: "call",
      tool_name: "Read",
      input_preview: "{}",
    },
  ]
  tool.inProgressToolCallIds = new Set(["call"])
  const compact = reply("compact")
  compact.turn.blocks = [
    {
      type: "tool_use",
      tool_use_id: "boundary",
      tool_name: "Compact",
      input_preview: "{}",
      meta: { contextCompaction: true },
    },
  ]
  const updated = row("user", "edited")
  const prefix = [row("earlier", "older"), updated]
  for (const timeline of [
    [prompt, reply("first")],
    [prompt, tool],
    [prompt, compact],
    [prompt, reply("after")],
    [updated, reply("new")],
    [...prefix, reply("new")],
    [
      ...prefix,
      reply("steered"),
      row("steer", "more", "user", true),
      row("continued", "next", "assistant", true),
    ],
    [...prefix, row("live", "done", "assistant")],
    [prompt, reply("again")],
    [],
  ]) {
    const next = project(timeline, labels, "key", true)
    expect(next).toEqual(createThreadProjector()(timeline, labels, "key", true))
  }
  const timeline = [prompt, reply("again")]
  const before = project(timeline, labels, "key", true)
  expect(
    project(timeline, { ...labels, attachedResources: "附件" }, "key", true)
      .nonStreamingAdapted
  ).not.toBe(before.nonStreamingAdapted)
})

it("never reuses an assistant run straddling the history/stream boundary", () => {
  const project = createThreadProjector()
  const history = [
    row("user", "question"),
    row("assistant", "part one", "assistant"),
  ]
  for (const text of ["two", "three"]) {
    const timeline = [...history, reply(text)]
    const result = project(timeline, labels, "key", true)
    expect(result.threadItems).toEqual(
      createThreadProjector()(timeline, labels, "key", true).threadItems
    )
    expect(result.navigationItems).toBe(result.threadItems)
  }
})
