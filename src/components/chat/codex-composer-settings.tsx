"use client"

import { useState } from "react"
import { Check, ChevronDown, Search, ShieldAlert, Zap } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  focusPopoverWithoutKeyboard,
} from "@/components/ui/popover"
import { AgentIcon } from "@/components/agent-icon"
import { getAgentLabel } from "@/lib/custom-agents"
import type { AgentType } from "@/lib/types"
import { cn } from "@/lib/utils"
import { isFullAccessPermission } from "@/lib/permission-config"
import { ScrollArea } from "@/components/ui/scroll-area"
import { isImeCompositionKey } from "@/lib/ime-composition"
import { useScrollbarSafeDismiss } from "@/hooks/use-scrollbar-safe-dismiss"
import { useIsMobile } from "@/hooks/use-mobile"
import { ModelOptionList } from "./model-option-list"
import type { SessionSelectorSetting } from "./session-selectors-panel"

const composerControlTone =
  "font-medium text-muted-foreground hover:text-foreground"
// Match the desktop panel's top inset below both headings to center the row.
const pickerColumnHeading =
  "mb-2 flex h-9 items-center border-b border-border md:h-10 md:pb-2"

const speedOptions = [
  {
    name: "Standard",
    values: ["off", "false", "standard", "default", "normal"],
  },
  { name: "Fast", values: ["on", "true", "fast", "priority"] },
]

