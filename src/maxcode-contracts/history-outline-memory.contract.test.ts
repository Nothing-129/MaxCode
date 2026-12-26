import { expect, it, vi } from "vitest"
import { createOutlineReader } from "@/hooks/use-conversation-outline"
import { getFolderConversationOutline } from "@/lib/api"
import { extendPrefixFingerprint, FNV_SEED_HEX } from "@/lib/turn-window"
import type { MessageTurn } from "@/lib/types"

const call = vi.hoisted(() => vi.fn())
vi.mock("@/lib/transport", () => ({ getTransport: () => ({ call }) }))

it("opts the rail into text-only responses and discards older servers' tool payloads", async () => {
  const turn: MessageTurn = {
    id: "a1",
    role: "assistant",
    timestamp: "2026-10-15T01:00:00Z",
    blocks: [
      { type: "text", text: "Preview" },
      {
        type: "tool_use",
        tool_name: "Write",
        tool_use_id: "w",
        input_preview: "x".repeat(8192),
      },
    ],
  }
  call.mockResolvedValueOnce({
    turns: [turn],
    prefix_hash: "same",
    turns_total: 20,
  })
  const response = await getFolderConversationOutline(42, 1)
  expect(call).toHaveBeenCalledWith("get_folder_conversation_outline", {
    conversationId: 42,
    beforeIndex: 1,
    textOnly: true,
  })
  const read = createOutlineReader(response)
  expect(read(1, "same")).toEqual([{ ...turn, blocks: [turn.blocks[0]] }])
  expect(turn.blocks).toHaveLength(2)
  expect(read(1, "changed")).toBeNull()
})

it("reuses only checkpoints of the same outline and still rejects rewritten pages", () => {
  const turns: MessageTurn[] = Array.from({ length: 2200 }, (_, i) => ({
    id: String(i),
    role: i % 2 ? "assistant" : "user",
    blocks: [],
    timestamp: new Date(1700000000000 + i * 1000).toISOString(),
  }))
  const hash = (n: number) =>
    extendPrefixFingerprint(FNV_SEED_HEX, turns.slice(0, n))!
  const response = { turns, prefix_hash: hash(turns.length), turns_total: 3000 }
  const read = createOutlineReader(response)
  const at = [2048, 1701, 1024, 511, 512, 257, 1].map((n) => ({
    n,
    expected: hash(n),
  }))
  const parse = vi.spyOn(Date, "parse")
  try {
    expect(read(2200, response.prefix_hash)).toHaveLength(2200)
    expect(parse).not.toHaveBeenCalled()
    for (const { n, expected } of at) {
      expect(read(n, expected)).toHaveLength(n)
      expect(read(n, "wrong")).toBeNull()
    }
    // Full rescans of each prefix would touch more than 12,000 timestamps.
    expect(parse.mock.calls.length).toBeLessThan(4000)
  } finally {
    parse.mockRestore()
  }
  const rewritten = [...turns]
  rewritten[0] = { ...turns[0], timestamp: "2026-01-01T00:00:00Z" }
  expect(
    createOutlineReader({ ...response, turns: rewritten })(1024, hash(1024))
  ).toBeNull()
  rewritten[0] = { ...turns[0], timestamp: "invalid" }
  expect(
    createOutlineReader({ ...response, turns: rewritten })(1024, hash(1024))
  ).toBeNull()
})
