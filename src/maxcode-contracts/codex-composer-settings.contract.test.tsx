import { fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { useState } from "react"
import { expect, it, vi } from "vitest"
import { ChatInput } from "@/components/chat/chat-input"
import { CodexComposerSettings } from "@/components/chat/codex-composer-settings"
import type { SessionSelectorSetting } from "@/components/chat/session-selectors-panel"
import { FileReferenceActions } from "@/components/message/file-reference-actions"
import messages from "@/i18n/messages/en.json"

function setting(
  title: string,
  options: { value: string; name: string; description?: string }[],
  currentValue: string,
  onSelect: (value: string) => void
): SessionSelectorSetting {
  return {
    key: title,
    title,
    currentValue,
    currentLabel: options.find((option) => option.value === currentValue)!.name,
    groups: [{ key: title, name: null, options }],
    onSelect,
  }
}

function ConversationSettings() {
  const [model, setModel] = useState("sol")
  const [effort, setEffort] = useState("low")
  const [speed, setSpeed] = useState("off")
  const [permission, setPermission] = useState("workspace")
  return (
    <CodexComposerSettings
      model={setting(
        "Model",
        [
          { value: "sol", name: "GPT-6.2-Sol" },
          { value: "astra", name: "GPT-6.2-Astra" },
          ...Array.from({ length: 6 }, (_, i) => ({
            value: `old-${i}`,
            name: `Older model ${i}`,
            description: "Older generation",
          })),
        ],
        model,
        setModel
      )}
      reasoning={{
        ...setting(
          "Reasoning",
          [
            { value: "low", name: "Low" },
            { value: "high", name: "High" },
            { value: "xhigh", name: "Xhigh" },
          ],
          effort,
          setEffort
        ),
        recommendedValue: "low",
      }}
      speed={setting(
        "Speed",
        [
          { value: "off", name: "Off" },
          { value: "on", name: "On" },
        ],
        speed,
        setSpeed
      )}
      legacyFast
      permission={setting(
        "Permissions",
        [
          { value: "workspace", name: "Workspace" },
          {
            value: "agent-full-access",
            name: "Full access",
            description: "Can access all files",
          },
        ],
        permission,
        setPermission
      )}
    />
  )
}

vi.mock("@/components/chat/message-queue-display", () => ({
  MessageQueueDisplay: () => null,
}))

vi.mock("@/components/chat/message-input", () => ({
  MessageInput: () => <ConversationSettings />,
}))

it.each([
  ["6.2 Astra", "blank space"],
  ["High", "blank space"],
  ["High", "file reference"],
])(
  "after choosing %s, dismisses on the first tap on %s",
  async (name, outside) => {
    const user = userEvent.setup()
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <FileReferenceActions path="example.txt">
          <span>example.txt</span>
        </FileReferenceActions>
        <ChatInput
          status="connected"
          promptCapabilities={{
            image: false,
            audio: false,
            embedded_context: false,
          }}
          onSend={vi.fn()}
          onCancel={vi.fn()}
        />
      </NextIntlClientProvider>
    )
    const tap = (target: HTMLElement) =>
      user.pointer({ keys: "[TouchA]", target })
    await tap(screen.getByRole("button", { name: "6.2 Sol · Low" }))
    const panel = screen.getByRole("dialog")
    const option = within(panel).getByRole("button", { name })
    await tap(option)
    expect(option).toHaveAttribute("aria-pressed", "true")
    await tap(
      outside === "file reference"
        ? screen.getByText("example.txt")
        : document.body
    )
    expect(screen.queryByRole("dialog")).toBeNull()
  }
)

