"use client"

import { useTranslations } from "next-intl"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  ComposerModelSettings,
  PermissionPicker,
} from "@/components/chat/codex-composer-settings"
import type { SessionSelectorSetting } from "@/components/chat/session-selectors-panel"
import {
  AgentModePicker,
  AgentOptionPicker,
} from "@/components/shared/agent-option-picker"
import {
  ModelFastMode,
  isFastModeEnabled,
} from "@/components/chat/model-fast-mode"
import {
  isModelConfigOption,
  modelListGroups,
  shouldSearchModelOptions,
} from "@/lib/model-config-groups"
import {
  composerModelOptions,
  isReasoningConfigOption,
  isServiceTierConfigOption,
  secondaryComposerConfig,
} from "@/lib/composer-config-visibility"
import {
  isPermissionConfigCategory,
  isPermissionConfigId,
} from "@/lib/permission-config"
import {
  CODEX_FAST_OPTIONS,
  CODEX_ULTRAFAST_OPTION,
  codexSpeedOverride,
  speedEnabled,
} from "@/lib/codex-speed"
import { cn } from "@/lib/utils"
import type {
  AgentOptionsSnapshot,
  AgentType,
  SessionConfigOptionInfo,
} from "@/lib/types"
import { useAgentVocabulary } from "@/hooks/use-agent-vocabulary"
import { isPiThinkingLevel } from "@/lib/pi-thinking"

interface AgentConfigSectionProps {
  /** Probe result, owned by the parent (so a single probe also feeds the `/`
   *  command menu). Null while loading / on error / before the first probe. */
  snapshot: AgentOptionsSnapshot | null
  /** Which agent the snapshot came from. Only used to localise the agent's own
   *  mode / option vocabulary (see `lib/agent-label-vocabulary`); optional so a
   *  caller without it keeps verbatim rendering. */
  agentType?: AgentType | null
  loading: boolean
  error: string | null
  onReload: () => void
  modeId: string | null
  configValues: Record<string, string>
  onModeChange: (modeId: string | null) => void
  onConfigChange: (optionId: string, valueId: string | null) => void
  /** "stacked" (default) renders the labeled card used in standalone forms;
   *  "inline" renders compact label-less select chips that sit in the
   *  composer-style editor's bottom bar. */
  layout?: "stacked" | "inline"
  composerPicker?: boolean
}

function isChatOnlyOption(agentType: AgentType | null | undefined, id: string) {
  return agentType === "codex" && id === "collaboration_mode"
}

function isPermissionOption(option: SessionConfigOptionInfo) {
  return (
    !isModelConfigOption(option) &&
    !isReasoningConfigOption(option) &&
    !secondaryComposerConfig(option) &&
    (isPermissionConfigId(option.id) ||
      isPermissionConfigCategory(option.category))
  )
}

// Pi also exposes thinking through legacy ACP modes. Prefer the explicit
// selector, carrying over a legacy mode-only task when the level still exists.
function resolveThinkingMode(
  snapshot: AgentOptionsSnapshot,
  agentType: AgentType | null | undefined,
  option: SessionConfigOptionInfo | undefined,
  modeId: string | null,
  values: Record<string, string>
) {
  const modes = snapshot.modes?.available_modes
  if (
    option &&
    agentType === "pi" &&
    modes?.length &&
    modes.every(
      (mode) => isPiThinkingLevel(mode.id) || /^Thinking:/i.test(mode.name)
    )
  ) {
    if (
      modeId &&
      values[option.id] == null &&
      modelListGroups(option).some((group) =>
        group.options.some((item) => item.value === modeId)
      )
    ) {
      return { mirrored: true, values: { ...values, [option.id]: modeId } }
    }
    return { mirrored: true, values }
  }
  return { mirrored: false, values }
}

function taskModelOptions(snapshot: AgentOptionsSnapshot) {
  const selectOptions = snapshot.config_options.filter(
    (option) => option.kind.type === "select"
  )
  const { model, reasoning } = composerModelOptions(selectOptions)
  const fast = model && modelFastOption(snapshot)
  return { selectOptions, model, reasoning, fast }
}

