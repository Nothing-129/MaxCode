import { useCallback, useEffect, useRef, useState } from "react"
import { todoUnreadCount, type TodoTeam } from "@/lib/todos"

export function useTodoUnreadCount(teams: TodoTeam[]) {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map())
  const refreshRef = useRef<(scopeId?: string, poll?: boolean) => void>(
    () => {}
  )
  const refresh = useCallback((scopeId?: string) => {
    refreshRef.current(scopeId)
  }, [])
  const poll = useCallback(
    (scopeId: string) => refreshRef.current(scopeId, true),
    []
  )
  useEffect(() => {
    const scopeIds = new Set(["personal", ...teams.map(({ id }) => id)])
    const inFlight = new Map<string, { refreshAgain: boolean }>()
    let disposed = false

    async function readCount(id: string) {
      const pending = inFlight.get(id)
      if (pending) {
        pending.refreshAgain = true
        return
      }
      const request = { refreshAgain: false }
      inFlight.set(id, request)
      try {
        const count = await todoUnreadCount(id)
        if (!disposed && !request.refreshAgain) {
          setCounts((previous) =>
            previous.get(id) === count
              ? previous
              : new Map(previous).set(id, count)
          )
        }
      } catch {
        // Keep the last confirmed number when a team host is offline.
      } finally {
        inFlight.delete(id)
        if (!disposed && request.refreshAgain) void readCount(id)
      }
    }

    refreshRef.current = (scopeId, poll) => {
      if (document.visibilityState === "hidden") return
      if (!scopeId) {
        for (const id of scopeIds) void readCount(id)
        return
      }
      // Polling is not evidence of a change. Only real invalidations need a
      // trailing read when a slow team host still has a request in flight.
      if (scopeIds.has(scopeId) && !(poll && inFlight.has(scopeId)))
        void readCount(scopeId)
    }
    refresh()
    return () => {
      disposed = true
      refreshRef.current = () => {}
    }
  }, [refresh, teams])

  const count = teams.reduce(
    (total, team) => total + (counts.get(team.id) ?? 0),
    counts.get("personal") ?? 0
  )
  return { count, refresh, poll }
}
