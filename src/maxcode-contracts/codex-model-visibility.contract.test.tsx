import { fireEvent, render, screen, within } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import { ChatInput } from "@/components/chat/chat-input"
import { CodexModelListEditor } from "@/components/settings/codex-model-list-editor"
import { CodexModelVisibility } from "@/components/settings/codex-model-visibility"
import messages from "@/i18n/messages/en.json"
import {
  resetSelectorsCache,
  updateCachedSelectors,
} from "@/lib/selectors-cache-storage"
import type { SessionConfigOptionInfo } from "@/lib/types"

vi.mock("@/lib/transport", () => ({
  getTransport: () => ({
    subscribe: async () => () => {},
    call: async (command: string) =>
      command === "codex_bundled_catalog"
        ? [
            { slug: "basic" },
            { slug: "removed" },
            { slug: "retired", visibility: "hide" },
          ]
        : [],
  }),
}))

afterEach(() => {
  localStorage.removeItem("maxcode:codex-hidden-models")
  localStorage.removeItem("maxcode:selectors-cache:v1")
  resetSelectorsCache()
})

const models = (...ids: string[]): SessionConfigOptionInfo[] => [
  {
    id: "model",
    name: "Model",
    kind: {
      type: "select",
      current_value: ids[0],
      groups: [],
      options: ids.map((value) => ({ value, name: value })),
    },
  },
]

it("searches labels and exact IDs without changing the total or duplicating equivalent names", () => {
  updateCachedSelectors("codex", { configOptions: models("basic") })
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CodexModelVisibility
        config={{
          customs: [
            { slug: "sample-plus", displayName: "Sample Plus", base: "basic" },
            { slug: "vendor/v2", displayName: "Studio", base: "basic" },
          ],
        }}
      />
    </NextIntlClientProvider>
  )
  fireEvent.click(screen.getByText("Model visibility"))
  expect(screen.getByTitle("sample-plus")).toHaveTextContent(/^Sample Plus$/)
  expect(screen.getByText("vendor/v2")).toBeVisible()
  const input = screen.getByRole("searchbox", { name: "Search models" })
  const filter = (value: string) =>
    fireEvent.change(input, { target: { value } })
  filter(" VENDOR/")
  fireEvent.click(screen.getByRole("switch"))
  expect(screen.getByText("2/3 shown")).toBeVisible()
  filter("studio")
  expect(screen.getByRole("switch")).not.toBeChecked()
  filter("missing")
  expect(screen.getByText("No models found")).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: "Show all models" }))
  filter("")
  expect(screen.getAllByRole("switch", { checked: true })).toHaveLength(3)
  expect(screen.getByText("3/3 shown")).toBeVisible()
})

it("hides only the chat choice, retaining the active model and showing newly advertised IDs", () => {
  const change = vi.fn()
  updateCachedSelectors("codex", { configOptions: models("Alpha", "Beta") })
  function view(ids: string[], agentType: "codex" | "claude_code" = "codex") {
    return (
      <NextIntlClientProvider locale="en" messages={messages}>
        <CodexModelVisibility />
        <ChatInput
          agentType={agentType}
          status="connected"
          promptCapabilities={{
            image: false,
            audio: false,
            embedded_context: false,
          }}
          onSend={vi.fn()}
          onCancel={vi.fn()}
          configOptions={models(...ids)}
          onConfigOptionChange={change}
        />
      </NextIntlClientProvider>
    )
  }
  const first = render(view(["Alpha", "Beta"]))
  fireEvent.click(screen.getByText("Model visibility"))
  fireEvent.click(screen.getByRole("switch", { name: "Alpha" }))
  expect(screen.getByText("1/2 shown")).toBeVisible()
  expect(change).not.toHaveBeenCalled()
  expect(screen.getByRole("button", { name: "Alpha" })).toBeVisible()
  first.unmount()
  const ids = ["Alpha", "Beta", "Gamma"]
  const next = render(view(ids))
  fireEvent.click(screen.getByRole("button", { name: "Alpha" }))
  const picker = within(screen.getByRole("dialog"))
  expect(picker.queryByRole("button", { name: "Alpha" })).toBeNull()
  expect(picker.getByRole("button", { name: "Gamma" })).toBeVisible()
  fireEvent.change(picker.getByRole("searchbox"), {
    target: { value: "Alpha" },
  })
  fireEvent.keyDown(picker.getByRole("searchbox"), { key: "Enter" })
  expect(change).not.toHaveBeenCalled()
  next.unmount()
  const other = render(view(ids, "claude_code"))
  fireEvent.click(screen.getByRole("button", { name: "Alpha" }))
  expect(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Alpha" })
  ).toBeVisible()
  other.unmount()
  render(view(ids))
  fireEvent.click(screen.getByText("Model visibility"))
  fireEvent.click(screen.getByRole("button", { name: "Show all models" }))
  fireEvent.click(screen.getByRole("button", { name: "Alpha" }))
  expect(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Alpha" })
  ).toBeVisible()
})

it("offers listed CLI models and custom IDs before chat without mutating the catalog", async () => {
  const config = {
    customs: [{ slug: "custom", base: "basic" }],
    excludedOfficials: ["removed"],
  }
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CodexModelVisibility config={config} />
    </NextIntlClientProvider>
  )
  fireEvent.click(screen.getByText("Model visibility"))
  expect(await screen.findByRole("switch", { name: "basic" })).toBeChecked()
  expect(screen.queryByText("removed")).toBeNull()
  expect(screen.queryByText("retired")).toBeNull()
  fireEvent.click(screen.getByRole("switch", { name: "custom" }))
  expect(screen.getByRole("switch", { name: "custom" })).not.toBeChecked()
  expect(config.excludedOfficials).toEqual(["removed"])
})

it("labels populated custom model fields and keeps provider-bound advanced options read-only", async () => {
  const change = vi.fn()
  const t = messages.CodexModelEditor
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CodexModelListEditor
        value={{
          customs: [
            {
              slug: "vendor/studio",
              displayName: "Studio",
              base: "basic",
              contextWindow: 128000,
            },
          ],
        }}
        onChange={change}
        readOnly
      />
    </NextIntlClientProvider>
  )
  expect(await screen.findByText("basic")).toBeVisible()
  expect(screen.getByLabelText(t.slugPlaceholder)).toHaveValue("vendor/studio")
  expect(screen.getByLabelText(t.displayNamePlaceholder)).toHaveValue("Studio")
  expect(screen.getByLabelText(t.contextWindow)).toHaveValue(128000)
  expect(screen.getByLabelText(t.contextWindow)).toHaveAttribute("readonly")
  const advanced = screen.getByRole("button", { name: t.advanced })
  expect(advanced).toHaveAttribute("aria-expanded", "false")
  fireEvent.click(advanced)
  expect(advanced).toHaveAttribute("aria-expanded", "true")
  expect(
    screen.getByRole("switch", { name: t.fieldResponsesLite })
  ).toBeDisabled()
  expect(screen.getByLabelText(t.baseInstructions)).toHaveAttribute("readonly")
  expect(change).not.toHaveBeenCalled()
})
