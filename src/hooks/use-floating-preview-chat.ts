import { useState } from "react"
import { useElementWidth } from "@/hooks/use-element-width"

export function useFloatingPreviewChat(splitPreview: boolean) {
  // Measure the original split, never the overlay: widening the floating chat
  // must not immediately switch it back to the narrow split.
  const [measureSplit, width] = useElementWidth<HTMLDivElement>()
  const [dragging, setDragging] = useState(false)
  return {
    measureSplit,
    setDragging,
    floatingChat: splitPreview && !dragging && width > 0 && width < 360,
  }
}
