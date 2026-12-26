"use client"

import { useState, type Dispatch, type SetStateAction } from "react"
import { ChevronDown, Loader2, Plus } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { toErrorMessage } from "@/lib/app-error"
import { getTransport } from "@/lib/transport"
import type { AgentType } from "@/lib/types"

type HistoryText = { role: "user" | "assistant"; text: string }
type SmartContext = {
  original: string | null
  decisions: string[]
  recent: string[]
  results: string[]
  beforeTurn: number | null
}
export type HistoryPreview = {
  target: number | null
  sessionId: string | null
  revision: string
  messages: HistoryText[]
  smart?: SmartContext
  canRead?: boolean
}
export type Preview = HistoryPreview & {
  agent: AgentType
  context: string
  rounds: "smart" | number | null
  shareHistory: boolean
  stale?: boolean
}
type Page = {
  items: { role: string; text: string }[]
  next_before_turn?: number
}
type Translate = ReturnType<typeof useTranslations<"Folder.chat.handoff">>

export function recentContext(messages: HistoryText[], rounds: number) {
  if (rounds === 0) return ""
  let from = messages.length
  while (from > 0) {
    from--
    if (messages[from].role === "user" && --rounds === 0) break
  }
  return messages
    .slice(from)
    .map(({ role, text }) => role + ": " + text)
    .join("\n\n")
}

function smartText(data: HistoryPreview, t: Translate) {
  const s = data.smart
  if (!s) return recentContext(data.messages, 10)
  return [
    [t(data.target ? "since" : "original"), s.original],
    [t("decisions"), ...s.decisions],
    [t("recent"), ...s.recent],
    [t("results"), ...s.results],
  ]
    .filter(([, first]) => first)
    .map((section) => section.join("\n"))
    .join("\n\n")
}

export function preparePreview(
  data: HistoryPreview,
  agent: AgentType,
  t: Translate,
  prior: Preview | null
): Preview {
  const rounds = prior ? prior.rounds : data.smart ? "smart" : 10
  const context =
    rounds === null
      ? prior!.context
      : rounds === "smart"
        ? smartText(data, t)
        : recentContext(data.messages, rounds)
  return {
    ...data,
    agent,
    rounds,
    context,
    shareHistory: Boolean(
      rounds === "smart" &&
      data.canRead &&
      data.smart?.beforeTurn &&
      (prior?.shareHistory ?? true)
    ),
  }
}

// The reference is visible separately from the editable text. Editing a
// selection or switching to a fixed range never grants additional access.
export function contextForSend(p: Preview, source: number) {
  const historyBefore =
    p.shareHistory && p.canRead && p.rounds === "smart"
      ? (p.smart?.beforeTurn ?? undefined)
      : undefined
  const reference = historyBefore
    ? `get_session_info(session_id=${source}, before_turn=${historyBefore})`
    : ""
  return {
    context: reference ? p.context + "\n\n" + reference : p.context,
    historyBefore,
    reference,
  }
}

