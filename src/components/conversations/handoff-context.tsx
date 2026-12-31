"use client"

import { useState, type Dispatch, type SetStateAction } from "react"
import { ChevronDown, Loader2, Plus } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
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
  folder?: { id: number; path: string } | null
  target: number | null
  sessionId: string | null
  revision: string
  messages: HistoryText[]
  aiSummary?: string | null
  aiRequested?: boolean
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
  if (data.aiSummary) return data.aiSummary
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

export function contextLabel(preview: Preview, t: Translate) {
  if (preview.rounds === null) return t("edited")
  if (preview.rounds === "smart") {
    if (preview.aiSummary) return t("ai")
    return preview.aiRequested ? t("fallback") : t("smart")
  }
  return preview.rounds ? t("rounds", { count: preview.rounds }) : t("empty")
}

export function HandoffContextEditor({
  source,
  preview,
  busy,
  onChange,
  onAIChange,
}: {
  source: number
  preview: Preview
  busy: boolean
  onAIChange: (enabled: boolean) => void
  onChange: Dispatch<SetStateAction<Preview | null>>
}) {
  const t = useTranslations("Folder.chat.handoff")
  const [page, setPage] = useState<Page | null>(null)
  const [loading, setLoading] = useState(false)
  const { context, reference } = contextForSend(preview, source)
  const before = preview.smart?.beforeTurn
  const smart = preview.rounds === "smart"
  const disabled = busy || preview.stale
  const readPage = async (beforeTurn: number) => {
    setLoading(true)
    try {
      const result = await getTransport().call<{
        revision: string
        page: Page | null
      }>("chat_handoff", {
        source,
        agent: preview.agent,
        folderId: preview.folder?.id,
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
    <>
      <div
        className={cn(
          "grid gap-0.5 rounded-xl bg-muted p-1",
          preview.smart ? "grid-cols-2 min-[375px]:grid-cols-4" : "grid-cols-3"
        )}
      >
        {[...(preview.smart ? ["smart" as const] : []), 5, 10, 0].map(
          (rounds) => (
            <button
              type="button"
              disabled={disabled}
              aria-pressed={preview.rounds === rounds}
              className="min-h-9 rounded-lg px-1 py-1 text-[0.8125rem] leading-tight text-balance wrap-anywhere font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm md:min-h-8"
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
      {smart && preview.aiRequested && !preview.aiSummary && !busy && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("fallback")}
        </p>
      )}
      <label className="block space-y-2">
        <span className="flex flex-wrap items-baseline justify-between gap-1">
          <span className="text-sm font-medium">{t("edit")}</span>
          <span className="text-xs tabular-nums text-muted-foreground">
            {t("preview", { count: context.length })}
          </span>
        </span>
        <textarea
          aria-label={t("edit")}
          maxLength={16000}
          disabled={disabled}
          placeholder={t("empty")}
          className="block h-48 w-full resize-none rounded-xl border border-input bg-transparent px-3.5 py-3 text-base leading-relaxed outline-none focus-visible:border-foreground/40 md:h-40 md:resize-y md:text-sm md:leading-relaxed"
          value={preview.context}
          onChange={(e) => edit(e.target.value)}
        />
      </label>
      {smart && (
        <label className="flex cursor-pointer items-center justify-between gap-4">
          <span className="space-y-1">
            <span className="block text-sm font-medium">
              {t("autoSummary")}
            </span>
            <span className="block text-[0.8125rem] leading-5 text-muted-foreground">
              {t("useAI")}
            </span>
          </span>
          <Switch
            className="data-[state=checked]:bg-foreground"
            aria-label={t("autoSummary")}
            disabled={disabled}
            checked={!!preview.aiRequested}
            onCheckedChange={onAIChange}
          />
        </label>
      )}
      {smart && before && preview.canRead && (
        <label className="flex cursor-pointer items-start gap-2 text-sm">
          <Checkbox
            aria-label={t("lookup")}
            className="mt-0.5 data-[state=checked]:border-foreground data-[state=checked]:bg-foreground dark:data-[state=checked]:bg-foreground data-[state=checked]:text-background"
            disabled={disabled}
            checked={preview.shareHistory}
            onCheckedChange={(value) =>
              onChange({ ...preview, shareHistory: value === true })
            }
          />
          <span className="min-w-0">
            {t("lookup")}
            {reference && (
              <code
                dir="ltr"
                className="mt-1 block wrap-anywhere text-xs text-muted-foreground"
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
          className="flex min-h-8 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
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
              <span className="min-w-0 whitespace-pre-wrap break-words">
                {role + ": " + text}
              </span>
              <Plus className="size-4 shrink-0" />
            </button>
          ))}
        </div>
      )}
    </>
  )
}
