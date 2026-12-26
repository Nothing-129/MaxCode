"use client"

import { SettingsPageHeader } from "./settings-page-header"
import { SettingsHelp } from "@/components/shared/settings-help"
import { McpAgentChoices } from "./mcp-agent-choices"
import { SettingsError } from "@/components/shared/settings-section"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Globe,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  TerminalSquare,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useImeGuard } from "@/hooks/use-ime-guard"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { BrowserLink } from "@/components/ui/browser-link"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import {
  mcpGetMarketplaceServerDetail,
  mcpInstallFromMarketplace,
  mcpListMarketplaces,
  mcpRemoveServer,
  mcpScanLocal,
  mcpSearchMarketplace,
  mcpUpsertLocalServer,
} from "@/lib/api"
import { toLocalizedErrorMessage } from "@/lib/app-error"
import { MAINTAINED_AGENT_TYPES } from "@/lib/maintained-agents"
import { AGENT_LABELS } from "@/lib/types"
import { normalizeMcpType } from "@/lib/mcp-types"
import { cn } from "@/lib/utils"
import type {
  LocalMcpServer,
  LocalMcpSourceWarning,
  McpAppType,
  McpMarketplaceItem,
  McpMarketplaceInstallOption,
  McpMarketplaceProvider,
  McpMarketplaceServerDetail,
} from "@/lib/types"

type LeftTab = "local" | "market"

type LocalSelection = { kind: "local"; id: string } | { kind: "draft" } | null

const DEFAULT_DRAFT_SPEC = JSON.stringify(
  {
    type: "stdio",
    command: "",
    args: [],
  },
  null,
  2
)

type McpTranslator = (
  key: string,
  values?: Record<string, string | number>
) => string

// Pi only reads MCP via a third-party extension. Keep existing assignments
// for it and other scan-only targets when editing a shared server.
const APP_OPTIONS: { value: McpAppType; label: string }[] =
  MAINTAINED_AGENT_TYPES.filter((value) => value !== "pi").map((value) => ({
    value,
    label: value === "codex" ? "Codex CLI" : AGENT_LABELS[value],
  }))

const SCAN_ONLY_APP_LABELS: Partial<Record<McpAppType, string>> = {
  open_claw: "OpenClaw",
  pi: "pi",
}

function appLabel(app: McpAppType): string {
  return (
    APP_OPTIONS.find((option) => option.value === app)?.label ??
    SCAN_ONLY_APP_LABELS[app] ??
    AGENT_LABELS[app] ??
    app
  )
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function readString(spec: Record<string, unknown>, key: string): string | null {
  const raw = spec[key]
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  return trimmed ? trimmed : null
}

function specSummary(spec: Record<string, unknown>, t: McpTranslator): string {
  const typ = readString(spec, "type") ?? "stdio"

  if (typ === "stdio") {
    const command = readString(spec, "command") ?? t("summary.missingCommand")
    const rawArgs = spec.args
    const args = Array.isArray(rawArgs)
      ? rawArgs
          .map((item) => (typeof item === "string" ? item.trim() : ""))
          .filter(Boolean)
      : []
    return args.length > 0 ? `${command} ${args.join(" ")}` : command
  }

  return readString(spec, "url") ?? t("summary.missingUrl")
}

function protocolBadgeLabel(protocol: string, t: McpTranslator): string {
  const canonical = normalizeMcpType(protocol)
  if (canonical === "stdio") return t("protocol.stdio")
  if (canonical === "sse") return "SSE"
  if (canonical === "http") return "HTTP"
  return protocol
}

function installOptionLabel(
  option: McpMarketplaceInstallOption,
  t: McpTranslator
) {
  const protocol = protocolBadgeLabel(option.protocol, t)
  return !option.label || option.label.toLowerCase() === protocol.toLowerCase()
    ? protocol
    : `${protocol} · ${option.label}`
}

function defaultParamDraft(
  option: McpMarketplaceInstallOption | null
): Record<string, string> {
  if (!option) return {}
  const draft: Record<string, string> = {}
  for (const field of option.parameters) {
    if (field.default_value === null || field.default_value === undefined)
      continue
    if (typeof field.default_value === "string") {
      draft[field.key] = field.default_value
      continue
    }
    if (
      typeof field.default_value === "number" ||
      typeof field.default_value === "boolean"
    ) {
      draft[field.key] = String(field.default_value)
      continue
    }
    draft[field.key] = JSON.stringify(field.default_value)
  }
  return draft
}

function parseParameterValues(
  option: McpMarketplaceInstallOption | null,
  draft: Record<string, string>,
  t: McpTranslator
): { values: Record<string, unknown>; error: string | null } {
  if (!option) return { values: {}, error: t("errors.selectInstallProtocol") }

  const values: Record<string, unknown> = {}
  for (const field of option.parameters) {
    const raw = (draft[field.key] ?? "").trim()

    if (!raw) {
      if (field.required && field.default_value == null) {
        return {
          values: {},
          error: t("errors.fieldRequired", { field: field.label }),
        }
      }
      continue
    }

    if (field.kind === "boolean") {
      if (raw !== "true" && raw !== "false") {
        return {
          values: {},
          error: t("errors.fieldNeedsBoolean", { field: field.label }),
        }
      }
      values[field.key] = raw === "true"
      continue
    }

    if (field.kind === "number") {
      const next = Number(raw)
      if (!Number.isFinite(next)) {
        return {
          values: {},
          error: t("errors.fieldNeedsNumber", { field: field.label }),
        }
      }
      values[field.key] = next
      continue
    }

    if (field.kind === "integer") {
      const next = Number(raw)
      if (!Number.isInteger(next)) {
        return {
          values: {},
          error: t("errors.fieldNeedsInteger", { field: field.label }),
        }
      }
      values[field.key] = next
      continue
    }

    if (field.kind === "json") {
      try {
        values[field.key] = JSON.parse(raw)
      } catch (err) {
        const message = toLocalizedErrorMessage(err, t)
        return {
          values: {},
          error: t("errors.fieldInvalidJson", {
            field: field.label,
            message,
          }),
        }
      }
      continue
    }

    if (field.enum_values.length > 0 && !field.enum_values.includes(raw)) {
      return {
        values: {},
        error: t("errors.fieldOutOfRange", { field: field.label }),
      }
    }

    values[field.key] = raw
  }

  return { values, error: null }
}

function normalizeApps(apps: McpAppType[]): McpAppType[] {
  return [...new Set(apps)]
}

function appsToDraft(apps: McpAppType[]): Record<McpAppType, boolean> {
  const appSet = new Set(apps)
  return {
    claude_code: appSet.has("claude_code"),
    codex: appSet.has("codex"),
    gemini: appSet.has("gemini"),
    open_claw: appSet.has("open_claw"),
    open_code: appSet.has("open_code"),
    cline: appSet.has("cline"),
    hermes: appSet.has("hermes"),
    code_buddy: appSet.has("code_buddy"),
    kimi_code: appSet.has("kimi_code"),
    grok: appSet.has("grok"),
    cursor: appSet.has("cursor"),
    deepseek: appSet.has("deepseek"),
    qoder: appSet.has("qoder"),
    antigravity: appSet.has("antigravity"),
    zcode: appSet.has("zcode"),
    pi: appSet.has("pi"),
  }
}

function selectedAppsFromDraft(
  draft: Record<McpAppType, boolean>
): McpAppType[] {
  return APP_OPTIONS.filter((item) => draft[item.value]).map(
    (item) => item.value
  )
}

function detectEnvOnRemote(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return false
  }
  if (!isObject(parsed)) return false

  const rawType = typeof parsed.type === "string" ? parsed.type : ""
  const canonical = normalizeMcpType(rawType)
  if (canonical !== "http" && canonical !== "sse") return false

  const env = parsed.env
  if (!isObject(env)) return false
  return Object.keys(env).length > 0
}

