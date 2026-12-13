import type { SessionConfigOptionInfo } from "@/lib/types"

export const CODEX_FAST_OPTIONS = ["fast-mode", "fast_mode"]
export const CODEX_ULTRAFAST_OPTION = "ultrafast-mode"

export function isCodexSpeedOption(id: string) {
  return CODEX_FAST_OPTIONS.includes(id) || id === CODEX_ULTRAFAST_OPTION
}

export function speedEnabled(value: string | boolean | undefined) {
  return value === true || value === "true" || value === "on"
}

// Older catalogs use on/off selects, while App Server uses boolean switches.
// Read either spelling of Fast, then return the current catalog's wire value.
export function codexSpeedOverride(
  option: SessionConfigOptionInfo,
  values: Record<string, string>,
  fallback?: string
): string | undefined {
  const { id, kind } = option
  const fast = CODEX_FAST_OPTIONS.includes(id)
    ? (values["fast-mode"] ?? values.fast_mode)
    : undefined
  const saved = values[id] ?? fast ?? fallback
  if (saved == null || !["true", "false", "on", "off"].includes(saved))
    return saved
  const enabled = speedEnabled(saved)
  if (kind.type === "boolean") return String(enabled)
  const alternate = enabled ? "on" : "off"
  const matches = (item: { value: string }) => item.value === alternate
  return kind.options.some(matches) ||
    kind.groups.some((group) => group.options.some(matches))
    ? alternate
    : String(enabled)
}
