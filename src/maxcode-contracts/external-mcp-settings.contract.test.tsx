import { cleanup, fireEvent, render, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import messages from "@/i18n/messages/en.json"
import { ExternalMcpSettings } from "@/components/settings/external-mcp-settings"
import type { ExternalMcpConfig } from "@/lib/api"

const h = vi.hoisted(() => ({ save: vi.fn(), copy: vi.fn() }))
vi.mock("@/lib/api", () => ({
  getExternalMcp: async () => ({
    config: {
      enabled: false,
      publicOrigin: null,
      projects: [],
      agents: [],
      readHistory: false,
    },
    hasToken: false,
    localPort: null,
  }),
  listAllFolderDetails: async () => [{ path: "/demo" }],
  acpListEnabledAgents: async () => [{ agent_type: "codex", name: "Codex" }],
  updateExternalMcp: h.save,
}))
vi.mock("@/lib/utils", async (original) => ({
  ...(await original<typeof import("@/lib/utils")>()),
  copyTextToClipboard: h.copy,
}))
afterEach(cleanup)
const t = messages.WebServiceSettings
it("requires explicit scope, uses only the saved HTTPS origin and copies a separate MCP credential", async () => {
  h.save.mockImplementation(async (config: ExternalMcpConfig) => ({
    config,
    hasToken: true,
    localPort: 43129,
    token: "new-mcp-secret",
  }))
  h.copy.mockResolvedValue(true)
  const page = (origin: string) => (
    <NextIntlClientProvider locale="en" messages={messages}>
      <ExternalMcpSettings port={3080} savedOrigin={origin} />
    </NextIntlClientProvider>
  )
  const v = render(page("http://example.org"))
  fireEvent.click(v.getByText(t.mcpTitle))
  fireEvent.click(await v.findByLabelText(t.mcpEnable))
  expect(v.getByLabelText(t.mcpPublic)).toBeDisabled()
  expect(v.getByText(t.mcpSave)).toBeDisabled()
  expect(v.queryByText("http://127.0.0.1:3080/mcp")).toBeNull()
  v.rerender(page("https://example.org"))
  fireEvent.click(v.getByLabelText(t.mcpPublic))
  fireEvent.click(v.getByLabelText("/demo"))
  fireEvent.click(v.getByLabelText("Codex"))
  expect(h.save).not.toHaveBeenCalled()
  fireEvent.click(v.getByText(t.mcpSave))
  await v.findByText(t.publicShareSaved)
  expect(v.getByText("http://127.0.0.1:43129/mcp")).toBeVisible()
  expect(h.save).toHaveBeenCalledWith(
    {
      enabled: true,
      publicOrigin: "https://example.org",
      projects: ["/demo"],
      agents: ["codex"],
      readHistory: false,
    },
    false
  )
  expect(v.queryByText("new-mcp-secret")).toBeNull()
  fireEvent.click(v.getByLabelText("Copy MCP Token"))
  await waitFor(() => expect(h.copy).toHaveBeenCalledWith("new-mcp-secret"))
  v.rerender(page("https://changed.example.org"))
  expect(v.getByLabelText(t.mcpPublic)).toHaveAttribute("aria-checked", "false")
  fireEvent.click(v.getByLabelText(t.mcpReset))
  fireEvent.click(v.getByText(t.mcpSave))
  await v.findByText(t.publicShareSaved)
  expect(h.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ publicOrigin: null }),
    true
  )
})
