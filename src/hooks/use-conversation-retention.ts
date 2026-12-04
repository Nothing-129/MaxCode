import { useLayoutEffect, useReducer } from "react"
import { setPaneRetained } from "@/stores/tab-store"
import {
  CONVERSATION_READ_GRACE_MS,
  retainedPaneKeys,
} from "@/lib/conversation-tab-retention"

/** One deadline per mounted pane. A revisit cancels the previous deadline. */
export function useConversationRetention(
  tabId: string,
  persistent: boolean,
  protectedNow: boolean
) {
  const [, refresh] = useReducer((version: number) => version + 1, 0)
  useLayoutEffect(() => {
    if (protectedNow) {
      setPaneRetained(tabId, true)
      return
    }
    if (!persistent) {
      setPaneRetained(tabId, false)
      return
    }
    const timer = setTimeout(() => {
      setPaneRetained(tabId, false)
      refresh()
    }, CONVERSATION_READ_GRACE_MS)
    return () => clearTimeout(timer)
  }, [tabId, persistent, protectedNow])

  useLayoutEffect(() => () => setPaneRetained(tabId, false), [tabId])
  return protectedNow || (persistent && retainedPaneKeys.has(tabId))
}
