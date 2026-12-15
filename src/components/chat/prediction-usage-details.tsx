"use client"

import { useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import { getPredictionUsage, type PredictionUsage } from "@/lib/api"
import { subscribe } from "@/lib/platform"
import { useComposerCostEstimate } from "./composer-cost-estimate"

export function PredictionUsageDetails({
  conversationId,
}: {
  conversationId: number
}) {
  const [rows, setRows] = useState<PredictionUsage[]>([])
  useEffect(() => {
    let version = 0
    let closed = false
    let unsubscribe: (() => void) | undefined
    const load = async () => {
      const request = ++version
      try {
        const usage = await getPredictionUsage(conversationId)
        if (!closed && version === request) setRows(usage)
      } catch {
        // Older servers have no prediction metering endpoint.
      }
    }
    void subscribe<number>("prediction-usage://changed", (id) => {
      if (id === conversationId) void load()
    })
      .then((stop) => {
        if (closed) stop()
        else unsubscribe = stop
      })
      .catch(() => {})
    void load()
    return () => {
      closed = true
      unsubscribe?.()
    }
  }, [conversationId])
  return rows.length ? <PredictionBreakdown rows={rows} /> : null
}

export function PredictionBreakdown({ rows }: { rows: PredictionUsage[] }) {
  const t = useTranslations("Folder.statusBar.tokens")
  const sum = (key: Exclude<keyof PredictionUsage, "model">) =>
    rows.reduce((n, r) => n + r[key], 0)
  const input = sum("input_tokens")
  const cached = sum("cached_input_tokens")
  const output = sum("output_tokens")
  const measured = sum("measured")
  const requests = sum("requests")
  const cost = useComposerCostEstimate(
    rows
      .filter((r) => r.measured > 0)
      .map((r) => ({
        model: r.model.replace(/^ccs-cpa\//, ""),
        usage: {
          input_tokens: r.input_tokens - r.cached_input_tokens,
          cache_read_input_tokens: r.cached_input_tokens,
          cache_creation_input_tokens: 0,
          output_tokens: r.output_tokens,
        },
      }))
  )
  const stats = [
    [t("predictionInput"), input.toLocaleString()],
    [t("output"), output.toLocaleString()],
    [t("cacheRead"), cached.toLocaleString()],
    [
      t("cacheHitRate"),
      input ? ((cached / input) * 100).toFixed(1) + "%" : "--",
    ],
    [t("total"), (input + output).toLocaleString()],
  ]
  return (
    <section
      aria-label={t("predictionTitle")}
      className="mt-3 space-y-2 border-t border-foreground/[0.06] pt-3"
    >
      <h3 className="font-medium">{t("predictionTitle")}</h3>
      <p className="break-all text-[11px] text-muted-foreground">
        {rows.map((r) => r.model).join(" · ")}
      </p>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t("predictionCoverage", { measured, requests })}
      </p>
      {measured > 0 && (
        <dl className="space-y-1.5 text-xs">
          {stats.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex justify-between gap-3 font-medium">
        <span>
          {measured < requests ? t("estimatedPartialCost") : cost.label}
        </span>
        <span className="tabular-nums">{cost.value}</span>
      </div>
      {measured > 0 && (
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {cost.note}
        </p>
      )}
    </section>
  )
}
