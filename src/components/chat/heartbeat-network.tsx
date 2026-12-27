"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import { isElectron } from "@/lib/electron"
import { activeReadTransport } from "@/lib/transport"
import {
  directReadStatus,
  subscribeDirectReads,
} from "@/lib/transport/direct-reads"
import { measurePath, type ProbeResult } from "@/lib/transport/network-probe"
import type { WebTransport } from "@/lib/transport/web-transport"

export function HeartbeatNetwork() {
  const transport = activeReadTransport()
  if (!transport || isElectron() || window.location.protocol !== "https:")
    return null
  return <NetworkDetails transport={transport} />
}

type Path = "P2P" | "HTTPS"
type Results = Partial<Record<Path, ProbeResult | "failed" | "running">>
function NetworkDetails({ transport }: { transport: WebTransport }) {
  const t = useTranslations("Folder.statusBar.connection")
  const direct = transport.direct
  const stats = useSyncExternalStore(subscribeDirectReads, direct.snapshot)
  useSyncExternalStore(subscribeDirectReads, directReadStatus)
  const connecting = direct.connecting
  const [results, setResults] = useState<Results>({})
  const controller = useRef<AbortController | null>(null)
  const ready = !!direct.activeChannel
  const route = direct.selectedPath
  const pathLabel =
    route === "lan" || route === "wan" ? t(route) : "HTTPS + P2P"
  const [testedPath, setTestedPath] = useState("P2P")
  const running = Object.values(results).includes("running")
  const upload = stats.upload
  const total = stats.directBytes + stats.httpBytes
  const bytes = (n: number) =>
    n >= 1048576
      ? `${(n / 1048576).toFixed(2)} MiB`
      : `${(n / 1024).toFixed(1)} KiB`
  useEffect(
    () => () => {
      controller.current?.abort()
      controller.current = null
    },
    []
  )
  async function test() {
    if (controller.current) return
    const run = new AbortController()
    controller.current = run
    setTestedPath(route === "unknown" ? "P2P" : pathLabel)
    const paths: Path[] = ready ? ["P2P", "HTTPS"] : ["HTTPS"]
    setResults({})
    for (const path of paths) {
      setResults((prev) => ({ ...prev, [path]: "running" }))
      try {
        const result = await measurePath(
          path === "P2P" ? direct : null,
          run.signal
        )
        if (run.signal.aborted) return
        setResults((prev) => ({ ...prev, [path]: result }))
      } catch {
        if (run.signal.aborted) return
        setResults((prev) => ({ ...prev, [path]: "failed" }))
      }
    }
    controller.current = null
  }
  return (
    <section className="space-y-2 border-t pt-2 text-xs tabular-nums">
      <div className="flex items-center justify-between gap-2">
        <strong className="font-medium">{t("network")}</strong>
        <span
          className={
            ready
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-muted-foreground"
          }
        >
          {ready ? pathLabel : connecting ? "HTTPS → P2P…" : "HTTPS"}
        </span>
      </div>
      <div className="space-y-1 rounded-lg bg-muted/50 p-2">
        <div className="flex justify-between gap-1 text-2xs text-muted-foreground">
          <span>{t("reads")}</span>
          <span>
            {total
              ? `${((100 * stats.directBytes) / total).toFixed(1)}% P2P`
              : "—"}
          </span>
        </div>
        {(
          [
            ["P2P", stats.directCount, stats.directBytes],
            ["HTTPS", stats.httpCount, stats.httpBytes],
          ] as const
        ).map(([name, count, size]) => (
          <div key={name} className="flex justify-between gap-1">
            <span>
              {name} × {count}
            </span>
            <span>{bytes(size)}</span>
          </div>
        ))}
        {stats.lastFallback && (
          <p className="text-2xs text-muted-foreground">
            {t("fallback")} × {stats.fallbackCount} · {t(stats.lastFallback)}
          </p>
        )}
      </div>
      {upload && (
        <div className="space-y-1 text-2xs">
          <div className="flex flex-wrap justify-between gap-1">
            <span>
              {t("lastUpload")} ·{" "}
              {upload.direct
                ? upload.route === "unknown"
                  ? "P2P"
                  : t(upload.route)
                : "HTTPS"}
            </span>
            <span>
              {bytes(upload.bytes)} · {(upload.elapsed / 1000).toFixed(1)} s
            </span>
          </div>
          {upload.direct &&
            upload.elapsed > 0 &&
            upload.firstCreditMs != null && (
              <details className="text-muted-foreground">
                <summary className="cursor-pointer py-1.5 text-foreground">
                  {((upload.bytes * 8) / upload.elapsed / 1000).toFixed(2)} Mbps
                  ·{" "}
                  {upload.parallel === "used"
                    ? t("uploadParallel")
                    : upload.parallel === "retired"
                      ? t("uploadRetired")
                      : t("uploadSingle")}
                </summary>
                <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-2">
                  <dt>{t("uploadWait")}</dt>
                  <dd className="text-end">
                    {Math.round(upload.firstCreditMs)} ms
                  </dd>
                  {upload.prepareMs != null && (
                    <>
                      <dt>{t("uploadPrepare")}</dt>
                      <dd className="text-end">
                        {Math.round(upload.prepareMs)} ms
                      </dd>
                    </>
                  )}
                  {upload.processingMs != null && (
                    <>
                      <dt>{t("uploadServer")}</dt>
                      <dd className="text-end">{upload.processingMs} ms</dd>
                    </>
                  )}
                  {upload.udpSent != null && upload.udpReceived != null && (
                    <>
                      <dt>{t("uploadPackets")}</dt>
                      <dd className="text-end" dir="ltr">
                        {upload.udpSent} / {upload.udpReceived}
                      </dd>
                    </>
                  )}
                </dl>
              </details>
            )}
          {!upload.direct && upload.code && (
            <p className="text-muted-foreground">
              {upload.reason && `${t(upload.reason)} · `}
              {upload.code}
              {upload.confirmed > 0 &&
                ` · ${t("confirmed", { size: bytes(upload.confirmed) })}`}
            </p>
          )}
        </div>
      )}
      <div aria-live="polite" className="space-y-1">
        {(Object.entries(results) as [Path, NonNullable<Results[Path]>][]).map(
          ([path, value]) => (
            <div key={path} className="text-2xs">
              <b>{path === "P2P" ? testedPath : path}</b> ·{" "}
              {value === "running"
                ? t("testing")
                : value === "failed"
                  ? t("probeFailed")
                  : `${value.latency} ms · ↓ ${value.down.toFixed(1)} ↑ ${value.up.toFixed(1)} Mbps`}
            </div>
          )
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="grow"
          disabled={running}
          onClick={() => void test()}
        >
          {t("speedTest")} · {ready ? 4 : 2} MiB
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="grow"
          disabled={running || connecting}
          onClick={() => {
            setResults({})
            transport.reconnectDirect()
          }}
        >
          {t("retryDirect")}
        </Button>
      </div>
    </section>
  )
}