function modelDisplayLabel(label: string) {
  if (!/^gpt-/i.test(label)) return label
  return label
    .replace(/^gpt-/i, "")
    .split(/[-/]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
}

function settingOptions(setting?: SessionSelectorSetting) {
  return setting?.groups.flatMap((group) => group.options) ?? []
}

function isUltrafast(value: string) {
  return value.toLowerCase().replace(/[\s_-]/g, "") === "ultrafast"
}

function SpeedIcon({ speed }: { speed: string }) {
  const tier = speed.toLowerCase()
  if (tier === "fast") {
    return (
      <Zap aria-hidden="true" strokeWidth={1.5} className="size-3 shrink-0" />
    )
  }
  if (tier !== "ultrafast") return null

  return (
    <svg
      aria-hidden="true"
      data-ultrafast-icon=""
      className="h-3 w-4.5 shrink-0"
      viewBox="0 0 36 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M14 3 3 14h8l-2 8L21 10h-9z" />
      <path d="m30 2-6 7h4l-1 5 7-8h-5z" />
    </svg>
  )
}

interface Props {
  agentSwitcher?: React.ReactNode
  agentType?: AgentType | null
  model: SessionSelectorSetting
  hiddenModels?: ReadonlySet<string>
  reasoning?: SessionSelectorSetting
  speed?: SessionSelectorSetting
  legacyFast?: boolean
  ultrafast?: SessionSelectorSetting
  permission?: SessionSelectorSetting
  readOnly?: boolean
}

export function CodexComposerSettings(props: Props) {
  return <ComposerModelSettings {...props} codex />
}

export function ComposerModelSettings({
  agentSwitcher,
  agentType,
  codex,
  model,
  hiddenModels,
  reasoning,
  speed,
  legacyFast,
  ultrafast,
  permission,
  readOnly,
}: Props & { codex: boolean }) {
  const t = useTranslations("Folder.chat.messageInput")
  const isMobile = useIsMobile()
  const { contentRef, onPointerDownOutside, onFocusOutside } =
    useScrollbarSafeDismiss()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  // Large provider catalogs keep their virtualized list and keyboard navigation.
  const virtualSearch = !codex && model.search
  const search = agentSwitcher ? "" : query.trim().toLowerCase()
  const visible = virtualSearch
    ? []
    : model.groups.flatMap((group) =>
        group.options.flatMap((item) => {
          if (hiddenModels?.has(item.value)) return []
          const label = codex ? modelDisplayLabel(item.name) : item.name
          const provider = codex ? null : group.name
          if (
            search &&
            ![label, item.name, item.value, provider].some((text) =>
              text?.toLowerCase().includes(search)
            )
          )
            return []
          return [{ ...item, label, provider }]
        })
      )
  const modelShortLabel = codex
    ? modelDisplayLabel(model.currentLabel)
    : model.currentLabel
  const visibleSpeeds = settingOptions(speed).filter(
    (item) => !codex || (!isUltrafast(item.value) && !isUltrafast(item.name))
  )
  if (legacyFast) {
    visibleSpeeds.sort(
      (left, right) =>
        Number(speedOptions[0].values.includes(right.value)) -
        Number(speedOptions[0].values.includes(left.value))
    )
  }
  const speedLabelFor = (value: string, label: string) =>
    legacyFast
      ? (speedOptions.find((option) => option.values.includes(value))?.name ??
        label)
      : label
  const speedLabel =
    speed &&
    (!codex ||
      (!isUltrafast(speed.currentValue) && !isUltrafast(speed.currentLabel)))
      ? speedLabelFor(speed.currentValue, speed.currentLabel)
      : undefined
  const ultrafastOptions = settingOptions(ultrafast)
  const ultrafastOn = ultrafastOptions.find((item) =>
    speedOptions[1].values.includes(item.value)
  )
  const ultrafastOff = ultrafastOptions.find((item) =>
    speedOptions[0].values.includes(item.value)
  )
  const ultrafastEnabled =
    ultrafastOn != null && ultrafast?.currentValue === ultrafastOn.value
  const speeds = visibleSpeeds.map((item) => ({
    value: item.value,
    name: speedLabelFor(item.value, item.name),
    description: item.description,
    selected: !ultrafastEnabled && item.value === speed?.currentValue,
    onSelect: () => {
      if (
        ultrafastEnabled &&
        ultrafast &&
        ultrafastOff &&
        speedOptions[0].values.includes(item.value)
      ) {
        ultrafast.onSelect(ultrafastOff.value)
      } else {
        speed?.onSelect(item.value)
      }
    },
  }))
  if (ultrafast && ultrafastOn && ultrafastOff) {
    if (speeds.length === 0) {
      speeds.push({
        value: ultrafastOff.value,
        name: "Standard",
        description: ultrafastOff.description,
        selected: !ultrafastEnabled,
        onSelect: () => ultrafast.onSelect(ultrafastOff.value),
      })
    }
    speeds.push({
      value: "ultrafast-mode",
      name: "Ultrafast",
      description: ultrafastOn.description,
      selected: ultrafastEnabled,
      onSelect: () => ultrafast.onSelect(ultrafastOn.value),
    })
  }
  const hasFooter = speeds.length > 0 || !!permission
  const activeSpeed =
    ultrafastEnabled || (!codex && isUltrafast(speedLabel ?? ""))
      ? "Ultrafast"
      : speedLabel?.toLowerCase() === "fast"
        ? speedLabel
        : undefined
  const summary = [modelShortLabel, reasoning?.currentLabel]
    .filter(Boolean)
    .join(" · ")

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setQuery("")
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-codex-composer-summary={codex ? "" : undefined}
          data-composer-model-summary=""
          data-selector-control=""
          className={cn(
            "inline-flex h-7 min-w-0 items-center gap-1 rounded-md bg-transparent px-1.5 text-xs hover:bg-interaction-hover focus-visible:outline-2 focus-visible:outline-ring",
            composerControlTone
          )}
          title={activeSpeed ? `${summary} · ${activeSpeed}` : summary}
          aria-label={activeSpeed ? `${summary} · ${activeSpeed}` : summary}
        >
          {agentType && (
            <span
              aria-hidden="true"
              title={getAgentLabel(agentType)}
              className="inline-flex size-3.5 shrink-0 items-center justify-center"
            >
              {/* The wide whale fills less of its square than the other marks. */}
              <AgentIcon
                agentType={agentType}
                className={agentType === "deepseek" ? "size-3.5" : "size-3"}
              />
            </span>
          )}
          <span className="truncate">{summary}</span>
          {activeSpeed && <SpeedIcon speed={activeSpeed} />}
          <ChevronDown aria-hidden className="size-3 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        data-composer-selector-content=""
        onOpenAutoFocus={(event) =>
          focusPopoverWithoutKeyboard(event, isMobile)
        }
        onPointerDownOutside={onPointerDownOutside}
        onFocusOutside={onFocusOutside}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        aria-label={t("agentSettings")}
        className={cn(
          "w-[min(30rem,calc(100vw-1rem))] max-w-(--radix-popover-content-available-width) max-h-(--radix-popover-content-available-height) gap-0 overflow-y-auto rounded-2xl border p-3 sm:p-4 md:pt-2",
          hasFooter && "md:pb-0"
        )}
      >
        {agentSwitcher && (
          <div
            className="mb-2 flex min-w-0 items-center border-b pb-2"
            data-composer-agents=""
          >
            {agentSwitcher}
          </div>
        )}
        <div
          className={cn(
            "grid min-w-0 divide-border",
            reasoning && "grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] divide-x"
          )}
        >
          <section
            aria-label={t("modelListLabel")}
            className={cn("min-w-0", reasoning && "pe-3 sm:pe-4")}
          >
            {virtualSearch ? (
              <div inert={readOnly}>
                <ModelOptionList
                  key={agentType}
                  hideSearch={Boolean(agentSwitcher)}
                  groups={model.groups}
                  currentValue={model.currentValue}
                  recommendedValue={model.recommendedValue}
                  recommendedLabel={t("recommendedBadge")}
                  onSelect={(value) => {
                    if (!readOnly) model.onSelect(value)
                  }}
                  searchPlaceholder={virtualSearch.placeholder}
                  searchAriaLabel={virtualSearch.inputLabel}
                  listAriaLabel={virtualSearch.listLabel}
                  emptyLabel={virtualSearch.empty}
                />
              </div>
            ) : (
              <>
                {!agentSwitcher && (
                  <label
                    className={cn(
                      pickerColumnHeading,
                      "group/search gap-2 text-muted-foreground"
                    )}
                  >
                    <Search
                      aria-hidden
                      className="size-3.5 shrink-0 group-focus-within/search:text-foreground"
                    />
                    <input
                      type="search"
                      className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                      aria-label={t("searchModelAria")}
                      placeholder={t("searchModel")}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" || isImeCompositionKey(event))
                          return
                        event.preventDefault()
                        event.stopPropagation()
                        if (search && visible[0] && !readOnly)
                          model.onSelect(visible[0].value)
                      }}
                    />
                  </label>
                )}
                {/* Seven rows plus the six gaps between them. */}
                <ScrollArea
                  className="-me-2.5 max-h-65 sm:-me-3"
                  autoHide="scroll"
                >
                  <div className="space-y-1.5 pe-2.5 sm:pe-3">
                    {visible.map((item) => (
                      <SettingsRow
                        key={item.value}
                        label={item.label}
                        provider={item.provider}
                        hint={
                          item.value === model.recommendedValue
                            ? t("recommendedBadge")
                            : undefined
                        }
                        description={item.description}
                        selected={item.value === model.currentValue}
                        disabled={readOnly}
                        onSelect={() => model.onSelect(item.value)}
                      />
                    ))}
                    {visible.length === 0 && (
                      <p className="px-2 py-3 text-sm text-muted-foreground">
                        {t("noModels")}
                      </p>
                    )}
                  </div>
                </ScrollArea>
              </>
            )}
          </section>
          {reasoning && (
            <section
              aria-label={reasoning.title}
              className="min-w-0 ps-2 sm:ps-4"
            >
              {!agentSwitcher && (
                <div className={cn(pickerColumnHeading, "justify-end")}>
                  <span
                    className="truncate text-xs text-muted-foreground"
                    title={model.currentLabel}
                  >
                    {modelShortLabel}
                  </span>
                </div>
              )}
              <div className="space-y-1.5">
                {settingOptions(reasoning).map((item) => (
                  <SettingsRow
                    key={item.value}
                    label={item.name}
                    description={item.description}
                    selected={item.value === reasoning.currentValue}
                    hint={
                      item.value === reasoning.recommendedValue
                        ? t("recommendedBadge")
                        : undefined
                    }
                    disabled={readOnly}
                    onSelect={() => reasoning.onSelect(item.value)}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
        {hasFooter && (
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t pt-2 md:py-2">
            {speeds.length > 0 && (
              <div
                role="group"
                aria-label={speed?.title ?? ultrafast?.title}
                className="flex flex-wrap items-center gap-0.5"
              >
                {speeds.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={item.selected}
                    disabled={readOnly}
                    title={item.description ?? undefined}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-interaction-hover focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-foreground disabled:opacity-45 sm:px-3 md:py-2"
                    onClick={item.onSelect}
                  >
                    <SpeedIcon speed={item.name} />
                    {item.name}
                  </button>
                ))}
              </div>
            )}
            {permission && (
              <PermissionPicker
                setting={permission}
                readOnly={readOnly}
                className="ms-auto max-w-full md:flex"
              />
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function PermissionPicker({
  setting,
  readOnly,
  className,
}: {
  setting: SessionSelectorSetting
  readOnly?: boolean
  className?: string
}) {
  const [expanded, setExpanded] = useState(false)
  const options = settingOptions(setting)
  const trigger = (
    <button
      type="button"
      aria-label={`${setting.title}: ${setting.currentLabel}`}
      title={setting.currentLabel}
      data-selector-control=""
      disabled={readOnly}
      className="inline-flex h-8 max-w-full min-w-0 items-center gap-1 rounded-lg bg-transparent px-2 text-xs hover:bg-interaction-hover focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
    >
      <span className="truncate">{setting.currentLabel}</span>
      {isFullAccessPermission(setting.currentValue) && (
        <ShieldAlert aria-hidden className="size-3 shrink-0" />
      )}
      <ChevronDown
        aria-hidden
        className={cn("size-3 shrink-0", expanded && "rotate-180")}
      />
    </button>
  )
  return (
    <div className={cn("min-w-0", className)}>
      <Popover open={expanded} onOpenChange={setExpanded}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent
          aria-label={setting.title}
          side="top"
          align="end"
          sideOffset={5}
          collisionPadding={8}
          className="w-[21rem] max-w-(--radix-popover-content-available-width) max-h-(--radix-popover-content-available-height) gap-1.5 overflow-y-auto overscroll-contain ui-selector-frame rounded-(--frame-radius) border p-(--frame-inset)"
        >
          {options.map((item) => {
            const selected = item.value === setting.currentValue
            return (
              <button
                key={item.value}
                type="button"
                aria-pressed={selected}
                disabled={readOnly}
                className="flex min-h-12 w-full shrink-0 items-center gap-2 rounded-(--frame-inner) px-2.5 py-2.5 text-start hover:bg-interaction-hover focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent"
                onClick={() => {
                  setting.onSelect(item.value)
                  setExpanded(false)
                }}
              >
                <span className="min-w-0 truncate font-medium">
                  {item.name}
                </span>
                {isFullAccessPermission(item.value) && (
                  <ShieldAlert
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                )}
                {selected && (
                  <Check aria-hidden className="ms-auto size-3.5 shrink-0" />
                )}
              </button>
            )
          })}
        </PopoverContent>
      </Popover>
    </div>
  )
}

function SettingsRow({
  label,
  provider,
  description,
  selected,
  hint,
  disabled,
  onSelect,
}: {
  label: string
  provider?: string | null
  description?: string | null
  selected: boolean
  hint?: string
  disabled?: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      title={description || label}
      className="flex min-h-8 w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-start text-sm hover:bg-interaction-hover focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-accent aria-pressed:font-medium disabled:cursor-default"
      onClick={onSelect}
    >
      <span className="min-w-0 flex-1 truncate">
        {label}
        {provider && (
          <span className="block truncate text-xs font-normal text-muted-foreground">
            {provider}
          </span>
        )}
      </span>
      {hint && (
        <span className="shrink-0 text-xs font-normal text-muted-foreground">
          {hint}
        </span>
      )}
      {selected && <Check aria-hidden className="size-3.5 shrink-0" />}
    </button>
  )
}
