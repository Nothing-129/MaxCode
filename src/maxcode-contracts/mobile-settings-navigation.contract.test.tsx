import type { ReactNode } from "react"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { InAppSettings } from "@/components/settings/in-app-settings"
import { SettingsShell } from "@/components/settings/settings-shell"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { requestInAppSettings } from "@/lib/in-app-settings"

const runtime = vi.hoisted(() => ({ mobile: true, push: vi.fn() }))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/general",
  useRouter: () => ({ push: runtime.push }),
}))
vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => runtime.mobile,
}))
vi.mock("@/lib/transport/detect", () => ({
  detectEnvironment: () => "web",
}))
vi.mock("@/components/layout/app-title-bar", () => ({
  AppTitleBar: ({ left }: { left?: ReactNode }) => <header>{left}</header>,
}))
vi.mock("@/components/ui/app-toaster", () => ({ AppToaster: () => null }))
// Navigation is independent of the footer's live desktop update service.
vi.mock("@/components/settings/settings-about", () => ({
  SettingsAbout: () => <span>Version and updates</span>,
}))
vi.mock("@/app/settings/general/page", () => ({
  default: () => <input aria-label="General draft" defaultValue="Original" />,
}))
vi.mock("@/app/settings/appearance/page", () => ({
  default: () => <div>Appearance loaded</div>,
}))

beforeEach(() => {
  runtime.mobile = true
  runtime.push.mockClear()
  window.history.replaceState(null, "", "/workspace?conversation=7")
})

function openSettings() {
  act(() => {
    expect(requestInAppSettings({ section: "general" })).toBe(true)
  })
}

