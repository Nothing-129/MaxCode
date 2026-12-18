"use client"

import { ArrowUpRight } from "lucide-react"
import { createContext, useContext, useCallback, type RefObject } from "react"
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
    <div
      ref={attach}
      className="mx-auto w-full maxcode-chat-column px-4 empty:hidden"
    />
  ) : null
}

export function ReplySuggestionOptions({
  editorRef,
  options,
}: {
  editorRef: RefObject<RichComposerHandle | null>
  options: readonly string[]
}) {
  const target = useContext(ReplySuggestionSlotContext)
  if (!target?.slot || !options.length) return null
  return createPortal(
    <ul role="list" className="flex flex-col items-start gap-1.5 pb-3">
      {options.slice(0, 3).map((option) => (
        <li key={option} className="max-w-full">
          <button
            type="button"
            className="inline-flex min-h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-muted/50 px-3 py-1.5 text-start text-sm text-foreground hover:bg-interaction-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-10"
            onClick={() => {
              const editor = editorRef.current
              if (!editor?.isEmpty()) return
              editor.setText(option)
              editor.focus()
            }}
          >
            <span className="min-w-0 wrap-anywhere">{option}</span>
            <ArrowUpRight
              aria-hidden="true"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          </button>
        </li>
      ))}
    </ul>,
    target.slot
  )
}
