"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import {
  Check,
  Copy,
  Folder,
  Globe,
  KeyRound,
  Monitor,
  Plug,
  Search,
} from "lucide-react"
import { AgentIcon } from "@/components/agent-icon"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { useCopiedFlag } from "@/hooks/use-copied-flag"
import {
  acpListEnabledAgents,
  getExternalMcp,
  listOpenFolderDetails,
  updateExternalMcp,
  type ExternalMcpConfig,
} from "@/lib/api"
import {
  excludeChatFolders,
  filterTopLevelFolders,
  formatFolderLabelWithAlias,
} from "@/lib/folder-display"
import type { AgentType, FolderDetail } from "@/lib/types"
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
    <div className="flex min-w-0 items-center gap-2 rounded-md border bg-background ps-3">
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
  const [query, setQuery] = useState("")
  const [attempt, retry] = useState(0)
  const selection = useTranslations("ImportSessions")
  const retryText = useTranslations("SystemSettings")
  const search = useTranslations("Folder.search")
  const [draft, setDraft] = useState<ExternalMcpConfig | null>(null)
  const [projects, setProjects] = useState<FolderDetail[]>([])
  const [otherGrants, setOtherGrants] = useState<string[]>([])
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
  useEffect(() => {
    let active = true
    async function load() {
      try {
        const [settings, folders, catalog] = await Promise.all([
          getExternalMcp(),
          listOpenFolderDetails(),
          acpListEnabledAgents(),
        ])
        if (!active) return
        const { config } = settings
        const visible = excludeChatFolders(filterTopLevelFolders(folders))
        const paths = new Set(visible.map((folder) => folder.path))
        setProjects(visible)
        setOtherGrants(config.projects.filter((path) => !paths.has(path)))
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
        if (active) setFeedback("failed")
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [attempt])
  const term = query.trim().toLowerCase()
  const matches = projects.filter((f) =>
    [f.name, f.alias, f.path].some((v) => v?.toLowerCase().includes(term))
  )
  const selected = new Set(draft?.projects)
  const allMatched =
    matches.length > 0 && matches.every((f) => selected.has(f.path))
  function toggleMatches() {
    const next = new Set(selected)
    for (const { path } of matches) {
      if (allMatched) next.delete(path)
      else next.add(path)
    }
    change({ projects: [...next] })
  }
  function change(patch: Partial<ExternalMcpConfig>) {
    if (draft) setDraft({ ...draft, ...patch })
    setFeedback(null)
  }
  function projectRow(path: string, label?: string) {
    if (!draft) return null
    return (
      <label
        key={path}
        className="flex min-w-0 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/50 has-[[aria-checked=true]]:bg-accent/40"
      >
        <Checkbox
          checked={selected.has(path)}
          onCheckedChange={() =>
            change({ projects: toggle(draft.projects, path) })
          }
        />
        {label && (
          <Folder
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
        )}
        <span className="min-w-0 flex-1">
          {label && (
            <span className="block break-words text-sm font-medium">
              {label}
            </span>
          )}
          <span
            className="block truncate text-xs text-muted-foreground"
            dir="ltr"
            title={path}
          >
            {path}
          </span>
        </span>
      </label>
    )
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
      setOtherGrants((paths) =>
        paths.filter((path) => saved.config.projects.includes(path))
      )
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
    <section
      data-settings-panel=""
      id="web-mcp"
      className="min-w-0 space-y-4 text-sm"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <Plug className="size-4" aria-hidden />
          {t("mcpTitle")}
        </h2>
        {draft && (
          <Switch
            aria-label={t("mcpEnable")}
            disabled={busy}
            checked={draft.enabled}
            onCheckedChange={(enabled) => change({ enabled })}
          />
        )}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t("mcpHint")}
      </p>
      {draft && (
        <fieldset disabled={busy} className="min-w-0 space-y-5">
          {draft.enabled && (
            <>
              <div className="space-y-3 border-t pt-4">
                {port && localPort ? (
                  <div className="space-y-2">
                    <span className="flex items-center gap-2">
                      <Monitor
                        aria-hidden
                        className="size-4 text-muted-foreground"
                      />
                      {t("mcpLocal")}
                    </span>
                    <CopyValue
                      label={t("mcpLocal")}
                      value={`http://127.0.0.1:${localPort}/mcp`}
                    />
                  </div>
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
                  <span className="flex items-center gap-2">
                    <Globe
                      aria-hidden
                      className="size-4 text-muted-foreground"
                    />
                    {t("mcpPublic")}
                  </span>
                  <Switch
                    disabled={!https || busy}
                    checked={published}
                    onCheckedChange={(v) =>
                      change({ publicOrigin: v ? https : null })
                    }
                  />
                </label>
                {https ? (
                  <CopyValue label={t("mcpPublicUrl")} value={https + "/mcp"} />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t("mcpHttps")}
                  </p>
                )}
              </div>
              <fieldset className="min-w-0 space-y-2">
                <legend className="w-full">
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{t("mcpProjects")}</span>
                    <span
                      aria-live="polite"
                      className="text-xs text-muted-foreground"
                    >
                      {selection("selectedCount", { count: selected.size })}
                    </span>
                  </span>
                </legend>
                {projects.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t("mcpNoProjects")}
                  </p>
                ) : (
                  <div className="overflow-hidden rounded-lg border bg-background">
                    <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
                      <label className="flex min-w-0 flex-[1_1_10rem] items-center gap-2">
                        <Search
                          aria-hidden
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                        <input
                          type="search"
                          className="min-w-0 flex-1 rounded-sm bg-transparent text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
                          placeholder={t("mcpSearch")}
                          aria-label={t("mcpSearch")}
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                        />
                      </label>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={!matches.length}
                        onClick={toggleMatches}
                        className="ms-auto h-6 px-2 text-xs"
                      >
                        {allMatched
                          ? selection("clearSelection")
                          : selection("selectAll")}
                        {term && (
                          <span className="tabular-nums">
                            ({matches.length})
                          </span>
                        )}
                      </Button>
                    </div>
                    <div className="max-h-56 divide-y divide-border/60 overflow-y-auto">
                      {matches.map((folder) =>
                        projectRow(
                          folder.path,
                          formatFolderLabelWithAlias(folder)
                        )
                      )}
                      {!matches.length && (
                        <p className="p-4 text-center text-xs text-muted-foreground">
                          {search("noResults")}
                        </p>
                      )}
                    </div>
                  </div>
                )}
                {otherGrants.length > 0 && (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-muted-foreground">
                      {t("mcpOtherGrants")} ({otherGrants.length})
                    </summary>
                    <div className="mt-2 max-h-40 overflow-y-auto">
                      {otherGrants.map((path) => projectRow(path))}
                    </div>
                  </details>
                )}
              </fieldset>
              <fieldset className="min-w-0 space-y-2">
                <legend className="font-medium">{t("mcpAgents")}</legend>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2">
                  {agents.map(({ id, name }) => (
                    <label
                      className="flex min-w-0 cursor-pointer items-center gap-2 rounded-lg border bg-background px-3 py-2.5 hover:bg-muted/50 has-[[aria-checked=true]]:border-foreground/40 has-[[aria-checked=true]]:bg-accent/40"
                      key={id}
                    >
                      <span aria-hidden>
                        <AgentIcon agentType={id} className="size-5" />
                      </span>
                      <span className="min-w-0 flex-1 break-words text-xs font-medium">
                        {name}
                      </span>
                      <Checkbox
                        aria-label={name}
                        checked={draft.agents.includes(id)}
                        onCheckedChange={() =>
                          change({ agents: toggle(draft.agents, id) })
                        }
                      />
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
                  onCheckedChange={(v) => change({ readHistory: v === true })}
                />
                {t("mcpHistory")}
              </label>
              <div className="space-y-2 border-t pt-4">
                <h3 className="flex items-center gap-2 font-medium">
                  <KeyRound
                    className="size-4 text-muted-foreground"
                    aria-hidden
                  />
                  MCP Token
                </h3>
                {secret && (
                  <CopyValue value={secret} label="MCP Token" secret />
                )}
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("mcpTokenHint")}
                </p>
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
              </div>
            </>
          )}
          <div className="flex flex-wrap items-center gap-3 border-t pt-4">
            <Button type="button" disabled={busy || incomplete} onClick={save}>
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
      {(busy || (!draft && !feedback)) && (
        <p role="status">{t("processing")}</p>
      )}
      {feedback === "failed" && (
        <div role="alert" className="flex items-center gap-2 text-destructive">
          {t("mcpError")}
          {!draft && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setFeedback(null)
                retry((n) => n + 1)
              }}
            >
              {retryText("retry")}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