function parseJsonObject(
  text: string,
  name: string,
  t: McpTranslator
): Record<string, unknown> {
  const trimmed = text.trim()
  if (!trimmed) {
    throw new Error(t("errors.jsonEmpty", { name }))
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (err) {
    const message = toLocalizedErrorMessage(err, t)
    throw new Error(t("errors.jsonInvalid", { name, message }))
  }

  if (!isObject(parsed)) {
    throw new Error(t("errors.jsonMustBeObject", { name }))
  }

  return parsed
}

type AppDraft = Record<McpAppType, boolean>

function McpAppPicker({
  title,
  draft,
  setDraft,
}: {
  title: string
  draft: AppDraft
  setDraft: React.Dispatch<React.SetStateAction<AppDraft>>
}) {
  const selection = useTranslations("ImportSessions")
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="w-full">
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium">{title}</span>
          <span
            aria-live="polite"
            className="text-xs tabular-nums text-muted-foreground"
          >
            {selection("selectedCount", {
              count: selectedAppsFromDraft(draft).length,
            })}
          </span>
        </span>
      </legend>
      <McpAgentChoices
        options={APP_OPTIONS}
        isSelected={(id) => draft[id]}
        onChange={(id, checked) =>
          setDraft((prev) => ({ ...prev, [id]: checked }))
        }
      />
    </fieldset>
  )
}

function LocalMcpFields({
  apps,
  setApps,
  spec,
  setSpec,
  scanDegraded,
}: {
  apps: AppDraft
  setApps: React.Dispatch<React.SetStateAction<AppDraft>>
  spec: string
  setSpec: (value: string) => void
  scanDegraded: boolean
}) {
  const t = useTranslations("McpSettings")
  return (
    <>
      <McpAppPicker
        title={t("local.enabledApps")}
        draft={apps}
        setDraft={setApps}
      />
      <div className="flex flex-1 flex-col gap-2 border-t border-border/70 pt-4">
        <div className="settings-help-heading flex items-center gap-1">
          <label htmlFor="mcp-local-spec" className="text-sm font-medium">
            {t("local.configJson")}
          </label>
          <SettingsHelp label={t("local.configJson")}>
            {t("local.typeHint")}
          </SettingsHelp>
        </div>
        <Textarea
          id="mcp-local-spec"
          dir="ltr"
          spellCheck={false}
          value={spec}
          onChange={(event) => setSpec(event.target.value)}
          className="field-sizing-fixed min-h-48 flex-auto resize-y font-mono text-xs leading-6 @md/detail:min-h-64"
        />
      </div>
      {detectEnvOnRemote(spec) && (
        <div
          role="alert"
          className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
        >
          {t("local.envOnRemoteWarning")}
        </div>
      )}
      {scanDegraded && (
        <div
          role="alert"
          className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
        >
          {t("local.saveBlockedByUnreadableSource")}
        </div>
      )}
    </>
  )
}

