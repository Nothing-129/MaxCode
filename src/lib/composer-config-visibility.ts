import { isModelConfigOption } from "@/lib/model-config-groups"
import type { SessionConfigOptionInfo } from "@/lib/types"

export function isReasoningConfigOption(option: SessionConfigOptionInfo) {
  return (
    option.category === "thought_level" ||
    [
      "reasoning_effort",
      "thought_level",
      "reasoning",
      "thinking_level",
      "effort",
      "thinking",
    ].includes(option.id.replace(/-/g, "_"))
  )
}

// All inline composers must consume the same pair. Without a model picker,
// the reasoning control stays available as a standalone option.
export function composerModelOptions(options: SessionConfigOptionInfo[]) {
  const model = options.find(
    (option) => option.kind.type === "select" && isModelConfigOption(option)
  )
  const reasoning = model && options.find(isReasoningConfigOption)
  return { model, reasoning }
}

export function isServiceTierConfigOption(option: SessionConfigOptionInfo) {
  return ["service_tier", "service-tier", "speed"].includes(option.id)
}

export function secondaryComposerConfig(option: SessionConfigOptionInfo) {
  if (option.id === "collaboration_mode") return "collaboration" as const
  if (["fast-mode", "fast_mode"].includes(option.id)) return "fast" as const
  return null
}

export function showComposerConfigInline(option: SessionConfigOptionInfo) {
  const secondary = secondaryComposerConfig(option)
  if (!secondary) return true
  const value = option.kind.current_value
  if (secondary === "collaboration")
    return value !== "default" && value !== "plan"
  return false
}

// Narrow composers share the inline settings, with Fast inside the model pane.
// Keep a standalone Fast entry when an agent does not offer a model picker.
export function showComposerConfigInSettings(
  option: SessionConfigOptionInfo,
  hasModelOption: boolean
) {
  if (secondaryComposerConfig(option) === "fast") return !hasModelOption
  return showComposerConfigInline(option)
}
