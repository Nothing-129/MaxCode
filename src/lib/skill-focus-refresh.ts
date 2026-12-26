import { isElectron } from "@/lib/electron"

// Share one listener per scan, even when several composers need its results.
// Returning from a desktop picker also focuses the window. Give attachments
// priority and collapse rapid focus changes into the last refresh.
export function createSkillFocusSubscription(refresh: () => void) {
  let subscribers = 0
  let timer: number | undefined
  function onFocus() {
    if (!isElectron()) return refresh()
    window.clearTimeout(timer)
    timer = window.setTimeout(refresh, 750)
  }
  return () => {
    if (++subscribers === 1) window.addEventListener("focus", onFocus)
    return () => {
      if (--subscribers === 0) {
        window.removeEventListener("focus", onFocus)
        window.clearTimeout(timer)
      }
    }
  }
}
