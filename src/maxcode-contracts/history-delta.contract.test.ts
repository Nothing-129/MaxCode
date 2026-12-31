import { expect, it, vi } from "vitest"
import { getFolderConversation, getHistoryToolOutput } from "@/lib/api"

const call = vi.hoisted(() => vi.fn())
vi.mock("@/lib/transport", () => ({ getTransport: () => ({ call }) }))

function page() {
  return {
    summary: { id: 9 },
    turns_offset: 20,
    turns_total: 53,
    turns: Array.from({ length: 33 }, (_, id) => ({ id: String(id) })),
    history_blocks: ["old"],
  }
}

it("reuses verified immutable blocks but never trusts a rewritten window", async () => {
  call.mockResolvedValueOnce(page()).mockResolvedValueOnce({
    ...page(),
    turns: [{ id: "new" }],
    reused_turns: 32,
  })
  const base = await getFolderConversation(9, { tailTurns: 33 })
  const detail = await getFolderConversation(9, { fromIndex: 20, reuse: base })
  expect(call).toHaveBeenLastCalledWith("get_folder_conversation", {
    conversationId: 9,
    fromIndex: 20,
    historyBlocks: ["old"],
    deferToolOutputs: true,
  })
  expect(detail.turns[0]).toBe(base.turns[0])
  expect(detail.turns[32].id).toBe("new")
  expect(base.turns[32].id).toBe("32")
  call.mockResolvedValueOnce(page())
  await getFolderConversation(9, {
    fromIndex: 20,
    reuse: { ...detail, turns: [...detail.turns] },
  })
  expect(call).toHaveBeenLastCalledWith("get_folder_conversation", {
    conversationId: 9,
    fromIndex: 20,
    historyBlocks: [],
    deferToolOutputs: true,
  })
})

it("retries a mismatched delta without reuse and accepts a legacy response", async () => {
  const legacy = { ...page(), history_blocks: undefined }
  call
    .mockResolvedValueOnce(page())
    .mockResolvedValueOnce({
      ...page(),
      history_blocks: ["changed"],
      turns: [{ id: "bad" }],
      reused_turns: 32,
    })
    .mockResolvedValueOnce(legacy)
  const reuse = await getFolderConversation(9, { tailTurns: 33 })
  const result = await getFolderConversation(9, { fromIndex: 20, reuse })
  expect(call).toHaveBeenLastCalledWith("get_folder_conversation", {
    conversationId: 9,
    fromIndex: 20,
  })
  expect(result.turns).toEqual(legacy.turns)
})

it("binds deferred shell output to the exact conversation, turn, block and tool", async () => {
  const ref = {
    conversationId: 9,
    turnId: "a",
    blockIndex: 0,
    toolId: "bash-1",
    digest: "stamp",
  }
  const response = {
    ...page(),
    turns: [
      { id: "a", blocks: [{ type: "tool_result", tool_use_id: "bash-1" }] },
    ],
    deferred_outputs: [ref],
  }
  call.mockResolvedValueOnce(response).mockResolvedValueOnce("complete")
  const detail = await getFolderConversation(9, { tailTurns: 33 })
  expect(detail.turns[0].blocks[0]).toMatchObject({ deferredOutput: ref })
  expect(await getHistoryToolOutput(ref)).toBe("complete")
  expect(call).toHaveBeenLastCalledWith("get_history_tool_output", ref)
  call.mockResolvedValueOnce(response)
  await expect(getFolderConversation(10, { tailTurns: 33 })).rejects.toThrow(
    "Mismatched history output"
  )
})
