"use client"

import { useEffect, useRef, useState } from "react"
import { listSettledPage, type SettledPage } from "@/lib/api"
import { toErrorMessage } from "@/lib/app-error"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { useSidebarNavigation } from "@/contexts/sidebar-navigation-context"

const emptyPage: SettledPage = { total: 0, items: [] }

export function useSettledHistory() {
  const enabled = useAppWorkspaceStore((s) => s.deferSettled)
  const revision = useAppWorkspaceStore((s) => s.settledRevision)
  const { date, endDate, startTime, endTime } = useSidebarNavigation() ?? {}
  const start =
    date && startTime ? Date.parse(date + "T" + startTime) / 1000 : null
  const end =
    endDate && endTime ? Date.parse(endDate + "T" + endTime) / 1000 : null
  const [expanded, setExpanded] = useState(false)
  const [retry, setRetry] = useState(0)
  const [page, setPage] = useState(emptyPage)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const request = useRef<symbol | null>(null)

  useEffect(() => {
    if (!enabled) return
    const id = Symbol()
    request.current = id
    // Retain the count while opening, so the disclosure stays mounted.
    setPage((prev) => ({ total: prev.total, items: [] }))
    setError(undefined)
    setPending(true)
    const timer = setTimeout(async () => {
      try {
        const result = await listSettledPage({
          start,
          end,
          offset: 0,
          limit: expanded ? 10 : 0,
        })
        if (request.current === id) setPage(result)
      } catch (e) {
        if (request.current === id) setError(toErrorMessage(e))
      } finally {
        if (request.current === id) setPending(false)
      }
    }, 0)
    return () => {
      request.current = null
      clearTimeout(timer)
    }
  }, [enabled, start, end, revision, expanded, retry])

  async function loadMore() {
    if (pending || !expanded) return
    const id = Symbol()
    request.current = id
    setPending(true)
    try {
      const result = await listSettledPage({
        start,
        end,
        offset: page.items.length,
        limit: 25,
      })
      if (request.current !== id) return
      setPage({ total: result.total, items: [...page.items, ...result.items] })
    } catch (e) {
      if (request.current === id) setError(toErrorMessage(e))
    } finally {
      if (request.current === id) setPending(false)
    }
  }
  return {
    enabled,
    setExpanded,
    pending,
    error,
    items: enabled ? page.items : emptyPage.items,
    total: enabled ? page.total : 0,
    remaining: page.total - page.items.length,
    loadMore,
    retry: () => setRetry((r) => r + 1),
  }
}