it("lets desktop and mobile reasoning rows grow while bounding the model list and popup", () => {
  const levels = ["None", "Minimal", "Low", "Medium", "High", "Xhigh", "Max"]
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CodexComposerSettings
        model={setting(
          "Model",
          [{ value: "sol", name: "Sol" }],
          "sol",
          vi.fn()
        )}
        reasoning={setting(
          "Reasoning",
          levels.map((name) => ({ value: name.toLowerCase(), name })),
          "max",
          vi.fn()
        )}
      />
    </NextIntlClientProvider>
  )
  fireEvent.click(screen.getByRole("button", { name: "Sol · Max" }))
  const panel = screen.getByRole("dialog")
  expect(panel).toHaveClass(
    "max-h-(--radix-popover-content-available-height)",
    "overflow-y-auto"
  )
  expect(panel).not.toHaveClass("md:pb-0")
  const last = within(panel).getByRole("button", { name: "Max" })
  expect(last.parentElement?.className).not.toMatch(/max-h-|overflow-y-/)
  const modelList = within(panel)
    .getByRole("searchbox")
    .closest("label")?.nextElementSibling
  expect(modelList).toHaveClass("max-h-65", "-me-2.5", "sm:-me-3")
  expect(
    within(panel).getByRole("button", { name: "Sol" }).parentElement
  ).toHaveClass("pe-2.5", "sm:pe-3")
})

it("shows searchable models and keeps the composer summary in sync while keeping permissions inside the picker", () => {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ConversationSettings />
    </NextIntlClientProvider>
  )
  const trigger = screen.getByRole("button", {
    name: "6.2 Sol · Low",
  })
  expect(trigger).toHaveTextContent(/^6\.2 Sol · Low$/)
  expect(trigger.querySelector(".lucide-zap")).toBeNull()
  expect(trigger).toHaveClass(
    "bg-transparent",
    "hover:bg-interaction-hover",
    "text-muted-foreground",
    "font-medium",
    "hover:text-foreground"
  )
  expect(screen.queryByRole("button", { name: /Permissions:/ })).toBeNull()
  fireEvent.click(trigger)
  const panel = screen.getByRole("dialog")
  const speedControl = within(panel).getByRole("group", { name: "Speed" })
  expect(speedControl).not.toHaveClass("border")
  const speedFooter = speedControl.parentElement
  expect(speedFooter).toHaveClass("mt-1.5", "pt-2", "md:py-2")
  expect(panel).toHaveClass("md:pb-0")
  expect(panel).toHaveClass("p-3", "sm:p-4", "w-[min(30rem,calc(100vw-1rem))]")
  fireEvent.click(within(panel).getByRole("button", { name: "Older model 5" }))
  expect(trigger).toHaveTextContent("Older model 5")
  expect(
    within(panel).queryByRole("button", { name: /Older models/ })
  ).toBeNull()
  const search = within(panel).getByRole("searchbox")
  const searchHeading = search.closest("label")
  const reasoningHeading = within(panel).getByRole("region", {
    name: "Reasoning",
  }).firstElementChild
  expect(reasoningHeading).toHaveTextContent(/^Older model 5$/)
  expect(panel).toHaveClass("md:pt-2")
  for (const heading of [searchHeading, reasoningHeading]) {
    expect(heading).toHaveClass("md:h-10", "md:pb-2")
    expect(heading).toHaveClass("h-9", "border-b", "border-border")
  }
  expect(searchHeading).not.toHaveClass("focus-within:border-ring")
  fireEvent.change(search, { target: { value: "older model 5" } })
  expect(
    within(panel).getByRole("button", { name: "Older model 5" })
  ).toBeVisible()
  fireEvent.change(search, { target: { value: "astra" } })
  fireEvent.click(within(panel).getByRole("button", { name: "6.2 Astra" }))
  expect(
    within(panel).getByRole("button", { name: /Low.*Recommended/ })
  ).toHaveAttribute("aria-pressed", "true")
  for (const name of ["6.2 Astra", "Xhigh"]) {
    const option = within(panel).getByRole("button", { name })
    expect(option).toBeVisible()
    expect(option).not.toHaveClass("border")
    expect(option).toHaveClass("aria-pressed:bg-accent")
  }
  fireEvent.click(within(panel).getByRole("button", { name: "High" }))
  expect(
    within(panel).getByRole("button", { name: "Standard" })
  ).toHaveAttribute("aria-pressed", "true")
  const fast = within(panel).getByRole("button", { name: "Fast" })
  expect(fast).toHaveClass("md:py-2")
  expect(fast.querySelector(".lucide-zap")).toHaveAttribute("fill", "none")
  expect(fast.querySelector(".lucide-zap")).toHaveAttribute(
    "stroke-width",
    "1.5"
  )
  expect(
    within(panel)
      .getByRole("button", { name: "Standard" })
      .querySelector(".lucide-zap")
  ).toBeNull()
  fireEvent.click(fast)
  expect(within(panel).getByRole("button", { name: "Fast" })).toHaveAttribute(
    "aria-pressed",
    "true"
  )
  expect(within(panel).queryByRole("button", { name: "Ultrafast" })).toBeNull()
  const permissionControl = within(panel).getByRole("button", {
    name: "Permissions: Workspace",
  })
  expect(permissionControl).not.toHaveClass("border")
  fireEvent.click(permissionControl)
  const permissionMenu = screen.getByRole("dialog", { name: "Permissions" })
  expect(panel).not.toContainElement(permissionMenu)
  expect(permissionMenu).toHaveClass(
    "overflow-y-auto",
    "ui-selector-frame",
    "p-(--frame-inset)"
  )
  const fullAccess = within(permissionMenu).getByRole("button", {
    name: "Full access",
    pressed: false,
  })
  expect(fullAccess).toHaveClass(
    "shrink-0",
    "min-h-12",
    "rounded-(--frame-inner)"
  )
  expect(fullAccess.querySelector(".lucide-shield-alert")).toBeInTheDocument()
  fireEvent.click(fullAccess)
  expect(screen.queryByRole("dialog", { name: "Permissions" })).toBeNull()
  expect(panel).toBeVisible()
  expect(
    within(panel)
      .getByRole("button", { name: "Permissions: Full access" })
      .querySelector(".lucide-shield-alert")
  ).toBeInTheDocument()
  expect(trigger).toHaveTextContent(/^6\.2 Astra · High$/)
  expect(trigger.querySelector(".lucide-zap")).toHaveAttribute("fill", "none")
  expect(trigger.querySelector(".lucide-zap")).toHaveAttribute(
    "stroke-width",
    "1.5"
  )
  expect(trigger).toHaveAccessibleName("6.2 Astra · High · Fast")
  expect(trigger).not.toHaveTextContent("Full access")
  fireEvent.keyDown(search, { key: "Escape" })
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(screen.queryByRole("button", { name: /Permissions:/ })).toBeNull()
})

