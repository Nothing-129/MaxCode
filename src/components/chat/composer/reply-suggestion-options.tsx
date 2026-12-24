"use client"

import { CornerDownLeft } from "lucide-react"
import { useTranslations } from "next-intl"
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
  onSend,
}: {
  onSend: (reply: string) => void
  onPreview?: (reply: string | null) => void
  editorRef: RefObject<RichComposerHandle | null>
  options: readonly string[]
}) {
  const t = useTranslations("Folder.chat.messageInput")
  const target = useContext(ReplySuggestionSlotContext)
  // A virtualized row can disappear without a pointerleave event.
  useEffect(() => () => onPreview?.(null), [onPreview, options, target?.slot])
  if (!target?.slot || !options.length) return null
  // Isolate the populated list from the reply's raster tiles.
  return createPortal(
    <ul
      role="list"
      className="flex transform-gpu flex-col items-start gap-1.25 pt-2 [-webkit-tap-highlight-color:initial] pointer-coarse:gap-1.5"
    >
      {options.slice(0, 3).map((option) => (
        <li
          key={option}
          className="flex min-h-7 max-w-full rounded-[0.875rem] bg-black/4 text-[0.8125rem] leading-5 text-foreground hover:bg-interaction-hover pointer-coarse:min-h-12 pointer-coarse:rounded-3xl dark:bg-white/6 dark:hover:bg-interaction-hover"
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") onPreview?.(option)
          }}
          onPointerLeave={() => onPreview?.(null)}
          onPointerCancel={() => onPreview?.(null)}
        >
          <button
            type="button"
            title={t("insertSuggestion")}
            className="min-w-0 cursor-pointer rounded-s-[inherit] py-1 ps-3 text-start wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:ps-4"
            onClick={() => {
              const editor = editorRef.current
              if (!editor) return
              editor.setText(option)
              editor.focus()
            }}
          >
            {option}
          </button>
          <button
            type="button"
            title={t("sendSuggestion")}
            aria-label={`${t("sendSuggestion")}: ${option}`}
            className="relative flex w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-65 after:absolute after:-inset-y-0.5 after:start-0 after:w-9 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:w-9 pointer-coarse:opacity-100 pointer-coarse:after:inset-y-0 pointer-coarse:after:w-12"
            onClick={() => onSend(option)}
          >
            <CornerDownLeft aria-hidden="true" className="size-4" />
          </button>
        </li>
      ))}
    </ul>,
    target.slot
  )
}