describe("mobile in-window settings navigation", () => {
  it.each(["workspace", "standalone"])(
    "reserves phone safe areas around the %s settings surface",
    async (entry) => {
      if (entry === "workspace") {
        render(<InAppSettings>Workspace</InAppSettings>)
        openSettings()
        await screen.findByLabelText("General draft")
      } else {
        render(<SettingsShell>Standalone settings</SettingsShell>)
      }
      expect(
        screen
          .getByRole("button", { name: "backToApp" })
          .closest("[data-settings-surface]")
      ).toHaveClass(
        "fixed",
        "inset-0",
        ...["top", "right", "bottom", "left"].map(
          (side) => "p" + side[0] + "-[env(safe-area-inset-" + side + ")]"
        )
      )
    }
  )

  it("switches in one tap from the native horizontal category strip and retains drafts on return", async () => {
    render(
      <InAppSettings>
        <textarea aria-label="Workspace draft" defaultValue="Unsent" />
      </InAppSettings>
    )
    const workspaceDraft = screen.getByLabelText("Workspace draft")
    openSettings()
    const generalDraft = await screen.findByLabelText("General draft")
    fireEvent.change(generalDraft, { target: { value: "Unsaved setting" } })
    const nav = screen.getByRole("navigation", { name: "categories" })
    const strip = within(nav)
    expect(nav).toHaveClass("overflow-x-auto", "no-scrollbar")
    expect(nav).not.toHaveClass("flex-wrap")
    expect(screen.queryByRole("button", { name: "allCategories" })).toBeNull()
    expect(
      screen.getByRole("textbox", { name: "searchSettings" })
    ).toBeVisible()
    expect(strip.getByRole("button", { name: "nav.general" })).toHaveAttribute(
      "aria-current",
      "page"
    )
    fireEvent.click(strip.getByRole("button", { name: "nav.appearance" }))
    await screen.findByText("Appearance loaded")
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(
      strip.getByRole("button", { name: "nav.appearance" })
    ).toHaveAttribute("aria-current", "page")
    expect(generalDraft).not.toBeVisible()
    expect(workspaceDraft).not.toBeVisible()
    fireEvent.click(strip.getByRole("button", { name: "nav.general" }))
    expect(screen.getByLabelText("General draft")).toBe(generalDraft)
    expect(generalDraft).toHaveValue("Unsaved setting")
    expect(generalDraft).toBeVisible()
    expect(runtime.push).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "backToApp" }))
    expect(workspaceDraft).toBeVisible()
    expect(workspaceDraft).toHaveValue("Unsent")
    expect(window.location.search).toBe("?conversation=7")
    expect(document.querySelector("[data-in-app-settings]")).toBeNull()
  })

  it("hides preserved workspace drawers instead of allowing them to cover settings", async () => {
    render(
      <InAppSettings>
        <Drawer open swipeDirection="right">
          <DrawerContent>
            <DrawerTitle>Workspace panel</DrawerTitle>
            <input aria-label="Panel draft" defaultValue="Panel state" />
          </DrawerContent>
        </Drawer>
      </InAppSettings>
    )
    const panel = await screen.findByRole("dialog", {
      name: "Workspace panel",
    })
    const viewport = panel.closest('[data-slot="drawer-viewport"]')
    const panelDraft = screen.getByLabelText("Panel draft")
    openSettings()
    await screen.findByLabelText("General draft")
    expect(viewport).toHaveAttribute("inert")
    expect(viewport).toHaveClass("conversation-tab-hidden", "invisible")
    expect(panelDraft).toBeInTheDocument()
    expect(screen.getByRole("navigation", { name: "categories" })).toBeVisible()
    fireEvent.click(screen.getByRole("button", { name: "backToApp" }))
    expect(viewport).not.toHaveAttribute("inert")
    expect(viewport).not.toHaveClass("invisible")
    expect(screen.getByLabelText("Panel draft")).toBe(panelDraft)
    expect(panelDraft).toHaveValue("Panel state")
  })

  it.each([true, false])(
    "returns to the workspace from standalone settings (mobile=%s)",
    (mobile) => {
      runtime.mobile = mobile
      window.history.replaceState(
        null,
        "",
        "/settings/general?remoteConnectionId=3&setting=terminal"
      )
      render(<SettingsShell>Standalone settings</SettingsShell>)
      fireEvent.click(screen.getByRole("button", { name: "backToApp" }))
      expect(runtime.push).toHaveBeenCalledWith(
        "/workspace?remoteConnectionId=3"
      )
    }
  )

  it("keeps standalone mobile category navigation and remote workspace context", async () => {
    window.history.replaceState(
      null,
      "",
      "/settings/general?remoteConnectionId=3"
    )
    render(
      <SettingsShell>
        <div>Standalone settings</div>
      </SettingsShell>
    )
    const strip = within(screen.getByRole("navigation", { name: "categories" }))
    const categories = [
      "appearance",
      "general",
      "agents",
      "skill_packs",
      "quick_messages",
      "shortcuts",
      "version_control",
      "chat_channels",
      "logs",
      "system",
    ]
    for (const key of categories) {
      const button = strip.getByRole("button", { name: `nav.${key}` })
      expect(button).toHaveTextContent(`nav.${key}`)
      if (key === "general") continue
      fireEvent.click(button)
      expect(runtime.push).toHaveBeenLastCalledWith(
        `/settings/${key.replace(/_/g, "-")}?remoteConnectionId=3`
      )
      expect(screen.queryByRole("dialog")).toBeNull()
    }
    expect(strip.queryByRole("button", { name: "nav.web_service" })).toBeNull()
  })

  it("shows the version and update controls on the mobile System page", () => {
    const { rerender } = render(
      <SettingsShell activePath="/settings/general">Page content</SettingsShell>
    )
    expect(screen.queryByText("Version and updates")).toBeNull()
    rerender(
      <SettingsShell activePath="/settings/system">Page content</SettingsShell>
    )
    expect(screen.getByText("Version and updates")).toBeVisible()
    fireEvent.change(screen.getByRole("textbox", { name: "searchSettings" }), {
      target: { value: "proxy" },
    })
    expect(screen.queryByText("Version and updates")).toBeNull()
  })

  it("keeps desktop categories in the sidebar without a mobile menu", async () => {
    runtime.mobile = false
    render(
      <InAppSettings>
        <div>Workspace</div>
      </InAppSettings>
    )
    openSettings()
    await screen.findByLabelText("General draft")
    expect(screen.queryByRole("button", { name: "allCategories" })).toBeNull()
    expect(screen.queryByRole("navigation", { name: "categories" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "nav.appearance" }))
    expect(await screen.findByText("Appearance loaded")).toBeVisible()
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})