it.each([false, true])(
  "only auto-focuses model search on desktop (mobile=%s)",
  async (mobile) => {
    const media = window.matchMedia
    const mock = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query) =>
        query === "(max-width: 767px)"
          ? { ...media(query), matches: mobile }
          : media(query)
      )
    try {
      const user = userEvent.setup()
      render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <ConversationSettings />
        </NextIntlClientProvider>
      )
      await user.click(screen.getByRole("button", { name: "6.2 Sol · Low" }))
      const picker = screen.getByRole("dialog")
      const search = within(picker).getByRole("searchbox")
      expect(mobile ? picker : search).toHaveFocus()
      await user.click(search)
      expect(search).toHaveFocus()
      await user.type(search, "astra")
      expect(
        within(picker).getByRole("button", { name: "6.2 Astra" })
      ).toBeVisible()
    } finally {
      mock.mockRestore()
    }
  }
)

it("hides an advertised Ultrafast tier without changing the saved speed", () => {
  const onSelect = vi.fn()
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CodexComposerSettings
        model={setting(
          "Model",
          [{ value: "sol", name: "6.2 Sol" }],
          "sol",
          onSelect
        )}
        speed={setting(
          "Speed",
          [
            { value: "normal", name: "Standard" },
            { value: "priority", name: "Fast" },
            { value: "ultra_fast", name: "Ultrafast" },
          ],
          "ultra_fast",
          onSelect
        )}
      />
    </NextIntlClientProvider>
  )
  fireEvent.click(screen.getByRole("button", { name: "6.2 Sol" }))
  const panel = within(screen.getByRole("dialog"))
  expect(panel.queryByRole("button", { name: "Ultrafast" })).toBeNull()
  expect(panel.getByRole("button", { name: "Standard" })).toHaveAttribute(
    "aria-pressed",
    "false"
  )
  expect(onSelect).not.toHaveBeenCalled()
  fireEvent.click(panel.getByRole("button", { name: "Fast" }))
  expect(onSelect).toHaveBeenCalledWith("priority")
})

