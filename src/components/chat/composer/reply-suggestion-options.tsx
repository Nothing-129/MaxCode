"use client"

import { ArrowUpRight } from "lucide-react"
import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  type RefObject,
} from "react"
import { createPortal } from "react-dom"
import type { RichComposerHandle } from "./rich-composer"

export const ReplySuggestionSlotContext = createContext<{
  slot: HTMLDivElement | null
  setSlot: (slot: HTMLDivElement | null) => void
} | null>(null)

export function ReplySuggestionSlot() {
  const setSlot = useContext(ReplySuggestionSlotContext)?.setSlot
  const attach = useCallback(
    (node: HTMLDivElement | null) => setSlot?.(node),
    [setSlot]
  )
  return setSlot ? (
    <div ref={attach} className="maxcode-reply-suggestions empty:hidden" />
  ) : null
}

export function ReplySuggestionOptions({
  editorRef,
  options,
  onPreview,
}: {
  onPreview?: (reply: string | null) => void
  editorRef: RefObject<RichComposerHandle | null>
  options: readonly string[]
}) {
  const target = useContext(ReplySuggestionSlotContext)
  // A virtualized row can disappear without a pointerleave event.
  useEffect(() => () => onPreview?.(null), [onPreview, options, target?.slot])
  if (!target?.slot || !options.length) return null
  // Request a separate compositing layer for just the populated list. Keep
  // hover repaints off the reply's raster tiles, including on pointer exit.
  return createPortal(
    <ul
      role="list"
      className="flex transform-gpu flex-col items-start gap-1.25 pt-2 pointer-coarse:gap-1.5"
    >
      {options.slice(0, 3).map((option) => (
        <li key={option} className="max-w-full">
          <button
            type="button"
            className="flex min-h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-[0.875rem] bg-black/4 px-2.5 py-1 text-start text-[0.8125rem] leading-5 font-normal text-foreground hover:bg-interaction-hover active:bg-black/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-8.5 pointer-coarse:rounded-[1.0625rem] pointer-coarse:px-3 dark:bg-white/6 dark:hover:bg-interaction-hover dark:active:bg-white/15"
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse") onPreview?.(option)
            }}
            onPointerLeave={() => onPreview?.(null)}
            onPointerCancel={() => onPreview?.(null)}
            onClick={() => {
              const editor = editorRef.current
              if (!editor) return
              editor.setText(option)
              editor.focus()
            }}
          >
            <span className="min-w-0 wrap-anywhere">{option}</span>
            <ArrowUpRight
              aria-hidden="true"
              className="size-3 shrink-0 text-muted-foreground"
            />
          </button>
        </li>
      ))}
    </ul>,
    target.slot
  )
}
