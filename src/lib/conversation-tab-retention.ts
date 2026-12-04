import { isLabCompletionStatus } from "@/lib/conversation-lab"
import { isRunningConversationStatus } from "@/lib/conversation-unread"

export function isProtectedConversation(
  status: string | undefined,
  unread: boolean
) {
  return (
    isRunningConversationStatus(status) ||
    (unread && status != null && isLabCompletionStatus(status))
  )
}

// Pane keys only. The registry never owns a transcript or a connection.
export const retainedPaneKeys = new Set<string>()
export const CONVERSATION_READ_GRACE_MS = 30 * 60 * 1000

export interface ConversationTabRetentionInput {
  visible: boolean
  status: string | null
  isViewer: boolean
  backgroundOutstanding: number
  hasQueuedMessages?: boolean
  hasPendingInteraction: boolean
}

export interface ConversationTabRetention {
  mounted: boolean
  preserveOwnedConnectionOnUnmount: boolean
}

/**
 * Keep the heavy conversation tree only while it is visible or owns work that
 * still needs an interactive surface. A hidden, idle owner can unmount its UI
 * while the provider keeps the lightweight ACP connection warm.
 */
export function getConversationTabRetention({
  visible,
  status,
  isViewer,
  backgroundOutstanding,
  hasPendingInteraction,
  hasQueuedMessages = false,
}: ConversationTabRetentionInput): ConversationTabRetention {
  const hasProtectedWork =
    status === "connecting" ||
    status === "prompting" ||
    backgroundOutstanding > 0 ||
    hasPendingInteraction ||
    hasQueuedMessages
  const mounted = visible || hasProtectedWork

  return {
    mounted,
    preserveOwnedConnectionOnUnmount:
      !mounted && !isViewer && status === "connected",
  }
}