export function McpSettings() {
  const t = useTranslations("McpSettings")
  const tShell = useTranslations("SettingsShell")
  const search = useTranslations("Folder.search")
  const ime = useImeGuard()
  const mcpT = useMemo(() => t as unknown as McpTranslator, [t])
  const [loading, setLoading] = useState(true)
  const [loadingError, setLoadingError] = useState<string | null>(null)

  const [leftTab, setLeftTab] = useState<LeftTab>("local")
  const [selection, setSelection] = useState<LocalSelection>(null)
  const [marketId, setMarketId] = useState<string | null>(null)

  const [installedServers, setInstalledServers] = useState<LocalMcpServer[]>([])
  const [sourceWarnings, setSourceWarnings] = useState<LocalMcpSourceWarning[]>(
    []
  )
  const [localFilter, setLocalFilter] = useState("")

  const [providers, setProviders] = useState<McpMarketplaceProvider[]>([])
  const [selectedProvider, setSelectedProvider] = useState("")
  const [marketQuery, setMarketQuery] = useState("")
  const marketQueryRef = useRef("")
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searchResults, setSearchResults] = useState<McpMarketplaceItem[]>([])

  const [marketDetail, setMarketDetail] =
    useState<McpMarketplaceServerDetail | null>(null)
  const [marketDetailLoading, setMarketDetailLoading] = useState(false)
  const [marketDetailError, setMarketDetailError] = useState<string | null>(
    null
  )
  const [marketSpecText, setMarketSpecText] = useState("")
  const [marketSpecDirty, setMarketSpecDirty] = useState(false)
  const [selectedInstallOptionId, setSelectedInstallOptionId] = useState("")
  const [installParamDraft, setInstallParamDraft] = useState<
    Record<string, string>
  >({})

  const [localSpecText, setLocalSpecText] = useState("")
  const [localAppsDraft, setLocalAppsDraft] = useState<AppDraft>(
    appsToDraft([])
  )

  const [installDialogOpen, setInstallDialogOpen] = useState(false)
  const [installAppsDraft, setInstallAppsDraft] = useState<AppDraft>(
    appsToDraft(APP_OPTIONS.map((x) => x.value))
  )

  const [draftServerId, setDraftServerId] = useState("")
  const [draftSpecText, setDraftSpecText] = useState(DEFAULT_DRAFT_SPEC)
  const [draftAppsDraft, setDraftAppsDraft] = useState<AppDraft>(
    appsToDraft(APP_OPTIONS.map((x) => x.value))
  )

  const [runningAction, setRunningAction] = useState<string | null>(null)

  const selectedLocal = useMemo(() => {
    if (selection?.kind !== "local") return null
    return installedServers.find((item) => item.id === selection.id) ?? null
  }, [installedServers, selection])

  const selectedMarketItem = useMemo(() => {
    if (leftTab !== "market") return null
    return searchResults.find((item) => item.server_id === marketId) ?? null
  }, [leftTab, searchResults, marketId])

  const selectedInstallOption = useMemo(() => {
    if (!marketDetail) return null
    return (
      marketDetail.install_options.find(
        (item) => item.id === selectedInstallOptionId
      ) ??
      marketDetail.install_options[0] ??
      null
    )
  }, [marketDetail, selectedInstallOptionId])

  // A scan that could not read every agent is fine to LIST from but not to
  // reassign from: the app checkboxes it seeds drive removals, so an agent
  // missing only because its file was unreadable would be stripped. The
  // backend refuses such a save; the UI blocks composing one, which also stops
  // the draft outliving the repair (fix the file, hit Refresh, then edit).
  const scanDegraded = sourceWarnings.length > 0

  const filteredLocalServers = useMemo(() => {
    const q = localFilter.trim().toLowerCase()
    if (!q) return installedServers
    return installedServers.filter((item) => {
      if (item.id.toLowerCase().includes(q)) return true
      const spec = isObject(item.spec) ? item.spec : {}
      return (
        specSummary(spec, mcpT).toLowerCase().includes(q) ||
        (readString(spec, "type") ?? "stdio").toLowerCase().includes(q)
      )
    })
  }, [installedServers, localFilter, mcpT])

  const refreshLocalServers = useCallback(async () => {
    const scan = await mcpScanLocal()
    setInstalledServers(scan.servers)
    setSourceWarnings(scan.warnings)
    return scan.servers
  }, [])

  const loadInitial = useCallback(async () => {
    setLoading(true)
    setLoadingError(null)

    try {
      const [scan, marketProviders] = await Promise.all([
        mcpScanLocal(),
        mcpListMarketplaces(),
      ])
      setInstalledServers(scan.servers)
      setSourceWarnings(scan.warnings)
      setProviders(marketProviders)
      setSelectedProvider(
        (current) => current || marketProviders[0]?.id || "official_registry"
      )

      if (scan.servers[0]) {
        setSelection({ kind: "local", id: scan.servers[0].id })
      }
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      setLoadingError(message)
    } finally {
      setLoading(false)
    }
  }, [mcpT])

  useEffect(() => {
    loadInitial().catch((err) => {
      console.error("[Settings] load MCP settings failed:", err)
    })
  }, [loadInitial])

  useEffect(() => {
    if (!selectedLocal) return
    const nextSpec = JSON.stringify(selectedLocal.spec, null, 2)
    setLocalSpecText(nextSpec)
    setLocalAppsDraft(appsToDraft(selectedLocal.apps))
  }, [selectedLocal])

  useEffect(() => {
    if (!selectedMarketItem) {
      setMarketDetailLoading(false)
      setMarketDetail(null)
      setMarketDetailError(null)
      setMarketSpecText("")
      setMarketSpecDirty(false)
      setSelectedInstallOptionId("")
      setInstallParamDraft({})
      return
    }

    let active = true
    setMarketDetailLoading(true)
    setMarketDetailError(null)

    mcpGetMarketplaceServerDetail({
      providerId: selectedMarketItem.provider_id,
      serverId: selectedMarketItem.server_id,
    })
      .then((detail) => {
        if (!active) return
        setMarketDetail(detail)
        const defaultOption =
          detail.install_options.find(
            (item) => item.id === detail.default_option_id
          ) ??
          detail.install_options[0] ??
          null
        setSelectedInstallOptionId(defaultOption?.id ?? "")
        setInstallParamDraft(defaultParamDraft(defaultOption))
        setMarketSpecText(
          JSON.stringify(defaultOption?.spec ?? detail.spec, null, 2)
        )
        setMarketSpecDirty(false)
      })
      .catch((err) => {
        if (!active) return
        const message = toLocalizedErrorMessage(err, mcpT)
        setMarketDetailError(message)
        setMarketDetail(null)
        setMarketSpecText("")
        setMarketSpecDirty(false)
        setSelectedInstallOptionId("")
        setInstallParamDraft({})
      })
      .finally(() => {
        if (active) setMarketDetailLoading(false)
      })
    return () => {
      active = false
    }
  }, [selectedMarketItem, mcpT])

  const executeSearch = useCallback(
    async ({
      providerId,
      query,
    }: {
      providerId: string
      query: string | null
    }) => {
      if (!providerId) return

      setSearching(true)
      setSearchError(null)

      try {
        const results = await mcpSearchMarketplace({
          providerId,
          query: query?.trim() || null,
          limit: 30,
        })
        setSearchResults(results)

        setMarketId((id) =>
          results.some((item) => item.server_id === id)
            ? id
            : (results[0]?.server_id ?? null)
        )
      } catch (err) {
        const message = toLocalizedErrorMessage(err, mcpT)
        setSearchError(message)
      } finally {
        setSearching(false)
      }
    },
    [mcpT]
  )

  useEffect(() => {
    marketQueryRef.current = marketQuery
  }, [marketQuery])

  useEffect(() => {
    if (leftTab !== "market" || !selectedProvider) return
    executeSearch({
      providerId: selectedProvider,
      query: marketQueryRef.current,
    }).catch((err) => {
      console.error("[Settings] auto search MCP marketplace failed:", err)
    })
  }, [executeSearch, leftTab, selectedProvider])

  const uninstallServer = useCallback(
    async (serverId: string) => {
      const action = `uninstall:${serverId}`
      setRunningAction(action)

      try {
        await mcpRemoveServer(serverId)
        const next = await refreshLocalServers()
        toast.success(t("toasts.uninstalled"))

        setSelection((current) => {
          if (current?.kind !== "local" || current.id !== serverId)
            return current
          if (next[0]) return { kind: "local", id: next[0].id }
          return null
        })
      } catch (err) {
        const message = toLocalizedErrorMessage(err, mcpT)
        toast.error(t("toasts.uninstallFailed", { message }))
      } finally {
        setRunningAction(null)
      }
    },
    [refreshLocalServers, t, mcpT]
  )

  const saveLocalServer = useCallback(async () => {
    if (!selectedLocal) return

    let parsedSpec: Record<string, unknown>
    try {
      parsedSpec = parseJsonObject(
        localSpecText,
        t("jsonNames.localConfig"),
        mcpT
      )
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      toast.error(message)
      return
    }

    // Apps the user can see and toggle in the UI.
    const visibleApps = selectedAppsFromDraft(localAppsDraft)
    // Save replaces the entire assignment set. Preserve every scan-only app
    // so editing another target never silently deletes an existing entry.
    const hiddenLegacyApps = selectedLocal.apps.filter(
      (app) => !APP_OPTIONS.some((option) => option.value === app)
    )
    const apps = normalizeApps([...visibleApps, ...hiddenLegacyApps])
    if (apps.length === 0) {
      toast.error(t("toasts.selectAtLeastOneApp"))
      return
    }

    const action = `save:${selectedLocal.id}`
    setRunningAction(action)

    try {
      await mcpUpsertLocalServer({
        serverId: selectedLocal.id,
        spec: parsedSpec,
        apps,
      })
      const next = await refreshLocalServers()
      toast.success(t("toasts.saveSuccess"))

      const updated = next.find((item) => item.id === selectedLocal.id)
      if (updated) {
        setSelection({ kind: "local", id: updated.id })
        setLocalSpecText(JSON.stringify(updated.spec, null, 2))
        setLocalAppsDraft(appsToDraft(updated.apps))
      }
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      toast.error(t("toasts.saveFailed", { message }))
    } finally {
      setRunningAction(null)
    }
  }, [
    localAppsDraft,
    localSpecText,
    mcpT,
    refreshLocalServers,
    selectedLocal,
    t,
  ])

  const handleCreateDraft = useCallback(() => {
    setLeftTab("local")
    setSelection({ kind: "draft" })
    setDraftServerId("")
    setDraftSpecText(DEFAULT_DRAFT_SPEC)
    setDraftAppsDraft(appsToDraft(APP_OPTIONS.map((item) => item.value)))
  }, [])

  const saveDraft = useCallback(async () => {
    const trimmedId = draftServerId.trim()
    if (!trimmedId) {
      toast.error(t("toasts.serverIdRequired"))
      return
    }

    if (installedServers.some((server) => server.id === trimmedId)) {
      toast.error(t("toasts.serverIdExists", { id: trimmedId }))
      return
    }

    let parsedSpec: Record<string, unknown>
    try {
      parsedSpec = parseJsonObject(
        draftSpecText,
        t("jsonNames.localConfig"),
        mcpT
      )
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      toast.error(message)
      return
    }

    const apps = normalizeApps(selectedAppsFromDraft(draftAppsDraft))
    if (apps.length === 0) {
      toast.error(t("toasts.selectAtLeastOneApp"))
      return
    }

    const action = `create:${trimmedId}`
    setRunningAction(action)

    try {
      await mcpUpsertLocalServer({
        serverId: trimmedId,
        spec: parsedSpec,
        apps,
      })
      const next = await refreshLocalServers()
      toast.success(t("toasts.created"))

      const created = next.find((item) => item.id === trimmedId)
      if (created) {
        setSelection({ kind: "local", id: created.id })
      } else {
        setSelection(null)
      }
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      toast.error(t("toasts.saveFailed", { message }))
    } finally {
      setRunningAction(null)
    }
  }, [
    draftAppsDraft,
    draftServerId,
    draftSpecText,
    installedServers,
    mcpT,
    refreshLocalServers,
    t,
  ])

  const switchInstallOption = useCallback(
    (optionId: string) => {
      if (!marketDetail) return
      const option =
        marketDetail.install_options.find((item) => item.id === optionId) ??
        marketDetail.install_options[0] ??
        null
      setSelectedInstallOptionId(option?.id ?? "")
      setInstallParamDraft(defaultParamDraft(option))
      setMarketSpecText(
        JSON.stringify(option?.spec ?? marketDetail.spec, null, 2)
      )
      setMarketSpecDirty(false)
    },
    [marketDetail]
  )

  const openInstallDialog = useCallback(() => {
    if (!marketDetail) return
    setInstallAppsDraft(appsToDraft(APP_OPTIONS.map((item) => item.value)))
    const option =
      marketDetail.install_options.find(
        (item) => item.id === selectedInstallOptionId
      ) ??
      marketDetail.install_options[0] ??
      null
    setSelectedInstallOptionId(option?.id ?? "")
    setInstallParamDraft(defaultParamDraft(option))
    setInstallDialogOpen(true)
  }, [marketDetail, selectedInstallOptionId])

  const installMarketServer = useCallback(async () => {
    if (!marketDetail) return

    const parsedParams = parseParameterValues(
      selectedInstallOption,
      installParamDraft,
      mcpT
    )
    if (parsedParams.error) {
      toast.error(parsedParams.error)
      return
    }

    let specOverride: Record<string, unknown> | null = null
    const baselineText = JSON.stringify(
      selectedInstallOption?.spec ?? marketDetail.spec,
      null,
      2
    ).trim()
    const currentSpecText = marketSpecText.trim()
    if (marketSpecDirty && currentSpecText !== baselineText) {
      try {
        specOverride = parseJsonObject(
          marketSpecText,
          t("jsonNames.installConfig"),
          mcpT
        )
      } catch (err) {
        const message = toLocalizedErrorMessage(err, mcpT)
        toast.error(message)
        return
      }
    }

    const apps = normalizeApps(selectedAppsFromDraft(installAppsDraft))
    if (apps.length === 0) {
      toast.error(t("toasts.selectAtLeastOneApp"))
      return
    }

    const action = `install:${marketDetail.server_id}`
    setRunningAction(action)

    try {
      await mcpInstallFromMarketplace({
        providerId: marketDetail.provider_id,
        serverId: marketDetail.server_id,
        apps,
        optionId: selectedInstallOption?.id ?? null,
        protocol: selectedInstallOption?.protocol ?? null,
        parameterValues: parsedParams.values,
        specOverride,
      })
      const nextLocal = await refreshLocalServers()
      toast.success(t("toasts.installed", { name: marketDetail.name }))
      setInstallDialogOpen(false)
      setLeftTab("local")

      const installed = nextLocal.find(
        (item) => item.id === marketDetail.server_id
      )
      if (installed) {
        setSelection({ kind: "local", id: installed.id })
      }
    } catch (err) {
      const message = toLocalizedErrorMessage(err, mcpT)
      toast.error(t("toasts.installFailed", { message }))
    } finally {
      setRunningAction(null)
    }
  }, [
    installAppsDraft,
    installParamDraft,
    marketDetail,
    marketSpecDirty,
    marketSpecText,
    mcpT,
    refreshLocalServers,
    selectedInstallOption,
    t,
  ])

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("loading")}
      </div>
    )
  }

  return (
    <>
      <Dialog open={installDialogOpen} onOpenChange={setInstallDialogOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("installDialog.title")}</DialogTitle>
            <DialogDescription>
              {marketDetail
                ? t("installDialog.descriptionWithName", {
                    name: marketDetail.name,
                  })
                : t("installDialog.description")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-sm">
            <div className="space-y-2">
              <label
                className="block text-sm font-medium"
                htmlFor="mcp-install-protocol"
              >
                {t("installDialog.protocol")}
              </label>
              <Select
                value={selectedInstallOption?.id ?? ""}
                onValueChange={switchInstallOption}
              >
                <SelectTrigger id="mcp-install-protocol">
                  <SelectValue
                    placeholder={t("installDialog.selectProtocol")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {(marketDetail?.install_options ?? []).map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {installOptionLabel(option, mcpT)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {selectedInstallOption?.parameters.length ? (
              <div className="space-y-2">
                <div className="text-xs text-muted-foreground">
                  {t("installDialog.parameters")}
                </div>
                <div className="space-y-3">
                  {selectedInstallOption.parameters.map((field) => {
                    const raw = installParamDraft[field.key] ?? ""
                    return (
                      <div key={field.key} className="space-y-1">
                        <div className="text-xs font-medium">
                          {field.label}
                          {field.required ? (
                            <span className="text-destructive ml-1">*</span>
                          ) : null}
                          {field.location ? (
                            <span className="text-muted-foreground ml-2">
                              {field.location}
                            </span>
                          ) : null}
                        </div>
                        {field.kind === "boolean" ? (
                          <Select
                            value={raw}
                            onValueChange={(value) =>
                              setInstallParamDraft((prev) => ({
                                ...prev,
                                [field.key]: value,
                              }))
                            }
                          >
                            <SelectTrigger aria-label={field.label}>
                              <SelectValue
                                placeholder={t(
                                  "installDialog.booleanPlaceholder"
                                )}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="true">true</SelectItem>
                              <SelectItem value="false">false</SelectItem>
                            </SelectContent>
                          </Select>
                        ) : field.enum_values.length > 0 ? (
                          <Select
                            value={raw}
                            onValueChange={(value) =>
                              setInstallParamDraft((prev) => ({
                                ...prev,
                                [field.key]: value,
                              }))
                            }
                          >
                            <SelectTrigger aria-label={field.label}>
                              <SelectValue
                                placeholder={t("installDialog.selectOneValue")}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              {field.enum_values.map((value) => (
                                <SelectItem key={value} value={value}>
                                  {value}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : field.kind === "json" ? (
                          <Textarea
                            aria-label={field.label}
                            dir="ltr"
                            spellCheck={false}
                            value={raw}
                            onChange={(event) =>
                              setInstallParamDraft((prev) => ({
                                ...prev,
                                [field.key]: event.target.value,
                              }))
                            }
                            className="min-h-20 font-mono text-xs"
                            placeholder={field.placeholder ?? ""}
                          />
                        ) : (
                          <Input
                            aria-label={field.label}
                            type={field.secret ? "password" : "text"}
                            value={raw}
                            onChange={(event) =>
                              setInstallParamDraft((prev) => ({
                                ...prev,
                                [field.key]: event.target.value,
                              }))
                            }
                            placeholder={field.placeholder ?? ""}
                          />
                        )}
                        {field.description ? (
                          <div className="text-2xs text-muted-foreground leading-5">
                            {field.description}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : null}

            <McpAppPicker
              title={t("installDialog.targetApps")}
              draft={installAppsDraft}
              setDraft={setInstallAppsDraft}
            />
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setInstallDialogOpen(false)}
              disabled={Boolean(runningAction?.startsWith("install:"))}
            >
              {t("actions.cancel")}
            </Button>
            <Button
              onClick={() => {
                installMarketServer().catch((err) => {
                  console.error("[Settings] install MCP failed:", err)
                })
              }}
              disabled={Boolean(runningAction?.startsWith("install:"))}
            >
              {runningAction?.startsWith("install:") ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("actions.installing")}
                </>
              ) : (
                t("actions.confirmInstall")
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div data-settings-page="wide" className="flex h-full min-h-0 flex-col">
        <SettingsPageHeader title={tShell("nav.mcp")}>
          {leftTab === "local" && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  refreshLocalServers().catch((err) => {
                    console.error("[Settings] refresh local MCP failed:", err)
                  })
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t("actions.refresh")}
              </Button>
              <Button size="sm" onClick={handleCreateDraft}>
                <Plus className="h-3.5 w-3.5" />
                {t("actions.newMcp")}
              </Button>
            </div>
          )}
        </SettingsPageHeader>
        <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,2fr)_minmax(0,3fr)] overflow-hidden rounded-xl border border-border/70 @3xl:grid-cols-[minmax(15rem,20rem)_minmax(0,1fr)] @3xl:grid-rows-1">
          <section className="min-h-0 min-w-0 overflow-auto border-b bg-(--conversation-sidebar) p-3 @3xl:border-b-0 @3xl:border-e">
            <Tabs
              value={leftTab}
              onValueChange={(value) => setLeftTab(value as LeftTab)}
              className="h-full"
            >
              <TabsList
                variant="line"
                className="w-full shrink-0 border-b border-border/70"
              >
                <TabsTrigger value="local" className="flex-1">
                  {t("tabs.local")}
                </TabsTrigger>
                <TabsTrigger value="market" className="flex-1">
                  {t("tabs.market")}
                </TabsTrigger>
              </TabsList>

              <TabsContent
                value="local"
                className="flex min-h-0 flex-col gap-2 pt-1"
              >
                <InputGroup className="shrink-0 rounded-lg bg-background">
                  <InputGroupAddon>
                    <Search aria-hidden />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="search"
                    value={localFilter}
                    onChange={(event) => setLocalFilter(event.target.value)}
                    placeholder={t("local.filterPlaceholder")}
                    aria-label={t("local.filterPlaceholder")}
                  />
                </InputGroup>

                {loadingError ? (
                  <SettingsError>
                    {t("local.loadFailed", { message: loadingError })}
                  </SettingsError>
                ) : null}

                {/* One agent's config being unreadable hides only that agent's
                  servers — the rest of the list below is still real, so this
                  is a warning beside it rather than an error instead of it. */}
                {sourceWarnings.map((warning) => (
                  <div
                    key={warning.app}
                    className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-500 break-all"
                  >
                    {t("local.sourceUnreadable", {
                      app: appLabel(warning.app),
                      message: warning.message,
                    })}
                  </div>
                ))}

                <div className="min-h-20 flex-1 space-y-1 overflow-auto">
                  {filteredLocalServers.length === 0 ? (
                    <p
                      role="status"
                      className="px-2 py-6 text-center text-sm text-muted-foreground"
                    >
                      {localFilter.trim()
                        ? search("noResults")
                        : t("local.empty")}
                    </p>
                  ) : (
                    filteredLocalServers.map((server) => {
                      const active =
                        selection?.kind === "local" &&
                        selection.id === server.id
                      const spec = isObject(server.spec) ? server.spec : {}
                      const protocol = readString(spec, "type") ?? "stdio"
                      const Icon =
                        normalizeMcpType(protocol) === "stdio"
                          ? TerminalSquare
                          : Globe
                      return (
                        <ContextMenu key={server.id}>
                          <ContextMenuTrigger asChild>
                            <button
                              type="button"
                              aria-current={active ? "true" : undefined}
                              className={cn(
                                "block w-full rounded-lg px-3 py-2.5 text-start transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                                active
                                  ? "bg-foreground/[0.07]"
                                  : "hover:bg-interaction-hover"
                              )}
                              onClick={() => {
                                setSelection({ kind: "local", id: server.id })
                              }}
                            >
                              <span className="flex items-center gap-2.5">
                                <Icon
                                  aria-hidden
                                  className="size-4 shrink-0 text-muted-foreground"
                                />
                                <span
                                  className="min-w-0 flex-1 truncate font-medium"
                                  title={server.id}
                                >
                                  {server.id}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                  {protocolBadgeLabel(protocol, mcpT)}
                                </span>
                              </span>
                              <span
                                dir="ltr"
                                className="mt-1 block truncate ps-[1.625rem] text-xs text-muted-foreground"
                              >
                                {specSummary(spec, mcpT)}
                              </span>
                            </button>
                          </ContextMenuTrigger>
                          <ContextMenuContent>
                            <ContextMenuItem
                              variant="destructive"
                              onClick={() => {
                                uninstallServer(server.id).catch((err) => {
                                  console.error(
                                    "[Settings] uninstall MCP failed:",
                                    err
                                  )
                                })
                              }}
                            >
                              {t("actions.uninstall")}
                            </ContextMenuItem>
                          </ContextMenuContent>
                        </ContextMenu>
                      )
                    })
                  )}
                </div>
              </TabsContent>

              {/* Flex column rather than `h-[calc(100% - <header>)]` on the list:
                the header above is sized by its own controls (rem-driven, so it
                grows with the zoom level) and the error banner appears and
                disappears, neither of which a hardcoded subtrahend can track. */}
              <TabsContent
                value="market"
                className="flex min-h-0 flex-col pt-1"
              >
                <div className="shrink-0 space-y-2 pb-2">
                  <Select
                    value={selectedProvider}
                    onValueChange={setSelectedProvider}
                  >
                    <SelectTrigger
                      aria-label={t("market.selectMarketplace")}
                      className="w-full! max-w-full!"
                    >
                      <SelectValue
                        placeholder={t("market.selectMarketplace")}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {providers.map((provider) => (
                        <SelectItem key={provider.id} value={provider.id}>
                          {provider.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <div className="flex gap-2">
                    <Input
                      aria-label={t("market.searchPlaceholder")}
                      type="search"
                      value={marketQuery}
                      onChange={(event) => setMarketQuery(event.target.value)}
                      placeholder={t("market.searchPlaceholder")}
                      {...ime.props}
                      onKeyDown={(event) => {
                        if (ime.isComposing(event) || event.key !== "Enter")
                          return
                        executeSearch({
                          providerId: selectedProvider,
                          query: marketQuery,
                        }).catch((err) => {
                          console.error(
                            "[Settings] search MCP marketplace failed:",
                            err
                          )
                        })
                      }}
                    />
                    <Button
                      aria-label={t("market.searchPlaceholder")}
                      size="icon"
                      onClick={() => {
                        executeSearch({
                          providerId: selectedProvider,
                          query: marketQuery,
                        }).catch((err) => {
                          console.error(
                            "[Settings] search MCP marketplace failed:",
                            err
                          )
                        })
                      }}
                      disabled={searching || !selectedProvider}
                    >
                      {searching ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Search className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  </div>
                </div>

                {searchError ? (
                  <SettingsError className="shrink-0">
                    {t("market.searchFailed", { message: searchError })}
                  </SettingsError>
                ) : null}

                <div className="min-h-20 flex-1 space-y-1 overflow-auto">
                  {searching ? (
                    <div className="h-full min-h-24 rounded-md border border-dashed flex items-center justify-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t("market.loadingList")}
                    </div>
                  ) : searchResults.length === 0 ? (
                    <p
                      role="status"
                      className="px-2 py-6 text-center text-sm text-muted-foreground"
                    >
                      {t("market.empty")}
                    </p>
                  ) : (
                    searchResults.map((item) => {
                      const active = marketId === item.server_id
                      return (
                        <ContextMenu
                          key={`${item.provider_id}:${item.server_id}`}
                        >
                          <ContextMenuTrigger asChild>
                            <button
                              type="button"
                              aria-current={active ? "true" : undefined}
                              className={cn(
                                "block w-full rounded-lg px-3 py-2.5 text-start transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                                active
                                  ? "bg-foreground/[0.07]"
                                  : "hover:bg-interaction-hover"
                              )}
                              onClick={() => {
                                setMarketId(item.server_id)
                              }}
                            >
                              <span className="flex items-center gap-2.5">
                                {item.icon_url ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={item.icon_url}
                                    alt=""
                                    className="size-5 shrink-0 rounded-sm object-cover"
                                  />
                                ) : (
                                  <Plug
                                    aria-hidden
                                    className="size-5 shrink-0 text-muted-foreground"
                                  />
                                )}
                                <span
                                  className="min-w-0 flex-1 truncate font-medium"
                                  title={item.name}
                                >
                                  {item.name}
                                </span>
                                {item.verified && (
                                  <ShieldCheck
                                    className="size-4 shrink-0 text-primary"
                                    aria-label={t("badges.verified")}
                                  />
                                )}
                              </span>
                              <span className="mt-1 block truncate ps-[1.875rem] text-xs text-muted-foreground">
                                {item.server_id}
                              </span>
                            </button>
                          </ContextMenuTrigger>
                          <ContextMenuContent>
                            <ContextMenuItem
                              onClick={() => {
                                setMarketId(item.server_id)
                              }}
                            >
                              {t("actions.viewDetails")}
                            </ContextMenuItem>
                          </ContextMenuContent>
                        </ContextMenu>
                      )
                    })
                  )}
                </div>
              </TabsContent>
            </Tabs>
          </section>

          <section
            className="@container/detail min-h-0 min-w-0 overflow-auto p-4 @3xl:p-6"
            key={
              leftTab +
              ":" +
              (leftTab === "market" ? marketId : (selectedLocal?.id ?? "draft"))
            }
          >
            {leftTab === "local" && selection?.kind === "draft" ? (
              <div className="flex min-h-full flex-col gap-4">
                <div>
                  <div className="settings-help-heading flex items-center gap-1">
                    <h2 className="text-base font-semibold">
                      {t("local.draftTitle")}
                    </h2>
                    <SettingsHelp label={t("local.draftTitle")}>
                      {t("local.draftDescription")}
                    </SettingsHelp>
                  </div>
                </div>

                <div className="space-y-2">
                  <label
                    htmlFor="mcp-server-id"
                    className="block text-sm font-medium"
                  >
                    {t("local.serverIdLabel")}
                  </label>
                  <Input
                    id="mcp-server-id"
                    value={draftServerId}
                    onChange={(event) => setDraftServerId(event.target.value)}
                    placeholder={t("local.serverIdPlaceholder")}
                  />
                </div>

                <LocalMcpFields
                  apps={draftAppsDraft}
                  setApps={setDraftAppsDraft}
                  spec={draftSpecText}
                  setSpec={setDraftSpecText}
                  scanDegraded={scanDegraded}
                />

                <div className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    onClick={() => setSelection(null)}
                    disabled={Boolean(runningAction?.startsWith("create:"))}
                  >
                    {t("actions.cancel")}
                  </Button>
                  <Button
                    onClick={() => {
                      saveDraft().catch((err) => {
                        console.error(
                          "[Settings] create local MCP failed:",
                          err
                        )
                      })
                    }}
                    disabled={
                      scanDegraded ||
                      Boolean(runningAction?.startsWith("create:"))
                    }
                  >
                    {runningAction?.startsWith("create:") ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t("actions.creating")}
                      </>
                    ) : (
                      t("actions.create")
                    )}
                  </Button>
                </div>
              </div>
            ) : null}

            {leftTab === "local" && selectedLocal ? (
              <div className="flex min-h-full flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-4">
                  <div className="settings-help-heading flex min-w-0 flex-wrap items-center gap-2">
                    <h2 className="min-w-0 text-base font-semibold wrap-anywhere">
                      {selectedLocal.id}
                    </h2>
                    <Badge variant="secondary">
                      {protocolBadgeLabel(
                        readString(selectedLocal.spec, "type") ?? "stdio",
                        mcpT
                      )}
                    </Badge>
                    <SettingsHelp label={selectedLocal.id}>
                      {t("local.description")}
                    </SettingsHelp>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => {
                      uninstallServer(selectedLocal.id).catch((err) => {
                        console.error("[Settings] uninstall MCP failed:", err)
                      })
                    }}
                    disabled={runningAction === `uninstall:${selectedLocal.id}`}
                  >
                    {runningAction === `uninstall:${selectedLocal.id}` ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t("actions.uninstalling")}
                      </>
                    ) : (
                      t("actions.uninstall")
                    )}
                  </Button>
                </div>

                <LocalMcpFields
                  apps={localAppsDraft}
                  setApps={setLocalAppsDraft}
                  spec={localSpecText}
                  setSpec={setLocalSpecText}
                  scanDegraded={scanDegraded}
                />

                <div className="flex justify-end">
                  <Button
                    onClick={() => {
                      saveLocalServer().catch((err) => {
                        console.error("[Settings] save local MCP failed:", err)
                      })
                    }}
                    disabled={
                      scanDegraded ||
                      runningAction === `save:${selectedLocal.id}`
                    }
                  >
                    {runningAction === `save:${selectedLocal.id}` ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t("actions.saving")}
                      </>
                    ) : (
                      t("actions.save")
                    )}
                  </Button>
                </div>
              </div>
            ) : null}

            {leftTab === "market" ? (
              <div className="flex min-h-full flex-col gap-4">
                {marketDetailLoading ? (
                  <div className="h-40 flex items-center justify-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t("market.loadingDetail")}
                  </div>
                ) : marketDetailError ? (
                  <SettingsError>
                    {t("market.detailLoadFailed", {
                      message: marketDetailError,
                    })}
                  </SettingsError>
                ) : marketDetail ? (
                  <>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <div className="h-12 w-12 overflow-hidden rounded-lg border bg-muted/40 shrink-0">
                          {marketDetail.icon_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={marketDetail.icon_url}
                              alt={marketDetail.name}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                              <Plug className="size-5" aria-hidden />
                            </div>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-base font-semibold wrap-anywhere">
                              {marketDetail.name}
                            </h2>
                            {marketDetail.latest_version && (
                              <span className="text-xs wrap-anywhere text-muted-foreground">
                                v{marketDetail.latest_version}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground break-all mt-1">
                            {marketDetail.server_id}
                          </p>
                        </div>
                      </div>
                      <Button onClick={openInstallDialog}>
                        {t("actions.install")}
                      </Button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {marketDetail.verified && (
                        <span className="inline-flex items-center gap-1 text-xs text-primary">
                          <ShieldCheck className="size-4" aria-hidden />
                          {t("badges.verified")}
                        </span>
                      )}
                      {marketDetail.remote ? (
                        <Badge variant="secondary">{t("badges.remote")}</Badge>
                      ) : null}
                      {marketDetail.protocols.map((protocol) => (
                        <Badge key={`detail-${protocol}`} variant="secondary">
                          {protocolBadgeLabel(protocol, mcpT)}
                        </Badge>
                      ))}
                      {typeof marketDetail.downloads === "number" && (
                        <span className="text-xs text-muted-foreground">
                          {t("badges.uses", { count: marketDetail.downloads })}
                        </span>
                      )}
                    </div>

                    <p className="text-sm text-muted-foreground leading-6">
                      {marketDetail.description}
                    </p>

                    {marketDetail.homepage ? (
                      <BrowserLink
                        href={marketDetail.homepage}
                        className="text-xs text-primary underline break-all"
                      >
                        {marketDetail.homepage}
                      </BrowserLink>
                    ) : null}

                    <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs wrap-anywhere text-muted-foreground">
                      {marketDetail.owner ? (
                        <div className="inline-flex items-center gap-1.5">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          {t("market.owner", { owner: marketDetail.owner })}
                        </div>
                      ) : null}
                      {marketDetail.namespace ? (
                        <div className="inline-flex items-center gap-1.5">
                          <TerminalSquare className="h-3.5 w-3.5" />
                          {t("market.namespace", {
                            namespace: marketDetail.namespace,
                          })}
                        </div>
                      ) : null}
                      {marketDetail.is_deployed != null ? (
                        <div className="inline-flex items-center gap-1.5">
                          <Globe className="h-3.5 w-3.5" />
                          {marketDetail.is_deployed
                            ? t("badges.deployed")
                            : t("badges.notDeployed")}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 border-t border-border/70 pt-4">
                      <label
                        htmlFor="mcp-protocol"
                        className="block text-sm font-medium"
                      >
                        {t("market.defaultInstallProtocol")}
                      </label>
                      <Select
                        value={selectedInstallOption?.id ?? ""}
                        onValueChange={switchInstallOption}
                      >
                        <SelectTrigger id="mcp-protocol">
                          <SelectValue
                            placeholder={t("installDialog.selectProtocol")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {marketDetail.install_options.map((option) => (
                            <SelectItem key={option.id} value={option.id}>
                              {installOptionLabel(option, mcpT)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <div className="text-xs text-muted-foreground">
                        {t("market.currentOptionParameterCount", {
                          count: selectedInstallOption?.parameters.length ?? 0,
                        })}
                      </div>
                    </div>

                    <div className="flex flex-1 flex-col gap-2">
                      <label
                        htmlFor="mcp-install-spec"
                        className="block text-sm font-medium"
                      >
                        {t("market.installConfigDescription")}
                      </label>
                      <Textarea
                        id="mcp-install-spec"
                        dir="ltr"
                        spellCheck={false}
                        value={marketSpecText}
                        onChange={(event) => {
                          setMarketSpecText(event.target.value)
                          setMarketSpecDirty(true)
                        }}
                        className="field-sizing-fixed min-h-48 flex-auto resize-y font-mono text-xs leading-6 @md/detail:min-h-64"
                      />
                    </div>
                  </>
                ) : (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground">
                    <Plug aria-hidden className="size-6" />
                    {searching
                      ? t("market.loadingList")
                      : t("market.selectLeftToView")}
                  </div>
                )}
              </div>
            ) : null}

            {leftTab === "local" &&
            !selectedLocal &&
            selection?.kind !== "draft" ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground">
                <Plug aria-hidden className="size-6" />
                {installedServers.length
                  ? t("selectLeftMcp")
                  : t("local.draftDescription")}
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </>
  )
}