it("shares a compact, staggered double lightning icon for Ultrafast", () => {
  const onFast = vi.fn()
  const onUltrafast = vi.fn()

  function Settings() {
    const [value, setValue] = useState("off")
    return (
      <NextIntlClientProvider locale="en" messages={messages}>
        <CodexComposerSettings
          model={setting(
            "Model",
            [{ value: "sol", name: "Sol" }],
            "sol",
            vi.fn()
          )}
          speed={setting(
            "Fast mode",
            [
              { value: "false", name: "Off" },
              { value: "true", name: "On" },
            ],
            "false",
            onFast
          )}
          legacyFast
          ultrafast={setting(
            "Ultrafast mode",
            [
              { value: "off", name: "Off" },
              { value: "on", name: "On" },
            ],
            value,
            (next) => {
              onUltrafast(next)
              setValue(next)
            }
          )}
        />
      </NextIntlClientProvider>
    )
  }

  render(<Settings />)
  const trigger = screen.getByRole("button", { name: "Sol" })
  expect(trigger.querySelector(".lucide-zap")).toBeNull()
  fireEvent.click(trigger)
  const panel = within(screen.getByRole("dialog"))
  const standard = panel.getByRole("button", { name: "Standard" })
  const fast = panel.getByRole("button", { name: "Fast" })
  const ultrafast = panel.getByRole("button", { name: "Ultrafast" })
  expect(fast.nextElementSibling).toBe(ultrafast)
  expect(fast.querySelectorAll(".lucide-zap")).toHaveLength(1)
  const pickerIcon = ultrafast.querySelector("svg[data-ultrafast-icon]")
  expect(pickerIcon).toHaveAttribute("aria-hidden", "true")
  expect(pickerIcon?.querySelectorAll("path")).toHaveLength(2)
  expect(ultrafast.querySelectorAll("svg")).toHaveLength(1)
  fireEvent.click(ultrafast)
  expect(onUltrafast).toHaveBeenLastCalledWith("on")
  expect(ultrafast).toHaveAttribute("aria-pressed", "true")
  expect(standard).toHaveAttribute("aria-pressed", "false")
  fireEvent.keyDown(panel.getByRole("searchbox"), { key: "Escape" })
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(trigger).toHaveAccessibleName("Sol · Ultrafast")
  const summaryIcon = trigger.querySelector("svg[data-ultrafast-icon]")
  expect(summaryIcon?.isEqualNode(pickerIcon)).toBe(true)
  fireEvent.click(trigger)
  const reopened = within(screen.getByRole("dialog"))
  fireEvent.click(reopened.getByRole("button", { name: "Standard" }))
  expect(onUltrafast).toHaveBeenLastCalledWith("off")
  expect(trigger.querySelector("svg[data-ultrafast-icon]")).toBeNull()
  expect(trigger.querySelector(".lucide-zap")).toBeNull()
  fireEvent.click(reopened.getByRole("button", { name: "Fast" }))
  expect(onFast).toHaveBeenCalledExactlyOnceWith("true")
})
