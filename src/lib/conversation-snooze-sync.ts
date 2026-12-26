import { getTransport } from "@/lib/transport"
import { onTransportReconnect, subscribe } from "@/lib/platform"
import type { DbConversationSummary } from "@/lib/types"
import type { LabMark } from "@/lib/conversation-lab"

type SnoozeMark = Exclude<LabMark, "finished" | { settledAt: number } | number>
type SnoozeChange = [
  conversation: DbConversationSummary,
  mark: SnoozeMark | undefined,
]
interface SnoozeState {
  conversation_id: number
  mark: SnoozeMark | null
  revision: number
}
function snoozeMark(mark?: LabMark): SnoozeMark | null {
  if (typeof mark === "number") return { until: mark, since: Date.now() }
  return mark === "woken" || (typeof mark === "object" && "until" in mark)
    ? mark
    : null
}

/** Durable server state; local marks are imported once, never used over a tombstone. */
export function createLabSnoozeSync(options: {
  conversations: () => DbConversationSummary[]
  mark: (c: DbConversationSummary) => LabMark | undefined
  apply: (changes: readonly SnoozeChange[]) => void
}) {
  const states = new Map<number, SnoozeState>()
  const remember = (state: SnoozeState) => {
    if (state.revision < (states.get(state.conversation_id)?.revision ?? -1))
      return false
    states.set(state.conversation_id, state)
    return true
  }
  const apply = (state: SnoozeState) => {
    if (!remember(state)) return
    const c = options
      .conversations()
      .find((c) => c.id === state.conversation_id)
    if (c) options.apply([[c, state.mark ?? undefined]])
  }
  const save = async (
    c: DbConversationSummary,
    mark?: LabMark,
    automatic = false
  ) => {
    // Timers cannot write until this device has observed the current revision.
    if (automatic && !states.has(c.id)) return
    const value = await getTransport().call<SnoozeState>(
      "update_conversation_snooze",
      {
        conversation_id: c.id,
        mark: snoozeMark(mark),
        ...(automatic ? { expected_revision: states.get(c.id)!.revision } : {}),
      }
    )
    apply(value)
  }
  let stopped = false
  let subscribed = false
  let hasSnapshot = false
  let refreshing = false
  let refreshAgain = false
  const refresh = async (source?: "conversations") => {
    if (stopped) return
    if (refreshing) {
      refreshAgain = true
      return
    }
    refreshing = true
    try {
      // The server returns every snooze. While subscribed, a list update
      // only needs to match the latest snapshot and events to the new rows.
      // Reconnects, focus and storage changes always fetch fresh data.
      if (source !== "conversations" || !subscribed || !hasSnapshot) {
        const values = await getTransport().call<SnoozeState[]>(
          "get_conversation_snoozes"
        )
        if (stopped) return
        values.forEach(remember)
        hasSnapshot = true
      }
      // Join once. Calling apply() per state would scan the list per row.
      const changes: SnoozeChange[] = []
      const imports: { conversation_id: number; mark: SnoozeMark }[] = []
      for (const c of options.conversations()) {
        const known = states.get(c.id)
        if (known) {
          // Revision zero is the local placeholder for an untouched row.
          // A real dismissal still clears stale local storage on first sync.
          if (
            known.revision > 0 ||
            known.mark != null ||
            options.mark(c) != null
          ) {
            changes.push([c, known.mark ?? undefined])
          }
          continue
        }
        const mark = snoozeMark(options.mark(c))
        if (mark) {
          imports.push({ conversation_id: c.id, mark })
        } else {
          // Retain old settlement marks for their separate migration.
          states.set(c.id, { conversation_id: c.id, mark: null, revision: 0 })
        }
      }
      if (changes.length) options.apply(changes)
      // Apply all server results before waiting on any legacy import. A newer
      // event may already have settled a pending row during an earlier await.
      for (const entry of imports) {
        if (states.has(entry.conversation_id)) continue
        const imported = await getTransport().call<SnoozeState>(
          "update_conversation_snooze",
          { ...entry, legacy: true }
        )
        if (stopped) return
        apply(imported)
      }
    } catch (error) {
      hasSnapshot = false
      console.warn("[ConversationSnooze] sync failed", error)
    } finally {
      refreshing = false
      if (refreshAgain && !stopped) {
        refreshAgain = false
        void refresh()
      }
    }
  }
  const start = () => {
    stopped = false
    let active = true
    let unlisten: (() => void) | undefined
    void subscribe<SnoozeState>("conversation-snooze://changed", (state) => {
      if (active) apply(state)
    })
      .then((dispose) => {
        if (!active) return dispose()
        unlisten = dispose
        subscribed = true
        void refresh()
      })
      .catch((error) =>
        console.warn("[ConversationSnooze] subscribe failed", error)
      )
    const recover = () => {
      void refresh()
    }
    const reconnect = onTransportReconnect(recover)
    const visible = () => {
      if (document.visibilityState === "visible") recover()
    }
    window.addEventListener("focus", recover)
    document.addEventListener("visibilitychange", visible)
    return () => {
      stopped = true
      subscribed = false
      hasSnapshot = false
      active = false
      unlisten?.()
      reconnect?.()
      window.removeEventListener("focus", recover)
      document.removeEventListener("visibilitychange", visible)
    }
  }
  return { start, refresh, save }
}
