import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import { McpSettings } from "@/components/settings/mcp-settings"
import messages from "@/i18n/messages/en.json"
import type { LocalMcpSourceWarning } from "@/lib/types"

const h = vi.hoisted(() => ({
  save: vi.fn(),
  install: vi.fn(),
  warnings: [] as LocalMcpSourceWarning[],
}))

vi.mock("@/lib/api", () => ({
  mcpScanLocal: async () => ({
    warnings: h.warnings,
    servers: [
      {
        id: "Files",
        apps: ["codex", "pi", "gemini"],
        spec: { type: "stdio", command: "files" },
      },
      {
        id: "Docs",
        apps: ["grok"],
        spec: { type: "http", url: "https://docs.example.org" },
      },
    ],
  }),
  mcpListMarketplaces: async () => [{ id: "registry", name: "Registry" }],
  mcpSearchMarketplace: async () => [
    { provider_id: "registry", server_id: "tools", name: "Tools" },
  ],
  mcpGetMarketplaceServerDetail: async () => ({
    provider_id: "registry",
    server_id: "tools",
    name: "Tools",
    protocols: ["http"],
    install_options: [
      {
        id: "http",
        protocol: "http",
        label: "HTTP",
        parameters: [],
        spec: { type: "http", url: "https://example.org" },
      },
    ],
  }),
  mcpUpsertLocalServer: h.save,
  mcpInstallFromMarketplace: h.install,
  mcpRemoveServer: vi.fn(),
}))

afterEach(() => {
  h.warnings = []
  vi.clearAllMocks()
  cleanup()
})

const t = messages.McpSettings
async function openSettings() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <McpSettings />
    </NextIntlClientProvider>
  )
  await screen.findByRole("heading", { name: "Files" })
  return userEvent.setup()
}

it("keeps the filtered local editor and draft separate from the marketplace", async () => {
  const user = await openSettings()
  const filter = screen.getByRole("searchbox", {
    name: t.local.filterPlaceholder,
  })
  fireEvent.change(filter, { target: { value: "docs" } })
  expect(screen.queryByRole("button", { name: /^Files/ })).toBeNull()
  await user.click(screen.getByRole("button", { name: /^Docs/ }))
  const editor = screen.getByLabelText(t.local.configJson)
  const value = JSON.stringify({ type: "http", url: "https://new.example.org" })
  fireEvent.change(editor, { target: { value } })
  await user.click(screen.getByRole("tab", { name: t.tabs.market }))
  await screen.findByRole("heading", { name: "Tools" })
  expect(screen.queryByRole("heading", { name: "Docs" })).toBeNull()
  await user.click(screen.getByRole("button", { name: t.actions.install }))
  const modal = within(screen.getByRole("dialog"))
  expect(modal.getAllByRole("checkbox", { checked: true })).toHaveLength(6)
  expect(modal.getByRole("combobox")).toHaveTextContent(/^HTTP$/)
  await user.click(modal.getByRole("button", { name: t.actions.cancel }))
  await user.click(screen.getByRole("tab", { name: t.tabs.local }))
  expect(screen.getByRole("button", { name: /^Docs/ })).toHaveAttribute(
    "aria-current",
    "true"
  )
  expect(screen.getByRole("searchbox")).toHaveValue("docs")
  expect(screen.getByLabelText(t.local.configJson)).toHaveValue(value)
  expect(h.install).not.toHaveBeenCalled()
  expect(h.save).not.toHaveBeenCalled()
})

it("offers supported MCP targets and retains existing scan-only assignments on save", async () => {
  const user = await openSettings()
  expect(screen.getAllByRole("checkbox")).toHaveLength(6)
  expect(screen.queryByRole("checkbox", { name: /Pi|Gemini/i })).toBeNull()
  expect(screen.getByRole("checkbox", { name: "Codex CLI" })).toBeChecked()
  await user.click(screen.getByRole("checkbox", { name: "Grok" }))
  await user.click(screen.getByRole("button", { name: t.actions.save }))
  await waitFor(() =>
    expect(h.save).toHaveBeenCalledWith({
      serverId: "Files",
      spec: { type: "stdio", command: "files" },
      apps: ["codex", "grok", "pi", "gemini"],
    })
  )
})

it("keeps the unreadable-source warning and write block in both local forms", async () => {
  h.warnings = [{ app: "pi", message: "unreadable" }]
  const user = await openSettings()
  expect(screen.getByText(t.local.saveBlockedByUnreadableSource)).toBeVisible()
  expect(screen.getByRole("button", { name: t.actions.save })).toBeDisabled()
  await user.click(screen.getByRole("button", { name: t.actions.newMcp }))
  expect(screen.getByLabelText(t.local.serverIdLabel)).toBeVisible()
  expect(screen.getByText(t.local.saveBlockedByUnreadableSource)).toBeVisible()
  expect(screen.getByRole("button", { name: t.actions.create })).toBeDisabled()
  fireEvent.change(screen.getByLabelText(t.local.configJson), {
    target: { value: '{"type":"http","env":{"X":"value"}}' },
  })
  expect(screen.getByText(t.local.envOnRemoteWarning)).toBeVisible()
  expect(h.save).not.toHaveBeenCalled()
})