function modelFastOption(snapshot: AgentOptionsSnapshot) {
  return snapshot.config_options.find((option) => {
    if (secondaryComposerConfig(option) !== "fast") return false
    if (option.kind.type === "boolean") return true
    const values = new Set(
      [
        ...option.kind.options,
        ...option.kind.groups.flatMap((group) => group.options),
      ].map((item) => item.value)
    )
    return (
      values.size === 2 &&
      ((values.has("on") && values.has("off")) ||
        (values.has("true") && values.has("false")))
    )
  })
}

// The displayed override and the saved value must use the same option id
// and encoding even when an older task predates a Codex catalog change.
function resolveFastValues(
  agentType: AgentType | null | undefined,
  fast: SessionConfigOptionInfo | undefined,
  values: Record<string, string>
) {
  if (agentType !== "codex" || !fast) return values
  const override = codexSpeedOverride(fast, values)
  if (override == null) return values
  const resolved = { ...values, [fast.id]: override }
  for (const id of CODEX_FAST_OPTIONS) {
    if (id !== fast.id) delete resolved[id]
  }
  return resolved
}

/**
 * The composer's model / mode / permission config surface. The probe is owned
 * by the parent (`useAgentOptions`) and passed in, so the editor runs a single
 * transient session that feeds both these selectors and the `/` command menu.
 */
