import { useCallback, useEffect, useRef, useState } from "react"
import { todoUnreadCount, type TodoTeam } from "@/lib/todos"

export function useTodoUnreadCount(teams: TodoTeam[]) {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map())
  const refreshRef = useRef<(scopeId?: string) => void>(() => {})
  const refresh = useCallback((scopeId?: string) => {
    refreshRef.current(scopeId)
  }, [])
  useEffect(() => {
    const scopeIds = ["personal", ...teams.map(({ id }) => id)]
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

    refreshRef.current = (scopeId) => {
      if (document.visibilityState === "hidden") return
      for (const id of scopeIds) {
        if (!scopeId || scopeId === id) void readCount(id)
      }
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
  return { count, refresh }
}
