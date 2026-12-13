"use client"

import { useEffect } from "react"
import "overlayscrollbars/overlayscrollbars.css"
import { useOverlayScrollbars } from "overlayscrollbars-react"

// The thread clips and scrolls its own contents. Remeasuring the document
// for each token or recycled row forces layout during the DOM update.
// The composer's generation counters have a separate ResizeObserver for
// the measured and visible widths. Updating the digits alone is local.
// Structural changes to either container must still reach the document.
function ignoreLocalMutation({ target, type }: MutationRecord) {
  if (
    type === "characterData" &&
    target.parentElement?.hasAttribute("data-generation-metric")
  )
    return true
  return target.parentElement?.closest("[data-message-thread]") != null
}

export function OverlayScrollbarsInit() {
  const [init] = useOverlayScrollbars({
    options: {
      scrollbars: {
        theme: "os-theme-maxcode",
        autoHide: "scroll",
        autoHideDelay: 800,
        dragScroll: false,
      },
      overflow: { x: "hidden" },
      update: { ignoreMutation: ignoreLocalMutation },
    },
    defer: true,
  })

  useEffect(() => {
    init(document.body)
  }, [init])

  return null
}