export function AgentConfigSection({
  snapshot,
  loading,
  error,
  onReload,
  modeId,
  configValues: savedValues,
  onModeChange,
  onConfigChange,
  layout = "stacked",
  composerPicker,
  agentType,
}: AgentConfigSectionProps) {
  const t = useTranslations("Automations")
  const tComposer = useTranslations("Folder.chat.messageInput")
  const vocabulary = useAgentVocabulary(agentType)
  const inline = layout === "inline"

  if (loading) {
    return (
      <div
        className={cn(
          "flex items-center gap-2 text-xs text-muted-foreground",
          // Inline shares the composer's bottom bar with the "+" button: hold
          // the same 24px the chips will occupy so the bar neither jumps nor
          // leaves this line sitting lower than the "+" while the probe runs.
          inline && "h-6"
        )}
      >
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
        {t("probing")}
      </div>
    )
  }
  if (error) {
    // Same 24px line in the composer bar — a stacked message plus a full-size
    // button would double the bottom bar's height on a failed probe.
    if (inline) {
      return (
        <div className="flex h-6 min-w-0 items-center gap-2">
          <p
            className="min-w-0 truncate text-xs text-destructive"
            title={error}
          >
            {error}
          </p>
          <Button
            size="xs"
            variant="ghost"
            className="shrink-0"
            onClick={onReload}
          >
            {t("retry")}
          </Button>
        </div>
      )
    }
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-xs text-destructive">{error}</p>
        <Button size="sm" variant="outline" onClick={onReload}>
          {t("retry")}
        </Button>
      </div>
    )
  }
  if (!snapshot) return null

  const hasModes = !!snapshot.modes && snapshot.modes.available_modes.length > 0
  const hasOptions = snapshot.config_options.length > 0
  if (!hasModes && !hasOptions) {
    // Inline lives in the composer bottom bar — stay silent rather than print a
    // sentence there; the stacked form still surfaces the hint.
    if (inline) return null
    return <p className="text-xs text-muted-foreground">{t("configNone")}</p>
  }
  const picker = taskModelOptions(snapshot)
  const { selectOptions } = picker
  const reasoningOption = inline ? picker.reasoning : undefined
  const modelOption =
    inline && (composerPicker || reasoningOption) ? picker.model : undefined
  const fastOption = inline ? picker.fast : undefined
  const thinking = resolveThinkingMode(
    snapshot,
    agentType,
    reasoningOption,
    modeId,
    savedValues
  )
  const configValues = resolveFastValues(agentType, fastOption, thinking.values)
  const fastEnabled =
    fastOption && isFastModeEnabled(fastOption, configValues[fastOption.id])
  const speedOption =
    modelOption && composerPicker
      ? (selectOptions.find(isServiceTierConfigOption) ?? fastOption)
      : fastOption
  const permissionOption = snapshot.config_options.find(isPermissionOption)
  const showMode =
    hasModes &&
    !thinking.mirrored &&
    (!hasOptions || (composerPicker && !permissionOption))
  const ultra =
    composerPicker && modelOption && agentType === "codex"
      ? snapshot.config_options.find(
          (option) => option.id === CODEX_ULTRAFAST_OPTION
        )
      : undefined

  const settingFor = (
    rawOption: SessionConfigOptionInfo
  ): SessionSelectorSetting => {
    const option = vocabulary.configOption(rawOption)
    const currentValue =
      configValues[option.id] ??
      (composerPicker && option.id === "mode" ? modeId : null) ??
      String(option.kind.current_value)
    const groups =
      option.kind.type === "select"
        ? modelListGroups(option)
        : [
            {
              key: option.id,
              name: null,
              options: [
                { value: "false", name: tComposer("toggleOff") },
                { value: "true", name: tComposer("toggleOn") },
              ],
            },
          ]
    const current = groups
      .flatMap((group) => group.options)
      .find((item) => item.value === currentValue)
    return {
      key: option.id,
      title: option.name,
      currentValue,
      currentLabel: current?.name ?? currentValue,
      groups,
      recommendedValue: option.recommended_value,
      search: shouldSearchModelOptions(option)
        ? {
            placeholder: tComposer("searchModel"),
            inputLabel: tComposer("searchModelAria"),
            listLabel: tComposer("modelListLabel"),
            empty: tComposer("noModels"),
          }
        : undefined,
      onSelect: (value) => {
        if (ultra && fastOption && speedEnabled(value)) {
          const other =
            rawOption === ultra
              ? fastOption
              : rawOption === fastOption
                ? ultra
                : null
          if (other)
            onConfigChange(
              other.id,
              codexSpeedOverride(other, {}, "false") ?? "false"
            )
        }
        onConfigChange(option.id, value)
      },
    }
  }

  const permission =
    composerPicker && permissionOption
      ? settingFor(permissionOption)
      : undefined
  if (permission && permissionOption?.kind.type === "boolean") {
    permission.currentLabel = permission.title + " · " + permission.currentLabel
  }
  return (
    <div
      className={cn(
        inline
          ? "flex flex-wrap items-center gap-x-3 gap-y-1.5"
          : "flex flex-col gap-2.5 rounded-lg border border-border bg-card/40 p-3"
      )}
    >
      {showMode && snapshot.modes ? (
        <div className="flex min-w-0 items-center justify-between gap-3">
          {!inline && <span className="text-sm">{t("mode")}</span>}
          <AgentModePicker
            label={t("mode")}
            value={modeId}
            modes={vocabulary.modes(snapshot.modes.available_modes)}
            current={snapshot.modes.current_mode_id}
            inheritLabel={inline ? undefined : t("inherit")}
            showHint={inline}
            onChange={onModeChange}
          />
        </div>
      ) : null}
      {selectOptions
        .filter(
          (option) =>
            option !== fastOption &&
            !(composerPicker && isChatOnlyOption(agentType, option.id)) &&
            option !== reasoningOption &&
            option !== speedOption &&
            option !== ultra &&
            (!permission || option !== permissionOption)
        )
        .map((option) => {
          if (option === modelOption) {
            return (
              <ComposerModelSettings
                codex={agentType === "codex"}
                key={option.id}
                model={settingFor(option)}
                reasoning={reasoningOption && settingFor(reasoningOption)}
                speed={speedOption && settingFor(speedOption)}
                legacyFast={speedOption != null && speedOption === fastOption}
                ultrafast={ultra && settingFor(ultra)}
                permission={permission}
              />
            )
          }
          const localized = vocabulary.configOption(option)
          return (
            <div
              key={option.id}
              className="flex min-w-0 items-center justify-between gap-3"
            >
              {!inline && <span className="text-sm">{localized.name}</span>}
              <AgentOptionPicker
                option={localized}
                footer={
                  fastOption && isModelConfigOption(option) ? (
                    <ModelFastMode
                      option={vocabulary.configOption(fastOption)}
                      checked={fastEnabled}
                      onSelect={onConfigChange}
                    />
                  ) : undefined
                }
                triggerSuffix={
                  fastEnabled && isModelConfigOption(option)
                    ? " · Fast"
                    : undefined
                }
                value={configValues[option.id] ?? null}
                inheritLabel={inline ? undefined : t("inherit")}
                showHint={inline}
                onChange={(value) => onConfigChange(option.id, value)}
              />
            </div>
          )
        })}
      {permission && !modelOption && (
        <PermissionPicker setting={permission} className="max-w-full" />
      )}
    </div>
  )
}

