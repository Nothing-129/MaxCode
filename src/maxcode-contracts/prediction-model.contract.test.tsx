import { readFileSync } from "node:fs"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { PredictionModelSettings } from "@/components/settings/prediction-model-settings"
import messages from "@/i18n/messages/en.json"
import {
  clientSuggestion,
  DEFAULT_PREDICTION_PROMPT,
  subscribePredictionSettings,
  type PredictionSettings,
} from "@/lib/prediction-model"
import { acpPrompt } from "@/lib/api"

const transport = vi.hoisted(() => ({
  call: vi.fn(),
  subscribe: vi.fn(),
  onReconnect: vi.fn(),
}))
vi.mock("@/lib/transport", () => ({ getTransport: () => transport }))
const key = "maxcode.prediction-model.v1"
const view: PredictionSettings = {
  revision: "a",
  enabled: true,
  baseUrl: "https://example.invalid/v1",
  model: "reply",
  prompt: "next",
  apiKeyConfigured: true,
  headers: { "X-Client": "" },
  params: { temperature: 0.2 },
}
let server: PredictionSettings | null
beforeEach(() => {
  vi.clearAllMocks()
  server = null
  transport.subscribe.mockResolvedValue(() => {})
  transport.call.mockImplementation(async (method, body) => {
    if (method === "get_prediction_model") return server
    if (method === "test_prediction_model") return "draft"
    if (method === "update_prediction_model") {
      server = {
        ...view,
        revision: String(Number(server?.revision || 0) + 1),
        enabled: body.enabled ?? server?.enabled ?? false,
      }
      return server
    }
  })
})
afterEach(() => {
  localStorage.removeItem(key)
  vi.unstubAllGlobals()
})
async function show() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PredictionModelSettings />
    </NextIntlClientProvider>
  )
  const toggle = screen.getByRole("switch", { name: /all 7 agents/ })
  await waitFor(() => expect(toggle).toBeEnabled())
  return toggle
}
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

it("starts blank and disabled; tests do not save, and prompts never carry credentials", async () => {
  const toggle = await show()
  expect(DEFAULT_PREDICTION_PROMPT).toBe(
    readFileSync(
      "src-tauri/src/acp/connection/codex/suggestion-prompt.txt",
      "utf8"
    )
  )
  expect(toggle).not.toBeChecked()
  fireEvent.click(toggle)
  expect(screen.getByRole("alert")).toHaveTextContent(/Save a valid/)
  fill("API base URL", view.baseUrl)
  fill("Model", "reply")
  fill("API Key", "secret")
  fill("Prediction prompt", "custom")
  fireEvent.click(screen.getByText("Restore default"))
  expect(screen.getByLabelText("Prediction prompt")).toHaveValue(
    DEFAULT_PREDICTION_PROMPT
  )
  fireEvent.click(screen.getByText("Test"))
  expect(await screen.findByText(/Test passed/)).toBeVisible()
  expect(server).toBeNull()
  fireEvent.click(screen.getByText("Save"))
  await waitFor(() => expect(screen.getByLabelText("API Key")).toHaveValue(""))
  expect(transport.call).toHaveBeenCalledWith(
    "update_prediction_model",
    expect.objectContaining({
      revision: null,
      config: expect.objectContaining({ apiKey: "secret" }),
    })
  )
  expect(localStorage.getItem(key)).toBeNull()
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle).toBeChecked())
  await acpPrompt("connection", [{ type: "text", text: "hello" }])
  expect(transport.call).toHaveBeenLastCalledWith(
    "acp_prompt",
    expect.not.objectContaining({ prediction: expect.anything() })
  )
})

