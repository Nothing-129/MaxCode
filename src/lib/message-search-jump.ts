import { create } from "zustand"
import type { ConversationMessageHit } from "./api"

type Anchor = Pick<
  ConversationMessageHit,
  "conversationId" | "turnId" | "turnIndex"
>

// A newly opened tab may not have mounted its transcript yet. Never store the
// snippet; retain the literal query only until the transient highlight expires.
export const useSearchJump = create<(Anchor & { query: string }) | null>(
  () => null
)
let expiry: ReturnType<typeof setTimeout> | undefined

export function requestSearchJump(hit: Anchor | null, query = "") {
  clearTimeout(expiry)
  const target = hit && {
    query: query.trim(),
    conversationId: hit.conversationId,
    turnId: hit.turnId,
    turnIndex: hit.turnIndex,
  }
  useSearchJump.setState(target, true)
  if (target) {
    expiry = setTimeout(() => {
      if (useSearchJump.getState() === target)
        useSearchJump.setState(null, true)
    }, 30000)
  }
}
