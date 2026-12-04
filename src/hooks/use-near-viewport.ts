"use client"

import { useEffect, useState } from "react"

export function useNearViewport(element: HTMLElement | null): boolean {
  // Without an observer (jsdom, and any environment that predates it) there is
  // nothing to wait for, so start out visible rather than setting state from
  // inside the effect.
  const [seen, setSeen] = useState(
    () => typeof IntersectionObserver === "undefined"
  )

  useEffect(() => {
    if (seen || !element) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true)
      },
      { rootMargin: "400px" }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, seen])

  return seen
}
