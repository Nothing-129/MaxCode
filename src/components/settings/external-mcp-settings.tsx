"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { Check, ChevronDown, Copy } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { useCopiedFlag } from "@/hooks/use-copied-flag"
import {
  acpListEnabledAgents,
  getExternalMcp,
  listAllFolderDetails,
  updateExternalMcp,
  type ExternalMcpConfig,
} from "@/lib/api"
import type { AgentType } from "@/lib/types"
import { copyTextToClipboard } from "@/lib/utils"

function CopyValue({
  label,
  value,
  secret = false,
}: {
  label: string
  value: string
  secret?: boolean
}) {
  const t = useTranslations("WebServiceSettings")
  const [copied, mark] = useCopiedFlag()
  return (
    <div className="space-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center gap-2 rounded-md border bg-muted/30 ps-2">
        <code className="min-w-0 flex-1 break-all text-xs">
          {secret ? "••••••••••••••••" : value}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("copy") + " " + label}
          onClick={async () => {
            if (await copyTextToClipboard(value)) mark()
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
    </div>
  )
}

function toggle<T>(values: T[], value: T) {
  return values.includes(value)
    ? values.filter((v) => v !== value)
    : [...values, value]
}

export function ExternalMcpSettings({
  savedOrigin,
  port,
}: {
  savedOrigin: string | null
  port: number | null
}) {
  const t = useTranslations("WebServiceSettings")
  const [localPort, setLocalPort] = useState<number | null>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<ExternalMcpConfig | null>(null)
  const [projects, setProjects] = useState<string[]>([])
  const [agents, setAgents] = useState<{ id: AgentType; name: string }[]>([])
  const [secret, setSecret] = useState("")
  const [hasToken, setHasToken] = useState(false)
  const [reset, setReset] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<"saved" | "failed" | null>(null)
  const https = savedOrigin?.startsWith("https://") ? savedOrigin : null
  const published = Boolean(https && draft?.publicOrigin === https)
  const incomplete =
    draft?.enabled && (!draft.projects.length || !draft.agents.length)
  // Web start/stop can change the loopback address while this panel is open.
  const lastPort = useRef(port)
  const loaded = draft !== null
  useEffect(() => {
    const changed = lastPort.current !== port
    lastPort.current = port
    if (!changed || !port || !loaded) return
    let active = true
    getExternalMcp()
      .then((settings) => {
        if (active) setLocalPort(settings.localPort)
      })
      .catch(() => {
        if (active) setLocalPort(null)
      })
    return () => {
      active = false
    }
  }, [port, loaded])
  async function expand() {
    setOpen(!open)
    if (open || draft || busy) return
    setBusy(true)
    setFeedback(null)
    try {
      const [settings, folders, catalog] = await Promise.all([
        getExternalMcp(),
        listAllFolderDetails(),
        acpListEnabledAgents(),
      ])
      const { config } = settings
      setProjects([
        ...new Set([...config.projects, ...folders.map((f) => f.path)]),
      ])
      const names = new Map(catalog.map((a) => [a.agent_type, a.name]))
      setAgents(
        [...new Set([...config.agents, ...names.keys()])].map((id) => ({
          id,
          name: names.get(id) ?? id,
        }))
      )
      setDraft(config)
      setHasToken(settings.hasToken)
      setLocalPort(settings.localPort)
    } catch {
      setFeedback("failed")
    } finally {
      setBusy(false)
    }
  }
  function change(patch: Partial<ExternalMcpConfig>) {
    if (draft) setDraft({ ...draft, ...patch })
    setFeedback(null)
  }
  async function save() {
    if (!draft || busy || incomplete) return
    setBusy(true)
    setFeedback(null)
    try {
      const saved = await updateExternalMcp(
        { ...draft, publicOrigin: draft.enabled && published ? https : null },
        reset && draft.enabled
      )
      setDraft(saved.config)
      setHasToken(saved.hasToken)
      setLocalPort(saved.localPort)
      if (saved.token) setSecret(saved.token)
      if (!saved.config.enabled) setSecret("")
      setReset(false)
      setFeedback("saved")
    } catch {
      setFeedback("failed")
    } finally {
      setBusy(false)
    }
  }
  return (
    <section data-settings-panel="" id="web-mcp" className="space-y-3 text-sm">
      <button
        type="button"
        aria-expanded={open}
        onClick={expand}
        className="flex w-full items-center justify-between gap-2 text-start font-medium"
      >
        {t("mcpTitle")}
        <ChevronDown className={open ? "size-4 rotate-180" : "size-4"} />
      </button>
      {open && (
        <>
          <p className="text-xs text-muted-foreground">{t("mcpHint")}</p>
          {draft && (
            <fieldset disabled={busy} className="min-w-0 space-y-4">
              <label className="flex items-center justify-between gap-3">
                {t("mcpEnable")}
                <Switch
                  checked={draft.enabled}
                  onCheckedChange={(enabled) => change({ enabled })}
                />
              </label>
              {draft.enabled && (
                <>
                  {port && localPort ? (
                    <CopyValue
                      label={t("mcpLocal")}
                      value={`http://127.0.0.1:${localPort}/mcp`}
                    />
                  ) : !port ? (
                    <p className="text-xs text-muted-foreground">
                      {t("mcpStopped")}
                    </p>
                  ) : feedback === "saved" ? (
                    <p role="alert" className="text-xs text-destructive">
                      {t("mcpLocal")} · {t("startFailed")}
                    </p>
                  ) : null}
                  <label className="flex items-center justify-between gap-3">
                    {t("mcpPublic")}
                    <Switch
                      disabled={!https || busy}
                      checked={published}
                      onCheckedChange={(v) =>
                        change({ publicOrigin: v ? https : null })
                      }
                    />
                  </label>
                  {https ? (
                    <CopyValue
                      label={t("mcpPublicUrl")}
                      value={https + "/mcp"}
                    />
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {t("mcpHttps")}
                    </p>
                  )}
                  <fieldset className="space-y-2">
                    <legend className="font-medium">{t("mcpProjects")}</legend>
                    <div className="max-h-48 space-y-1 overflow-y-auto">
                      {projects.map((path) => (
                        <label
                          key={path}
                          className="flex items-center gap-2 py-1 text-xs"
                        >
                          <Checkbox
                            checked={draft.projects.includes(path)}
                            onCheckedChange={() =>
                              change({ projects: toggle(draft.projects, path) })
                            }
                          />
                          <span className="break-all">{path}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset className="space-y-2">
                    <legend className="font-medium">{t("mcpAgents")}</legend>
                    <div className="flex flex-wrap gap-x-5 gap-y-2">
                      {agents.map(({ id, name }) => (
                        <label className="flex items-center gap-2" key={id}>
                          <Checkbox
                            checked={draft.agents.includes(id)}
                            onCheckedChange={() =>
                              change({ agents: toggle(draft.agents, id) })
                            }
                          />
                          {name}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  {incomplete && (
                    <p className="text-xs text-muted-foreground">
                      {t("mcpRequired")}
                    </p>
                  )}
                  <label className="flex items-center gap-2">
                    <Checkbox
                      checked={draft.readHistory}
                      onCheckedChange={(v) =>
                        change({ readHistory: v === true })
                      }
                    />
                    {t("mcpHistory")}
                  </label>
                  {hasToken && (
                    <label className="flex items-center gap-2">
                      <Checkbox
                        checked={reset}
                        onCheckedChange={(v) => {
                          setReset(v === true)
                          setFeedback(null)
                        }}
                      />
                      {t("mcpReset")}
                    </label>
                  )}
                  {secret && (
                    <CopyValue value={secret} label="MCP Token" secret />
                  )}
                  <p className="text-xs text-muted-foreground">
                    {t("mcpTokenHint")}
                  </p>
                </>
              )}
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  disabled={busy || incomplete}
                  onClick={save}
                >
                  {t("mcpSave")}
                </Button>
                {feedback === "saved" && (
                  <span role="status" className="text-xs text-muted-foreground">
                    {t("publicShareSaved")}
                  </span>
                )}
              </div>
            </fieldset>
          )}
          {busy && <p role="status">{t("processing")}</p>}
          {feedback === "failed" && (
            <p role="alert" className="text-destructive">
              {t("mcpError")}
            </p>
          )}
        </>
      )}
    </section>
  )
}
