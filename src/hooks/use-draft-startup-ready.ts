"use client"

import { useEffect, useState } from "react"

/** Give a new welcome screen a paint before starting directory and ACP work. */
export function useDraftStartupReady(defer: boolean) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!defer || ready) return
    // Click effects and rAF both run before paint. Post a task from the
    // frame rather than starting the connection inside either callback.
    let task: number | undefined
    const frame = window.requestAnimationFrame(() => {
      task = window.setTimeout(() => setReady(true), 0)
    })
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(task)
    }
  }, [defer, ready])
  return !defer || ready
}
