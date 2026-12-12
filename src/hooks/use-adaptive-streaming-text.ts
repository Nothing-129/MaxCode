/// <reference lib="es2022.intl" />
"use client"

import { useEffect, useEffectEvent, useRef, useState } from "react"

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** Buffer live deltas only. Mounts, replacements and finished replies are immediate. */
export function useAdaptiveStreamingText(text: string, enabled: boolean) {
  const [displayed, setDisplayed] = useState(text)
  const visible = useRef(text)
  const frame = useRef<number | null>(null)
  const timing = useRef({ previous: 0, credit: 0, sincePaint: 0 })

  const flush = useEffectEvent(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
    visible.current = text
    setDisplayed(text)
  })

  // Read the latest target on each frame. A newer delta must not cancel or
  // postpone the frame already scheduled for the previous one.
  const tick = useEffectEvent((now: number) => {
    const clock = timing.current
    const delta = Math.max(0, Math.min(64, now - clock.previous))
    clock.previous = now
    clock.sincePaint += delta
    const offset = visible.current.length
    const pending = text.length - offset
    // A small delta reads like typing; a burst catches up in roughly a second.
    clock.credit += (delta / 1000) * Math.max(36, pending / 0.18)
    if (clock.sincePaint >= 32 && clock.credit >= 1) {
      let end = offset
      for (const { index, segment } of graphemes.segment(text.slice(offset))) {
        end = offset + index + segment.length
        clock.credit -= 1
        if (clock.credit < 1) break
      }
      visible.current = text.slice(0, end)
      clock.sincePaint = 0
      setDisplayed(visible.current)
    }
    return visible.current.length < text.length
  })

  useEffect(() => {
    if (!enabled) return
    // RAF pauses in background tabs: do not replay a stale queue on return.
    const onVisibility = () => flush()
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      frame.current = null
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled || document.hidden || !text.startsWith(visible.current)) {
      flush()
    } else if (visible.current === text) {
      if (frame.current !== null) flush()
    } else if (frame.current === null) {
      timing.current = { previous: performance.now(), credit: 0, sincePaint: 0 }
      frame.current = requestAnimationFrame(function nextFrame(now) {
        frame.current = tick(now) ? requestAnimationFrame(nextFrame) : null
      })
    }
  }, [text, enabled])

  return enabled && text.startsWith(displayed) ? displayed : text
}
