import { cleanup, fireEvent, render, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import messages from "@/i18n/messages/en.json"
import { ExternalMcpSettings } from "@/components/settings/external-mcp-settings"
import type { ExternalMcpConfig } from "@/lib/api"

const h = vi.hoisted(() => ({
  save: vi.fn(),
  copy: vi.fn(),
  grants: [] as string[],
}))
vi.mock("@/lib/api", () => ({
  getExternalMcp: async () => ({
    config: {
      enabled: false,
      publicOrigin: null,
      projects: h.grants,
      agents: [],
      readHistory: false,
    },
    hasToken: false,
    localPort: null,
  }),
  listOpenFolderDetails: async () => [
    {
      path: "/demo",
      name: "demo",
      alias: " 项目备注 ",
      parent_id: null,
      kind: "regular",
    },
    {
      path: "/plain",
      name: "plain",
      alias: null,
      parent_id: null,
      kind: "regular",
    },
    { path: "/run", name: "run", parent_id: 1, kind: "regular" },
    { path: "/scratch", name: "scratch", parent_id: null, kind: "chat" },
  ],
  acpListEnabledAgents: async () => [{ agent_type: "codex", name: "Codex" }],
  updateExternalMcp: h.save,
}))
vi.mock("@/lib/utils", async (original) => ({
  ...(await original<typeof import("@/lib/utils")>()),
  copyTextToClipboard: h.copy,
}))
afterEach(() => {
  h.grants = []
  vi.clearAllMocks()
  cleanup()
})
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
  expect(v.getByText(t.mcpTitle)).toBeVisible()
  fireEvent.click(await v.findByLabelText(t.mcpEnable))
  expect(v.getByLabelText(t.mcpPublic)).toBeDisabled()
  expect(v.getByText(t.mcpSave)).toBeDisabled()
  expect(v.queryByText("http://127.0.0.1:3080/mcp")).toBeNull()
  v.rerender(page("https://example.org"))
  fireEvent.click(v.getByLabelText(t.mcpPublic))
  expect(v.getByText("plain")).toBeVisible()
  expect(v.queryByText("/run")).toBeNull()
  expect(v.queryByText("/scratch")).toBeNull()
  expect(v.getByText("/demo")).toHaveAttribute("title", "/demo")
  fireEvent.click(v.getByText("项目备注"))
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

it("keeps existing grants outside the open roots separately revocable", async () => {
  h.grants = ["/demo", "/archived"]
  h.save.mockImplementation(async (config: ExternalMcpConfig) => ({
    config,
    hasToken: true,
    localPort: null,
  }))
  const v = render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ExternalMcpSettings port={3080} savedOrigin={null} />
    </NextIntlClientProvider>
  )
  expect(v.getByText(t.mcpTitle)).toBeVisible()
  fireEvent.click(await v.findByLabelText(t.mcpEnable))
  fireEvent.click(v.getByLabelText("Codex"))
  expect(v.getByText("/archived")).not.toBeVisible()
  fireEvent.click(v.getByText(t.mcpSave))
  await v.findByText(t.publicShareSaved)
  expect(h.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ projects: ["/demo", "/archived"] }),
    false
  )
  fireEvent.click(v.getByText(t.mcpOtherGrants, { exact: false }))
  expect(v.getByText("/archived")).toBeVisible()
  fireEvent.click(v.getByLabelText("/archived"))
  fireEvent.click(v.getByText(t.mcpSave))
  await v.findByText(t.publicShareSaved)
  expect(h.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ projects: ["/demo"] }),
    false
  )
  expect(v.queryByText("/archived")).toBeNull()
})

it("selects only matching open projects and preserves hidden grants", async () => {
  h.grants = ["/archived"]
  const v = render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ExternalMcpSettings port={3080} savedOrigin={null} />
    </NextIntlClientProvider>
  )
  fireEvent.click(await v.findByLabelText(t.mcpEnable))
  const input = v.getByRole("searchbox")
  const filter = (value: string) =>
    fireEvent.change(input, { target: { value } })
  filter("备注")
  expect(v.queryByText("plain")).toBeNull()
  fireEvent.click(v.getByText("Select all"))
  expect(v.getByText("2 selected")).toBeVisible()
  filter("/PLAIN")
  fireEvent.click(v.getByText("Select all"))
  expect(v.getByText("3 selected")).toBeVisible()
  fireEvent.click(v.getByText("Clear"))
  filter("no-match")
  expect(v.getByText("Select all")).toBeDisabled()
  filter("")
  expect(v.getByText("2 selected")).toBeVisible()
  expect(v.getByLabelText(/项目备注/)).toBeChecked()
  expect(v.getByLabelText(/plain/)).not.toBeChecked()
})

it("names both grant groups and keeps their selection counts independent", async () => {
  const page = render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ExternalMcpSettings port={null} savedOrigin={null} />
    </NextIntlClientProvider>
  )
  const panel = page.getByRole("region", { name: t.mcpTitle })
  expect(panel).toHaveAttribute("id", "web-mcp")
  const toggle = await page.findByRole("switch", { name: t.mcpEnable })
  expect(toggle).toHaveAccessibleDescription(t.mcpHint)
  fireEvent.click(toggle)
  expect(page.getByText(t.mcpStopped)).toBeVisible()
  const projects = page.getByRole("group", { name: t.mcpProjects })
  const agents = page.getByRole("group", { name: t.mcpAgents })
  fireEvent.click(page.getByText("Select all"))
  expect(projects).toHaveTextContent("2 selected")
  expect(agents).toHaveTextContent("0 selected")
  expect(page.getByRole("button", { name: t.mcpSave })).toBeDisabled()
  fireEvent.click(page.getByRole("checkbox", { name: "Codex" }))
  expect(agents).toHaveTextContent("1 selected")
  expect(projects).toHaveTextContent("2 selected")
  expect(page.getByRole("button", { name: t.mcpSave })).toBeEnabled()
  expect(h.save).not.toHaveBeenCalled()
})
