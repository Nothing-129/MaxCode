import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, vi } from "vitest"

import {
  getSavedPrefsForConnect,
  saveConfigPreference,
} from "@/lib/selector-prefs-storage"
import register from "../../src-tauri/src/acp/connection/pi_fast.js"

it("applies the model speed tiers equally across Pi providers", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi fast "))
  const marker = join(dir, "priority")
  vi.stubEnv("MAXCODE_PI_FAST", marker)
  try {
    writeFileSync(
      marker + ".models",
      JSON.stringify({
        "gpt-6.3-astra": ["priority"],
        "gpt-6.2-sol": ["priority", "ultrafast"],
        "future-model": ["ultrafast"],
      })
    )
    const on = vi.fn()
    register({ on })
    expect(on).toHaveBeenCalledWith(
      "before_provider_request",
      expect.any(Function)
    )
    const hook = on.mock.calls[0][1]
    const payload = { reasoning: { effort: "max" } }
    const request = (provider: string, id: string) =>
      hook({ payload }, { model: { provider, id } })
    expect(request("openai-codex", "gpt-6.3-astra")).toBeUndefined()
    writeFileSync(marker, "priority")
    for (const id of ["gpt-6.3-astra", "gpt-6.2-sol"]) {
      expect(request("openai-codex", id)).toEqual({
        ...payload,
        service_tier: "priority",
      })
      expect(request("cpa", id)).toEqual(request("openai-codex", id))
    }
    expect(request("openai-codex", "unknown")).toBeUndefined()
    expect(request("third-party", "future-model")).toBeUndefined()
    writeFileSync(marker, "ultrafast")
    for (const provider of ["openai-codex", "cpa", "third-party"]) {
      expect(request(provider, "gpt-6.2-sol")).toEqual({
        ...payload,
        service_tier: "ultrafast",
      })
      expect(request(provider, "future-model")).toEqual({
        ...payload,
        service_tier: "ultrafast",
      })
      expect(request(provider, "gpt-6.3-astra")).toBeUndefined()
      expect(request(provider, "deepseek-flash")).toBeUndefined()
    }
    expect(payload).not.toHaveProperty("service_tier")
    rmSync(marker)
    expect(request("openai-codex", "gpt-6.2-sol")).toBeUndefined()
  } finally {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("only seeds new Pi chats from the most recent speed choice", () => {
  localStorage.clear()
  saveConfigPreference("pi", "service_tier", "priority")
  expect(getSavedPrefsForConnect("pi").configValues?.service_tier).toBe(
    "priority"
  )
  expect(
    getSavedPrefsForConnect("pi", true).configValues?.service_tier
  ).toBeUndefined()
})
