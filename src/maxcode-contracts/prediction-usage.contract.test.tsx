import { render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import { PredictionUsageDetails } from "@/components/chat/prediction-usage-details"
import messages from "@/i18n/messages/en.json"
import { getPredictionUsage } from "@/lib/api"

vi.mock("@/lib/api", () => ({
  getPredictionUsage: vi.fn(),
  opencodeProviderCatalog: async () => [
    {
      id: "openai",
      models: [
        { id: "gpt-test", cost_in: 10, cost_cache_read: 1, cost_out: 20 },
      ],
    },
  ],
}))
vi.mock("@/lib/platform", () => ({ subscribe: async () => () => {} }))
const row = {
  model: "gpt-test",
  requests: 2,
  measured: 1,
  input_tokens: 1000,
  cached_input_tokens: 800,
  output_tokens: 10,
}
function show() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PredictionUsageDetails conversationId={42} />
    </NextIntlClientProvider>
  )
}
it("prices only uncached input at full price and exposes incomplete coverage", async () => {
  vi.mocked(getPredictionUsage).mockResolvedValueOnce([
    { ...row, model: "ccs-cpa/gpt-test" },
  ])
  show()
  expect(await screen.findByText("$0.0030")).toBeVisible()
  expect(screen.getByText("ccs-cpa/gpt-test")).toBeVisible()
  expect(screen.getByText("80.0%")).toBeVisible()
  expect(screen.getByText(/1 of 2 responses/)).toBeVisible()
  expect(screen.getByText("1,010")).toBeVisible()
  expect(getPredictionUsage).toHaveBeenCalledWith(42)
})
it("does not present missing usage as a free prediction", async () => {
  vi.mocked(getPredictionUsage).mockResolvedValueOnce([
    {
      ...row,
      measured: 0,
      input_tokens: 0,
      cached_input_tokens: 0,
      output_tokens: 0,
    },
  ])
  show()
  await waitFor(() =>
    expect(screen.getByText(/0 of 2 responses/)).toBeVisible()
  )
  expect(screen.getByText("--")).toBeVisible()
  expect(screen.queryByText(/\$/)).toBeNull()
})