export function HandoffContextEditor({
  source,
  preview,
  sending,
  onChange,
}: {
  source: number
  preview: Preview
  sending: boolean
  onChange: Dispatch<SetStateAction<Preview | null>>
}) {
  const t = useTranslations("Folder.chat.handoff")
  const [page, setPage] = useState<Page | null>(null)
  const [loading, setLoading] = useState(false)
  const { context, reference } = contextForSend(preview, source)
  const before = preview.smart?.beforeTurn
  const smart = preview.rounds === "smart"
  const disabled = sending || preview.stale
  const readPage = async (beforeTurn: number) => {
    setLoading(true)
    try {
      const result = await getTransport().call<{
        revision: string
        page: Page | null
      }>("chat_handoff", {
        source,
        agent: preview.agent,
        beforeTurn,
      })
      if (result.revision !== preview.revision || !result.page) {
        onChange((current) =>
          current?.agent === preview.agent &&
          current.revision === preview.revision
            ? { ...current, stale: true }
            : current
        )
        setPage(null)
        return
      }
      setPage(result.page)
    } catch (error) {
      toast.error(t("failed"), { description: toErrorMessage(error) })
    } finally {
      setLoading(false)
    }
  }
  const edit = (value: string) => {
    if (value.length > 16000) {
      toast.error(t("tooLong"))
      return
    }
    setPage(null)
    onChange({ ...preview, context: value, rounds: null, shareHistory: false })
  }
  return (
    <details className="group/handoff min-w-0">
      <summary className="flex cursor-pointer items-center gap-1 text-muted-foreground">
        <ChevronDown className="size-3 shrink-0 group-open/handoff:rotate-180" />
        {smart && (
          <span className="shrink-0 font-medium text-foreground group-open/handoff:hidden">
            {t("smart")}
          </span>
        )}
        <span>
          {t("preview", { count: context.length })}
          {reference && " · " + t("readable")}
        </span>
      </summary>
      <div className="mt-2 max-h-[min(42dvh,24rem)] space-y-2 overflow-y-auto overscroll-contain">
        <div className="flex flex-wrap gap-1">
          {[...(preview.smart ? ["smart" as const] : []), 5, 10, 0].map(
            (rounds) => (
              <button
                type="button"
                disabled={disabled}
                aria-pressed={preview.rounds === rounds}
                className="rounded-md border bg-background px-2 py-1 hover:bg-muted aria-pressed:border-primary/50 aria-pressed:bg-primary/10 aria-pressed:text-primary"
                key={rounds}
                onClick={() =>
                  onChange(
                    preparePreview(preview, preview.agent, t, {
                      ...preview,
                      rounds,
                    })
                  )
                }
              >
                {rounds === "smart"
                  ? t("smart")
                  : rounds
                    ? t("rounds", { count: rounds })
                    : t("empty")}
              </button>
            )
          )}
        </div>
        <textarea
          aria-label={t("edit")}
          maxLength={16000}
          disabled={sending}
          className="block h-36 w-full resize-y rounded-md border bg-background p-2 text-xs leading-relaxed"
          value={preview.context}
          onChange={(e) => edit(e.target.value)}
        />
        {smart && before && preview.canRead && (
          <label className="flex cursor-pointer items-start gap-2">
            <input
              type="checkbox"
              aria-label={t("lookup")}
              disabled={disabled}
              checked={preview.shareHistory}
              onChange={(e) =>
                onChange({ ...preview, shareHistory: e.target.checked })
              }
            />
            <span className="min-w-0">
              {t("lookup")}
              {reference && (
                <code
                  dir="ltr"
                  className="block break-all text-[11px] text-muted-foreground"
                >
                  {reference}
                </code>
              )}
            </span>
          </label>
        )}
        {before && (
          <button
            type="button"
            className="flex items-center gap-1 text-muted-foreground hover:text-foreground"
            disabled={disabled || loading}
            aria-expanded={Boolean(page)}
            onClick={() => (page ? setPage(null) : void readPage(before))}
          >
            {loading ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <ChevronDown className="size-3" />
            )}
            {t("older")}
          </button>
        )}
        {page && (
          <div className="space-y-1">
            {page.next_before_turn && (
              <button
                type="button"
                className="font-medium underline underline-offset-2"
                disabled={disabled || loading}
                onClick={() => void readPage(page.next_before_turn!)}
              >
                {t("more")}
              </button>
            )}
            {page.items.map(({ role, text }, i) => (
              <button
                type="button"
                key={i}
                aria-label={t("add") + " · " + role + " " + text.slice(0, 64)}
                title={t("add")}
                disabled={disabled || loading}
                className="flex w-full items-start gap-2 rounded-md border bg-background p-2 text-start hover:border-primary/50"
                onClick={() =>
                  edit(
                    [preview.context, role + ": " + text]
                      .filter(Boolean)
                      .join("\n\n")
                  )
                }
              >
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                  {role + ": " + text}
                </span>
                <Plus className="size-4 shrink-0" />
              </button>
            ))}
          </div>
        )}
      </div>
    </details>
  )
}
