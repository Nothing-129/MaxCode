"use client"

/**
 * Cache live-feedback preferences once per window. Select the flag on
 * each render so changing agents never inherits the previous agent's switch.
 *
 * Cross-window reactive: the settings UI runs in a SEPARATE window
 * (`openSettingsWindow`), so a frontend-only cache would never see its save.
 * The backend broadcasts `feedback-settings://changed` on every save; this hook
 * subscribes to it (once per window) and updates every mounted instance live —
 * the same backend-emit + frontend-subscribe pattern as `conversation://changed`.
 * `primeFeedbackEnabled` additionally gives the saving window an instant,
 * optimistic update before the broadcast round-trips.
 *
 * A `saveGeneration` guard makes an explicit update (save or broadcast)
 * authoritative over an in-flight initial load: if one lands while
 * `getFeedbackSettings()` is still resolving, the stale fetched value is
 * discarded instead of clobbering the newer value.
 */

import { useSyncExternalStore } from "react"

import { steeringPolicy } from "@/lib/steering-policy"
import { getFeedbackSettings } from "@/lib/api"
import { onTransportReconnect, subscribe } from "@/lib/platform"
import { FEEDBACK_SETTINGS_CHANGED_EVENT, type AgentType } from "@/lib/types"
import type { FeedbackSettings } from "@/lib/api"

let cached: FeedbackSettings | null = null
let inflight: Promise<void> | null = null
let saveGeneration = 0
let crossWindowWired = false
const listeners = new Set<() => void>()

function publish(settings: FeedbackSettings): void {
  cached = settings
  for (const listener of listeners) listener()
}

/** Authoritative update: bump the generation so a slower in-flight initial load
 *  can't overwrite it, set the cache, and notify all mounted hooks. Shared by
 *  the local optimistic prime and the cross-window broadcast handler. */
export function primeFeedbackEnabled(settings: FeedbackSettings): void {
  saveGeneration += 1
  publish(settings)
}

/** Kick off (or reuse) the one-shot initial load. Commits the fetched value to
 *  the cache only if no explicit update happened while it was in flight. */
function ensureLoaded(): Promise<void> {
  if (inflight) return inflight
  const startGeneration = saveGeneration
  inflight = getFeedbackSettings()
    .then((value) => {
      // A save/broadcast during the fetch is authoritative — don't clobber it.
      if (saveGeneration === startGeneration) publish(value)
    })
    .catch(() => {})
    .finally(() => {
      inflight = null
    })
  return inflight
}

/** Wire the cross-window convergence once per window: subscribe to the backend
 *  `feedback-settings://changed` broadcast (so a save in the settings window
 *  reaches this window's open conversations), and re-fetch on WS reconnect since
 *  the broadcaster drops events fired while no client is listening. */
function ensureCrossWindowSync(): void {
  if (crossWindowWired) return
  crossWindowWired = true
  void subscribe<FeedbackSettings>(
    FEEDBACK_SETTINGS_CHANGED_EVENT,
    primeFeedbackEnabled
  ).catch(() => {
    // Wiring failed (e.g. transport not ready yet) — clear the guard so a later
    // mount retries instead of silently never subscribing.
    crossWindowWired = false
  })
  // Returns null on desktop IPC (no disconnect window) → harmless no-op there.
  onTransportReconnect(() => {
    void ensureLoaded()
  })
}

function subscribeSettings(listener: () => void) {
  ensureCrossWindowSync()
  listeners.add(listener)
  if (cached === null) void ensureLoaded()
  return () => listeners.delete(listener)
}

export function useFeedbackEnabled(agent?: AgentType | null): boolean {
  const settings = useSyncExternalStore(
    subscribeSettings,
    () => cached,
    () => null
  )
  const policy = steeringPolicy(agent)
  if (policy) return settings?.[policy.key] ?? true
  return settings?.enabled ?? false
}
