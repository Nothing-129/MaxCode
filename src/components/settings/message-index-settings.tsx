"use client"

import { useEffect, useRef, useState } from "react"
import { Database } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { SettingsSection } from "@/components/shared/settings-section"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { getTransport } from "@/lib/transport"
import { toErrorMessage } from "@/lib/app-error"

type IndexStatus = { enabled: boolean; bytes: number; conversations: number }
type Action = "status" | "enable" | "disable" | "rebuild"

function request(action: Action) {
  return getTransport().call<IndexStatus>("conversation_index", { action })
}

export function MessageIndexSettings() {
  const t = useTranslations("GeneralSettings")
  const [status, setStatus] = useState<IndexStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const epoch = useRef(0)
  const enabled = status?.enabled ?? false

  useEffect(() => {
    if (busy) return
    const token = ++epoch.current
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const update = async () => {
      try {
        const next = await request("status")
        if (disposed || token !== epoch.current) return
        setStatus(next)
        setFailed(false)
        if (next.enabled) timer = setTimeout(update, 5000)
      } catch {
        if (!disposed && token === epoch.current) setFailed(true)
      }
    }
    void update()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [busy])

  async function change(action: Action) {
    if (busy) return
    epoch.current++
    setBusy(true)
    try {
      const next = await request(action)
      setStatus(next)
      setFailed(false)
    } catch (error) {
      toast.error(toErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsSection
      icon={Database}
      title={t("indexTitle")}
      htmlFor="message-index"
      description={t("indexHint")}
      control={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {enabled && status && (
            <span className="text-xs text-muted-foreground tabular-nums">
              {t("indexUsage", {
                count: status.conversations,
                size: (status.bytes / 1048576).toFixed(1),
              })}
            </span>
          )}
          {(enabled || failed) && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void change(failed ? "status" : "rebuild")}
            >
              {t(failed ? "indexRetry" : "indexRebuild")}
            </Button>
          )}
          <Switch
            id="message-index"
            aria-label={t("indexTitle")}
            checked={enabled}
            disabled={busy || !status}
            onCheckedChange={(next) => void change(next ? "enable" : "disable")}
          />
        </div>
      }
    />
  )
}