/**
 * The inline picker fallback (`value ?? currentValue`) applied across a
 * whole snapshot: the concrete selections the inline (no-inherit) config bar is
 * *displaying*. The editor saves these so a saved automation pins exactly what
 * the user saw — an untouched option persists the agent's current value rather
 * than an empty override that would silently inherit a future default.
 */
export function effectiveSelections(
  snapshot: AgentOptionsSnapshot | null,
  modeId: string | null,
  savedValues: Record<string, string>,
  agentType?: AgentType | null,
  composerPicker = false
): { mode_id: string | null; config_values: Record<string, string> } {
  // No probe landed → nothing concrete was ever shown; persist the raw overrides.
  if (!snapshot) return { mode_id: modeId, config_values: savedValues }

  const config: Record<string, string> = {}
  const { fast, reasoning } = taskModelOptions(snapshot)
  const thinking = resolveThinkingMode(
    snapshot,
    agentType,
    reasoning,
    modeId,
    savedValues
  )
  const configValues = resolveFastValues(agentType, fast, thinking.values)
  if (fast?.kind.type === "boolean")
    config[fast.id] = configValues[fast.id] ?? String(fast.kind.current_value)
  for (const option of snapshot.config_options) {
    if (
      composerPicker &&
      option.kind.type === "boolean" &&
      (isPermissionOption(option) ||
        (agentType === "codex" && option.id === CODEX_ULTRAFAST_OPTION))
    ) {
      config[option.id] =
        configValues[option.id] ?? String(option.kind.current_value)
    }
    if (option.kind.type !== "select") continue
    if (composerPicker && isChatOnlyOption(agentType, option.id)) continue
    const effective =
      configValues[option.id] ??
      (composerPicker && option.id === "mode" ? modeId : null) ??
      option.kind.current_value
    if (effective != null && effective !== "") config[option.id] = effective
  }
  // Defensive: never drop a user override for an option this snapshot doesn't
  // advertise (e.g. a stale id from an earlier probe of another agent).
  for (const [id, value] of Object.entries(configValues)) {
    if (!(id in config)) config[id] = value
  }

  if (thinking.mirrored) return { mode_id: null, config_values: config }

  // Pin a standalone mode only when the editor actually showed it.
  const hasModes = !!snapshot.modes && snapshot.modes.available_modes.length > 0
  const standaloneMode =
    !snapshot.config_options.length ||
    (composerPicker && !snapshot.config_options.some(isPermissionOption))
  const mode_id =
    modeId ??
    (hasModes && standaloneMode ? snapshot.modes!.current_mode_id : null)

  return { mode_id, config_values: config }
}

// Friendly name for a selected value within a select option — checks groups
// first, then the flat list, mirroring how ConfigOptionRow renders them.
function selectValueLabel(
  kind: Extract<SessionConfigOptionInfo["kind"], { type: "select" }>,
  value: string
): string | undefined {
  for (const group of kind.groups) {
    const hit = group.options.find((o) => o.value === value)
    if (hit) return hit.name
  }
  return kind.options.find((o) => o.value === value)?.name
}

/**
 * Human-readable labels for the effective selections, captured at save time so
 * the detail page shows friendly names (model/mode/option) instead of raw value
 * ids — and keeps showing them even if the agent is later uninstalled or its
 * option set changes. Pass the same effective `{ mode_id, config_values }` that
 * `effectiveSelections` produced. Returns only the fields it can resolve.
 */
export function snapshotLabels(
  snapshot: AgentOptionsSnapshot | null,
  modeId: string | null,
  configValues: Record<string, string>
): { mode_label?: string; config_labels?: Record<string, string> } {
  if (!snapshot) return {}
  const out: { mode_label?: string; config_labels?: Record<string, string> } =
    {}

  if (modeId && snapshot.modes) {
    const mode = snapshot.modes.available_modes.find((m) => m.id === modeId)
    if (mode) out.mode_label = mode.name
  }

  const config_labels: Record<string, string> = {}
  for (const option of snapshot.config_options) {
    if (option.kind.type !== "select") continue
    const value = configValues[option.id]
    if (value == null) continue
    const name = selectValueLabel(option.kind, value)
    if (name) config_labels[option.id] = name
  }
  if (Object.keys(config_labels).length > 0) out.config_labels = config_labels

  return out
}
