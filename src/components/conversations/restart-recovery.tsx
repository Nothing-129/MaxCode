"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import type { DbConversationDetail } from "@/lib/types"

export function RestartRecovery({
  detail,
  blocked,
  onContinue,
}: {
  detail: DbConversationDetail
  blocked: boolean
  onContinue: (prompt: string) => void
}) {
  const t = useTranslations("Folder.chat.sessionFailure")
  const [closed, setClosed] = useState(false)
  const { summary } = detail
  if (
    closed ||
    blocked ||
    !detail.interrupted_at_restart ||
    summary.status !== "in_progress" ||
    !summary.external_id ||
    summary.parent_id ||
    summary.automation_started_at ||
    (summary.kind !== "regular" && summary.kind !== "chat")
  )
    return null
  return (
    <div className="flex flex-wrap items-center gap-2 border-b bg-muted/50 px-3 py-2 text-xs">
      <span role="status" className="min-w-40 flex-1">
        {t("restartNotice")}
      </span>
      <button
        type="button"
        className="rounded-md bg-primary px-3 py-2 text-primary-foreground"
        onClick={() => {
          setClosed(true)
          onContinue(t("restartPrompt"))
        }}
      >
        {t("restartContinue")}
      </button>
      <button
        type="button"
        className="rounded-md px-3 py-2 hover:bg-muted"
        onClick={() => setClosed(true)}
      >
        {t("dismiss")}
      </button>
    </div>
  )
}
