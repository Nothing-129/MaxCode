import { readFileSync } from "node:fs"
import { fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import { PredictionModelSettings } from "@/components/settings/prediction-model-settings"
import messages from "@/i18n/messages/en.json"
import {
  activePredictionModel,
  clientSuggestion,
  DEFAULT_PREDICTION_PROMPT,
} from "@/lib/prediction-model"

const call = vi.hoisted(() => vi.fn())
vi.mock("@/lib/transport", () => ({ getTransport: () => ({ call }) }))
afterEach(() => localStorage.removeItem("maxcode.prediction-model.v1"))
function show() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PredictionModelSettings />
    </NextIntlClientProvider>
  )
}
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
it("starts disabled with blank credentials and the original codex-acp prompt", () => {
  show()
  expect(DEFAULT_PREDICTION_PROMPT).toBe(
    readFileSync(
      "src-tauri/src/acp/connection/codex/suggestion-prompt.txt",
      "utf8"
    )
  )
  expect(screen.getByRole("switch")).not.toBeChecked()
  for (const key of ["API base URL", "Model", "API Key"])
    expect(screen.getByLabelText(key)).toHaveValue("")
  fill("Prediction prompt", "custom")
  fireEvent.click(screen.getByText("Restore default"))
  expect(screen.getByLabelText("Prediction prompt")).toHaveValue(
    DEFAULT_PREDICTION_PROMPT
  )
  fireEvent.click(screen.getByRole("switch"))
  fireEvent.click(screen.getByText("Save"))
  expect(screen.getByRole("alert")).toBeVisible()
  expect(activePredictionModel()).toBeUndefined()
})
it("tests unsaved settings, persists locally and rejects another client's suggestion", async () => {
  const view = show()
  fireEvent.click(screen.getByRole("switch"))
  fill("API base URL", "https://example.invalid/v1/")
  fill("Model", "reply")
  fill("API Key", "secret")
  fill("Prediction prompt", "custom")
  fireEvent.click(screen.getByText("Add header"))
  fill("Request headers 1 key", "X-Test")
  fill("Request headers 1 value", "local")
  fireEvent.click(screen.getByText("Add parameter"))
  fill("Request parameters 1 key", "temperature")
  fill("Request parameters 1 value", "0.2")
  const expected = {
    baseUrl: "https://example.invalid/v1",
    model: "reply",
    apiKey: "secret",
    prompt: "custom",
    headers: { "X-Test": "local" },
    params: { temperature: 0.2 },
  }
  call.mockResolvedValueOnce("draft")
  fireEvent.click(screen.getByText("Test"))
  expect(await screen.findByText(/Test passed/)).toBeVisible()
  expect(call).toHaveBeenCalledWith(
    "test_prediction_model",
    expect.objectContaining(expected)
  )
  expect(activePredictionModel()).toBeUndefined()
  fireEvent.click(screen.getByText("Save"))
  expect(activePredictionModel()).toMatchObject(expected)
  const id = activePredictionModel()!.clientId
  expect(clientSuggestion("draft", id)).toBe("draft")
  expect(clientSuggestion("draft", "other")).toBeNull()
  view.unmount()
  show()
  expect(screen.getByLabelText("Prediction prompt")).toHaveValue("custom")
  expect(screen.getByLabelText("Request headers 1 value")).toHaveValue("local")
  fill("API base URL", "https://other.invalid/v1")
  expect(screen.getByLabelText("API Key")).toHaveValue("")
  expect(screen.getByLabelText("Request headers 1 value")).toHaveValue("")
  fireEvent.click(screen.getByRole("switch"))
  fireEvent.click(screen.getByText("Save"))
  expect(activePredictionModel()).toBeUndefined()
  expect(clientSuggestion("draft", id)).toBeNull()
})
