import { expect, it, vi } from "vitest"
import { searchConversationMessages } from "@/lib/api"

const call = vi.hoisted(() => vi.fn())
vi.mock("@/lib/transport", () => ({ getTransport: () => ({ call }) }))

it("batches unique sessions, preserves anchors and drops obsolete results", async () => {
  const controller = new AbortController()
  const hit = {
    conversationId: 1,
    turnId: "turn-a",
    turnIndex: 3,
    blockIndex: 2,
    snippet: "搜索",
  }
  call.mockResolvedValueOnce([hit]).mockImplementationOnce(async () => {
    controller.abort()
    return [hit]
  })
  const stream = searchConversationMessages(
    [1, 1, ...Array.from({ length: 20 }, (_, i) => i + 2)],
    " 搜索 ",
    controller.signal
  )
  expect((await stream.next()).value).toEqual([hit])
  expect(call).toHaveBeenCalledWith("search_conversation_messages", {
    conversationIds: [1, 2, 3, 4, 5, 6, 7, 8],
    query: "搜索",
  })
  expect((await stream.next()).done).toBe(true)
  expect(call).toHaveBeenCalledTimes(2)
})
