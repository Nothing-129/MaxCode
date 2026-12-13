import { isReasoningConfigOption } from "@/lib/composer-config-visibility"
import { beforeEach, expect, it } from "vitest"
import { renderHook } from "@testing-library/react"
import { isFastModeEnabled } from "@/components/chat/model-fast-mode"
import {
  persistedSelectorPreview,
  useConversationSelectorPreview,
} from "@/hooks/use-conversation-selector-preview"
import {
  applySavedConfigPreferences,
  getSavedPrefsForConnect,
  saveConfigPreference,
} from "@/lib/selector-prefs-storage"
import type { SessionConfigOptionInfo } from "@/lib/types"

beforeEach(() => localStorage.clear())

it("shows each conversation's own Fast state while switching and reconnecting", () => {
  const fast = (value: string): SessionConfigOptionInfo[] => [
    {
      id: "fast-mode",
      name: "Fast mode",
      kind: {
        type: "select",
        current_value: value,
        options: [
          { value: "on", name: "On" },
          { value: "off", name: "Off" },
        ],
        groups: [],
      },
    },
  ]
  const base = {
    agentType: "codex",
    workingDir: "/project",
    conversationId: 1,
    ready: true,
    configOptions: fast("off"),
  }
  const first = renderHook(useConversationSelectorPreview, {
    initialProps: base,
  })
  first.unmount()
  const second = renderHook(useConversationSelectorPreview, {
    initialProps: { ...base, conversationId: 2, configOptions: fast("on") },
  })
  second.unmount()

  const reopened = renderHook(useConversationSelectorPreview, {
    initialProps: { ...base, ready: false, configOptions: fast("on") },
  })
  expect(isFastModeEnabled(reopened.result.current?.[0])).toBe(false)
  reopened.rerender({ ...base, conversationId: 2, ready: false })
  expect(isFastModeEnabled(reopened.result.current?.[0])).toBe(true)
  reopened.rerender({ ...base, ready: true })
  expect(isFastModeEnabled(reopened.result.current?.[0])).toBe(false)
})

it("keeps Codex Fast as a new-session default but never sends it to an existing conversation", () => {
  saveConfigPreference("codex", "model", "gpt-6.1-terra")
  saveConfigPreference("codex", "fast-mode", "on")
  saveConfigPreference("codex", "fast_mode", "true")
  saveConfigPreference("codex", "approval_policy", "never")

  expect(getSavedPrefsForConnect("codex").configValues).toEqual({
    model: "gpt-6.1-terra",
    "fast-mode": "on",
    fast_mode: "true",
    approval_policy: "never",
  })
  expect(getSavedPrefsForConnect("codex", true).configValues).toBeNull()

  // Re-reading during a slow reconnect must not replay another tab's edit.
  saveConfigPreference("codex", "fast-mode", "off")
  expect(getSavedPrefsForConnect("codex", true).configValues).toBeNull()

  saveConfigPreference("claude_code", "fast-mode", "on")
  expect(getSavedPrefsForConnect("claude_code", true).configValues).toEqual({
    "fast-mode": "on",
  })
})

it("shows the saved Fast state from the conversation rather than the cached catalog", () => {
  const catalog: SessionConfigOptionInfo[] = [
    {
      id: "fast-mode",
      name: "Fast mode",
      kind: {
        type: "select",
        current_value: "on",
        options: [
          { value: "on", name: "On" },
          { value: "off", name: "Off" },
        ],
        groups: [],
      },
    },
  ]
  const old = persistedSelectorPreview({ "fast-mode": "off" }, catalog)
  const newer = persistedSelectorPreview({ "fast-mode": "on" }, catalog)
  expect(isFastModeEnabled(old?.[0])).toBe(false)
  expect(isFastModeEnabled(newer?.[0])).toBe(true)
  expect(
    isFastModeEnabled(
      persistedSelectorPreview({ "fast-mode": "true" }, null)?.[0]
    )
  ).toBe(true)

  saveConfigPreference("codex", "fast-mode", "on")
  expect(
    isFastModeEnabled(applySavedConfigPreferences("codex", catalog)?.[0])
  ).toBe(true)

  const booleanCatalog: SessionConfigOptionInfo[] = [
    {
      id: "fast-mode",
      name: "Fast mode",
      kind: { type: "boolean", current_value: false },
    },
  ]
  expect(
    isFastModeEnabled(applySavedConfigPreferences("codex", booleanCatalog)?.[0])
  ).toBe(true)
  saveConfigPreference("codex", "fast-mode", "true")
  const selectOff = [
    { ...catalog[0], kind: { ...catalog[0].kind, current_value: "off" } },
  ] as SessionConfigOptionInfo[]
  expect(
    isFastModeEnabled(applySavedConfigPreferences("codex", selectOff)?.[0])
  ).toBe(true)
})

it("keeps only the latest enabled Codex speed and does not replay it into other conversations", () => {
  saveConfigPreference("codex", "fast-mode", "true")
  saveConfigPreference("codex", "ultrafast-mode", "on")
  expect(getSavedPrefsForConnect("codex").configValues).toEqual({
    "ultrafast-mode": "on",
  })
  expect(getSavedPrefsForConnect("codex", true).configValues).toBeNull()

  saveConfigPreference("codex", "fast-mode", "true")
  expect(getSavedPrefsForConnect("codex").configValues).toEqual({
    "fast-mode": "true",
  })
})

it("keeps a saved Fast toggle out of the reasoning slot before the catalog arrives", () => {
  const preview = persistedSelectorPreview(
    { "fast-mode": "true", model: "gpt-6.2-sol", reasoning_effort: "ultra" },
    null,
    null,
    "codex"
  )
  expect(preview?.find(isReasoningConfigOption)?.id).toBe("reasoning_effort")
  expect(preview?.[0].kind).toEqual({ type: "boolean", current_value: true })
})

it.each(["fast-mode", "fast_mode", "ultrafast-mode"])(
  "reads an older %s on value with a boolean catalog",
  (id) => {
    const preview = persistedSelectorPreview(
      { [id]: "on" },
      [{ id, name: id, kind: { type: "boolean", current_value: false } }],
      null,
      "codex"
    )
    expect(isFastModeEnabled(preview?.[0])).toBe(true)
  }
)

it("does not keep a cached Ultrafast selection after choosing Fast in a draft", () => {
  const options: SessionConfigOptionInfo[] = [
    {
      id: "fast-mode",
      name: "Fast",
      kind: { type: "boolean", current_value: false },
    },
    {
      id: "ultrafast-mode",
      name: "Ultrafast",
      kind: { type: "boolean", current_value: true },
    },
  ]
  saveConfigPreference("codex", "fast_mode", "on")
  const current = () =>
    applySavedConfigPreferences("codex", options)?.map(
      (o) => o.kind.current_value
    )
  expect(current()).toEqual([true, false])
  saveConfigPreference("codex", "fast-mode", "false")
  expect(current()).toEqual([false, false])
  saveConfigPreference("codex", "ultrafast-mode", "true")
  expect(current()).toEqual([false, true])
  expect(options[1].kind.current_value).toBe(true)
})

it("uses the last Fast edit when its id changes between catalogs", () => {
  saveConfigPreference("codex", "fast-mode", "true")
  saveConfigPreference("codex", "fast_mode", "off")
  const prefs = getSavedPrefsForConnect("codex").configValues
  expect(prefs?.["fast-mode"] ?? prefs?.fast_mode).toBe("off")
})
