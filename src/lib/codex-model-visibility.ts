"use client"

import { useMemo, useSyncExternalStore } from "react"

const key = "maxcode:codex-hidden-models"

function read() {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function subscribe(notify: () => void) {
  const sync = (event: StorageEvent) => {
    if (event.key === key || event.key === null) notify()
  }
  window.addEventListener("storage", sync)
  window.addEventListener(key, notify)
  return () => {
    window.removeEventListener("storage", sync)
    window.removeEventListener(key, notify)
  }
}

const empty = () => null
const skip = () => () => {}

export function useHiddenCodexModels(enabled = true) {
  const raw = useSyncExternalStore(
    enabled ? subscribe : skip,
    enabled ? read : empty,
    empty
  )
  return useMemo((): ReadonlySet<string> => {
    try {
      const ids: unknown = raw && JSON.parse(raw)
      if (Array.isArray(ids))
        return new Set(ids.filter((id) => typeof id === "string"))
    } catch {
      // An invalid preference must never hide a model.
    }
    return new Set()
  }, [raw])
}

export function saveHiddenCodexModels(ids: ReadonlySet<string>) {
  try {
    localStorage.setItem(key, JSON.stringify([...ids]))
  } catch {
    return false
  }
  window.dispatchEvent(new Event(key))
  return true
}
