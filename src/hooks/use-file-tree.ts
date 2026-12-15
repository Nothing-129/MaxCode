"use client"

import { useEffect, useState } from "react"
import { searchWorkspaceFiles } from "@/lib/api"

export interface FlatFileEntry {
  name: string
  relativePath: string
  kind: "file" | "dir"
  lowerPath: string
  lowerName: string
}

type SearchMode = "mention" | "ranked"
interface PendingSearch {
  controller: AbortController
  promise: Promise<FlatFileEntry[]>
  consumers: number
}

// Share concurrent requests only. No composer or module keeps a workspace index.
const pending = new Map<string, PendingSearch>()

export async function findWorkspaceFiles(
  path: string,
  query: string,
  mode: SearchMode,
  signal?: AbortSignal
): Promise<FlatFileEntry[]> {
  if (!path || signal?.aborted) return []
  const term = query.trim().toLowerCase()
  const key = JSON.stringify([path, mode, term])
  let request = pending.get(key)
  if (!request) {
    const controller = new AbortController()
    const promise = searchWorkspaceFiles(path, term, mode, controller.signal)
      .then((files) =>
        files.map((f) => ({
          name: f.name,
          relativePath: f.path,
          kind: f.kind,
          lowerPath: f.path.toLowerCase(),
          lowerName: f.name.toLowerCase(),
        }))
      )
      .catch(() => [])
      .finally(() => {
        if (pending.get(key)?.controller === controller) pending.delete(key)
      })
    request = { controller, promise, consumers: 0 }
    pending.set(key, request)
  }
  const shared = request
  shared.consumers++
  const release = () => {
    if (--shared.consumers === 0 && pending.get(key) === shared) {
      pending.delete(key)
      shared.controller.abort()
    }
  }
  signal?.addEventListener("abort", release, { once: true })
  try {
    const files = await shared.promise
    return signal?.aborted ? [] : files
  } finally {
    signal?.removeEventListener("abort", release)
    if (!signal?.aborted) release()
  }
}

/** The dialog owns just the current result page, never a stale folder's rows. */
export function useFileTree({
  folderPath,
  enabled,
  query,
}: {
  folderPath: string
  enabled: boolean
  query: string
}) {
  const [result, setResult] = useState<{
    folderPath: string
    query: string
    files: FlatFileEntry[]
  } | null>(null)

  // Drop the previous page before rendering a different query or workspace.
  if (
    result &&
    (!enabled || result.folderPath !== folderPath || result.query !== query)
  ) {
    setResult(null)
  }

  useEffect(() => {
    if (!enabled || !folderPath) return
    const controller = new AbortController()
    const timer = setTimeout(
      async () => {
        const files = await findWorkspaceFiles(
          folderPath,
          query,
          "ranked",
          controller.signal
        )
        if (!controller.signal.aborted) setResult({ folderPath, query, files })
      },
      query.trim() ? 180 : 0
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [enabled, folderPath, query])

  const current =
    enabled && result?.folderPath === folderPath && result.query === query
  return {
    allFiles: current ? result.files : [],
    loading: Boolean(enabled && folderPath && !current),
  }
}
