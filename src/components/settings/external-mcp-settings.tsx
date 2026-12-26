"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import {
  Bot,
  Check,
  Copy,
  Folder,
  Globe,
  KeyRound,
  Monitor,
  Plug,
  Search,
} from "lucide-react"
import { McpAgentChoices } from "./mcp-agent-choices"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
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
    <div className="flex min-h-9 min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-muted/30 ps-3 pe-0.5">
      <code dir="ltr" className="min-w-0 flex-1 break-all py-1 text-xs">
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
  const [agents, setAgents] = useState<{ value: AgentType; label: string }[]>(
    []
  )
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
            value: id,
            label: names.get(id) ?? id,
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
        className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 hover:bg-interaction-hover"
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
            <span
              className="block wrap-anywhere text-sm font-medium"
              title={label}
            >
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
      id="web-mcp"
      aria-labelledby="web-mcp-title"
      data-settings-panel=""
      className="min-w-0 text-sm"
    >
      <div data-settings-group="">
        <h2
          id="web-mcp-title"
          className="flex items-center gap-2 font-semibold"
        >
          <Plug className="size-4" aria-hidden />
          {t("mcpTitle")}
        </h2>
        <div className="flex min-h-8 items-center gap-3">
          {draft && (
            <Switch
              aria-label={t("mcpEnable")}
              aria-describedby="web-mcp-hint"
              disabled={busy}
              checked={draft.enabled}
              onCheckedChange={(enabled) => change({ enabled })}
            />
          )}
          <p
            id="web-mcp-hint"
            className="text-xs leading-5 text-muted-foreground"
          >
            {t("mcpHint")}
          </p>
        </div>
      </div>
      {draft && (
        <fieldset disabled={busy} className="min-w-0">
          {draft.enabled && (
            <>
              {(!port || localPort || feedback === "saved") && (
                <div data-settings-group="">
                  <h3 className="flex items-center gap-2 font-medium">
                    <Monitor
                      aria-hidden
                      className="size-4 text-muted-foreground"
                    />
                    {t("mcpLocal")}
                  </h3>
                  {port && localPort ? (
                    <CopyValue
                      label={t("mcpLocal")}
                      value={`http://127.0.0.1:${localPort}/mcp`}
                    />
                  ) : !port ? (
                    <p className="text-xs leading-8 text-muted-foreground">
                      {t("mcpStopped")}
                    </p>
                  ) : (
                    <p role="alert" className="text-xs text-destructive">
                      {t("mcpLocal")} · {t("startFailed")}
                    </p>
                  )}
                </div>
              )}
              <div data-settings-group="">
                <h3 className="flex items-center gap-2 font-medium">
                  <Globe aria-hidden className="size-4 text-muted-foreground" />
                  {t("mcpPublicUrl")}
                </h3>
                <div className="space-y-2">
                  <label className="flex min-h-8 items-center gap-3">
                    <Switch
                      disabled={!https || busy}
                      checked={published}
                      onCheckedChange={(v) =>
                        change({ publicOrigin: v ? https : null })
                      }
                    />
                    {t("mcpPublic")}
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
                </div>
              </div>
              <div
                data-settings-group=""
                role="group"
                aria-labelledby="web-mcp-projects"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h3
                    id="web-mcp-projects"
                    className="flex items-center gap-2 font-medium"
                  >
                    <Folder
                      className="size-4 text-muted-foreground"
                      aria-hidden
                    />
                    {t("mcpProjects")}
                  </h3>
                  <span
                    aria-live="polite"
                    className="text-xs tabular-nums text-muted-foreground"
                  >
                    {selection("selectedCount", { count: selected.size })}
                  </span>
                </div>
                {projects.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t("mcpNoProjects")}
                  </p>
                ) : (
                  <div className="@container/projects space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <InputGroup className="min-w-[min(100%,9rem)] flex-1 rounded-lg bg-background">
                        <InputGroupAddon>
                          <Search aria-hidden />
                        </InputGroupAddon>
                        <InputGroupInput
                          type="search"
                          placeholder={t("mcpSearch")}
                          aria-label={t("mcpSearch")}
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                        />
                      </InputGroup>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={!matches.length}
                        onClick={toggleMatches}
                        className="ms-auto text-xs"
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
                    <div className="grid max-h-80 grid-cols-1 gap-x-4 overflow-y-auto @lg/projects:max-h-56 @lg/projects:grid-cols-2">
                      {matches.map((folder) =>
                        projectRow(
                          folder.path,
                          formatFolderLabelWithAlias(folder)
                        )
                      )}
                      {!matches.length && (
                        <p
                          role="status"
                          className="col-span-full p-4 text-center text-xs text-muted-foreground"
                        >
                          {search("noResults")}
                        </p>
                      )}
                    </div>
                  </div>
                )}
                {otherGrants.length > 0 && (
                  <details className="text-xs">
                    <summary className="cursor-pointer py-1 text-muted-foreground">
                      {t("mcpOtherGrants")} ({otherGrants.length})
                    </summary>
                    <div className="mt-2 max-h-40 overflow-y-auto">
                      {otherGrants.map((path) => projectRow(path))}
                    </div>
                  </details>
                )}
              </div>
              <div
                data-settings-group=""
                role="group"
                aria-labelledby="web-mcp-agents"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h3
                    id="web-mcp-agents"
                    className="flex items-center gap-2 font-medium"
                  >
                    <Bot className="size-4 text-muted-foreground" aria-hidden />
                    {t("mcpAgents")}
                  </h3>
                  <span
                    aria-live="polite"
                    className="text-xs tabular-nums text-muted-foreground"
                  >
                    {selection("selectedCount", { count: draft.agents.length })}
                  </span>
                </div>
                <McpAgentChoices
                  options={agents}
                  isSelected={(id) => draft.agents.includes(id)}
                  onChange={(id) =>
                    change({ agents: toggle(draft.agents, id) })
                  }
                />
                <label className="flex cursor-pointer items-center gap-2.5 border-t border-border/60 px-2 pt-4 leading-5">
                  <Checkbox
                    checked={draft.readHistory}
                    onCheckedChange={(v) => change({ readHistory: v === true })}
                  />
                  {t("mcpHistory")}
                </label>
              </div>
              <div data-settings-group="">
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
                <p className="text-xs leading-6 text-muted-foreground">
                  {t("mcpTokenHint")}
                </p>
                {hasToken && (
                  <label className="flex cursor-pointer items-center gap-2.5 px-2 leading-5">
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
          <div data-settings-group="">
            <div className="flex flex-wrap items-center gap-3 @min-[46rem]:col-start-2">
              <Button
                type="button"
                disabled={busy || incomplete}
                onClick={save}
              >
                {t("mcpSave")}
              </Button>
              {incomplete && (
                <p role="status" className="text-xs text-muted-foreground">
                  {t("mcpRequired")}
                </p>
              )}
              {feedback === "saved" && (
                <span role="status" className="text-xs text-muted-foreground">
                  {t("publicShareSaved")}
                </span>
              )}
            </div>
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
