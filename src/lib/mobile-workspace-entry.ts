import { isElectron } from "./electron"

// Shells include their own identifier even when requesting the desktop site.
export const MOBILE_USER_AGENT =
  /\b(?:Android|iPhone|iPad|iPod|Mobile)\b|\bMaxCode(?:Android|iOS)\//i

const SESSION_KEY = "workspace:mobile-entry"
let firstEntry: boolean | undefined

/** Decide once per document. A WebView gets a new page session at startup;
 * background wake, ordinary reload and the app's cache-busting refresh retain it. */
export function isFreshMobileWorkspaceEntry(): boolean {
  if (typeof window === "undefined") return false
  if (firstEntry !== undefined) return firstEntry
  if (isElectron() || !MOBILE_USER_AGENT.test(navigator.userAgent)) {
    return (firstEntry = false)
  }
  const params = new URLSearchParams(window.location.search)
  const navigation = performance.getEntriesByType?.("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined
  // refreshFrontend() uses location.replace with a timestamp; the native
  // shells use a UUID in the same parameter for a new launch.
  const refresh = /^\d+$/.test(params.get("_frontend_reload") ?? "")
  let fresh =
    !refresh &&
    navigation?.type !== "reload" &&
    navigation?.type !== "back_forward"
  try {
    fresh = fresh && !sessionStorage.getItem(SESSION_KEY)
    sessionStorage.setItem(SESSION_KEY, "1")
  } catch {
    // A host that blocks storage can still report reload/history navigation.
  }
  return (firstEntry =
    fresh &&
    !(
      params.has("conversationId") &&
      params.has("folderId") &&
      params.has("agent")
    ))
}