it.each([true, false])(
  "automatically seeds the desktop workspace once, preserving enabled=%s without opening settings",
  async (enabled) => {
    vi.stubGlobal("maxcodeElectron", {})
    const config = {
      baseUrl: "http://127.0.0.1:8317/v1",
      model: "deepseek-v4-flash",
      apiKey: "old-key",
      prompt: "my prompt",
      headers: { "X-Client": "private" },
      params: { temperature: 0.2, reasoning: { effort: "low" } },
    }
    const original = JSON.stringify({ ...config, clientId: "old", enabled })
    localStorage.setItem(key, original)
    const listener = vi.fn()
    const stop = subscribePredictionSettings(listener)
    try {
      await waitFor(() =>
        expect(listener).toHaveBeenCalledWith(
          expect.objectContaining({ enabled })
        )
      )
      expect(transport.call).toHaveBeenCalledWith("update_prediction_model", {
        revision: null,
        enabled,
        config,
      })
      await transport.onReconnect.mock.calls[0][0]()
      expect(
        transport.call.mock.calls.filter(
          ([method]) => method === "update_prediction_model"
        )
      ).toHaveLength(1)
      expect(localStorage.getItem(key)).toBe(original)
    } finally {
      stop()
    }
  }
)

it("imports browser settings only on confirmation and preserves the original even after success", async () => {
  const legacy = {
    ...view,
    clientId: "local",
    apiKey: "legacy-key",
    headers: { "X-Client": "private" },
  }
  localStorage.setItem(key, JSON.stringify(legacy))
  const toggle = await show()
  expect(screen.getByLabelText("Model")).toHaveValue("reply")
  expect(transport.call.mock.calls).toEqual([["get_prediction_model", {}]])
  transport.call.mockRejectedValueOnce(new Error("offline"))
  fireEvent.click(toggle)
  expect(await screen.findByRole("alert")).toHaveTextContent(/Save failed/)
  expect(toggle).not.toBeChecked()
  expect(localStorage.getItem(key)).toBeTruthy()
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle).toBeChecked())
  expect(transport.call).toHaveBeenLastCalledWith("update_prediction_model", {
    revision: null,
    enabled: true,
    config: expect.objectContaining({ apiKey: "legacy-key" }),
  })
  expect(localStorage.getItem(key)).toBe(JSON.stringify(legacy))
  expect(screen.getByLabelText("API Key")).toHaveValue("")
})

it("prefers the server, watches remote changes and reconnects, toggles without submitting edits", async () => {
  vi.stubGlobal("maxcodeElectron", {})
  server = { ...view, revision: "1" }
  localStorage.setItem(
    key,
    JSON.stringify({
      ...view,
      clientId: "legacy",
      apiKey: "private",
      model: "local",
    })
  )
  const toggle = await show()
  expect(screen.getByLabelText("Model")).toHaveValue("reply")
  expect(screen.getByLabelText("API Key")).toHaveValue("")
  expect(screen.getByLabelText("Request headers 1 value")).toHaveValue("")
  expect(clientSuggestion("draft", "1")).toBe("draft")
  fill("Model", "editing")
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle).not.toBeChecked())
  expect(transport.call).toHaveBeenLastCalledWith("update_prediction_model", {
    revision: "1",
    enabled: false,
  })
  expect(screen.getByLabelText("Model")).toHaveValue("editing")
  expect(clientSuggestion("draft", "1")).toBeNull()
  server = { ...view, revision: "3", model: "remote" }
  expect(transport.subscribe).toHaveBeenCalledWith(
    "prediction-model://changed",
    expect.any(Function)
  )
  await act(async () => {
    await transport.subscribe.mock.calls[0][1]("3")
  })
  expect(toggle).toBeChecked()
  expect(screen.getByLabelText("Model")).toHaveValue("editing")
  expect(clientSuggestion("draft", "3")).toBe("draft")
  server = { ...view, revision: "4", enabled: false }
  await act(async () => {
    await transport.onReconnect.mock.calls[0][0]()
  })
  expect(toggle).not.toBeChecked()
  expect(clientSuggestion("draft", "3")).toBeNull()
  expect(clientSuggestion("native")).toBe("native")
})
