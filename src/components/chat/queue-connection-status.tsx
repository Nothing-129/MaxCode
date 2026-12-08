"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"

export function QueueConnectionStatus({
  waiting,
  failed,
  submittedAt,
  onReconnect,
}: {
  submittedAt?: string
  waiting: boolean
  failed: boolean
  onReconnect?: () => Promise<void>
}) {
  const t = useTranslations("Folder.chat.messageQueue")
  const [showWaiting, setShowWaiting] = useState(!submittedAt)
  const [slow, setSlow] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const retryingRef = useRef(false)
  useEffect(() => {
    if (!waiting || failed) return
    const elapsed = submittedAt ? Date.now() - Date.parse(submittedAt) : 0
    const remaining =
      submittedAt && Number.isFinite(elapsed)
        ? Math.max(0, 2000 - Math.max(0, elapsed))
        : 0
    setShowWaiting(remaining === 0)
    const reveal = remaining
      ? setTimeout(() => setShowWaiting(true), remaining)
      : undefined
    const timer = setTimeout(() => setSlow(true), 15_000)
    return () => {
      clearTimeout(reveal)
      clearTimeout(timer)
      setSlow(false)
    }
  }, [waiting, failed, submittedAt])

  if (!waiting || (!failed && !showWaiting)) return null

  return (
    <div className="mx-3 mb-1 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-xs text-muted-foreground">
      <span role="status" className="inline-flex min-w-0 items-center gap-2">
        {!failed && (
          <Loader2
            aria-hidden="true"
            className="size-3.5 shrink-0 animate-spin"
          />
        )}
        <span>
          {t(
            failed
              ? "connectionFailed"
              : slow
                ? "connectionSlow"
                : "waitingConnection"
          )}
        </span>
      </span>
      {(failed || slow) && onReconnect && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2 text-xs"
          disabled={retrying}
          onClick={async () => {
            if (retryingRef.current) return
            retryingRef.current = true
            setRetrying(true)
            try {
              await onReconnect()
            } finally {
              retryingRef.current = false
              setRetrying(false)
            }
          }}
        >
          {t("reconnect")}
        </Button>
      )}
    </div>
  )
}
