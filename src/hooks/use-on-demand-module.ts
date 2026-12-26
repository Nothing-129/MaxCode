"use client"

import { useEffect, useState } from "react"

/**
 * Load a client-only view on first use and retain it across tab switches.
 * Use a stable, module-level loader. Resolving into state lets the view paint
 * immediately, without waiting for a Suspense fallback's minimum duration.
 */
export function useOnDemandModule<T extends object>(
  load: () => Promise<T>,
  enabled = true
) {
  const [loaded, setLoaded] = useState<T | null>(null)
  useEffect(() => {
    if (!enabled || loaded) return
    let active = true
    load().then(
      (module) => {
        if (active) setLoaded(() => module)
      },
      (error) => {
        // Surface chunk errors through the existing React error boundary.
        if (!active) return
        setLoaded(() => {
          throw error
        })
      }
    )
    return () => {
      active = false
    }
  }, [enabled, load, loaded])
  return loaded
}
