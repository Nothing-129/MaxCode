import { fireEvent, render, screen, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { ThemeProvider } from "next-themes"
import { NextIntlClientProvider } from "next-intl"
import { AppearanceProvider } from "@/components/appearance-provider"
import { SettingsPageHeader } from "@/components/settings/settings-page-header"
import { ShortcutSettings } from "@/components/settings/shortcut-settings"
import { SHORTCUT_DEFINITIONS } from "@/lib/keyboard-shortcuts"
import { AppearanceSettings } from "@/components/settings/appearance-settings"
import en from "@/i18n/messages/en.json"
import { SettingsGroup } from "@/components/shared/settings-group"
import { SettingRow } from "@/components/shared/setting-card"
import { SettingsSection } from "@/components/shared/settings-section"
import { Switch } from "@/components/ui/switch"
import { source } from "./contract-source"

describe("reference settings layout", () => {
  it("keeps the title, help and actions together without nesting controls", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SettingsPageHeader title="Skills" help="Manage skills">
          <button>Refresh</button>
        </SettingsPageHeader>
      </NextIntlClientProvider>
    )
    const title = screen.getByRole("heading", { level: 1, name: "Skills" })
    expect(title).toHaveAttribute("data-settings-page-title")
    const header = title.closest("header")!
    expect(header).toHaveClass("flex-wrap")
    expect(
      within(header).getByRole("button", { name: "Refresh" })
    ).toBeVisible()
    const hint = within(header).getByText("Manage skills")
    expect(
      header.querySelector(`[popovertarget="${hint.id}"]`)
    ).toBeInTheDocument()
    expect(within(title).queryByRole("button")).toBeNull()
  })

  it("groups every shortcut once without losing its search target", () => {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ShortcutSettings />
      </NextIntlClientProvider>
    )
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      en.ShortcutSettings.sectionTitle
    )
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)
    ).toEqual(Object.values(en.ShortcutSettings.groups))
    const rows = container.querySelectorAll("[data-settings-search-id]")
    expect(
      Array.from(rows, (row) =>
        row.getAttribute("data-settings-search-id")
      ).sort()
    ).toEqual(SHORTCUT_DEFINITIONS.map(({ id }) => "shortcut-" + id).sort())
    for (const [id, name] of Object.entries({
      toggle_search: en.ShortcutSettings.groups.workspace,
      switch_tab_1: en.ShortcutSettings.groups.tabs,
      newline_in_message: en.ShortcutSettings.groups.messages,
      zoom_reset: en.ShortcutSettings.groups.appearance,
    })) {
      const group = screen.getByRole("heading", { name }).closest("section")
      expect(
        group?.querySelector(`[data-settings-search-id="shortcut-${id}"]`)
      ).not.toBeNull()
    }
  })

  it("uses compact shortcut keys and keeps technical viewers wide", () => {
    expect(source("src/components/settings/shortcut-settings.tsx")).toContain(
      "min-w-12 max-w-full"
    )
    expect(source("src/components/settings/logs-settings.tsx")).toContain(
      'data-settings-page="logs"'
    )
    expect(
      source("src/components/settings/quick-messages-settings.tsx")
    ).toContain('data-settings-page="wide"')
  })

  it("shares the workspace wordmark and sidebar surface in desktop settings", () => {
    const shell = source("src/components/settings/settings-shell.tsx")
    expect(shell).toContain("<SidebarWordmark compact />")
    expect(shell).toContain("bg-(--conversation-sidebar)")
    expect(shell).toContain("<item.icon")
    expect(shell).toContain("max-w-(--settings-width)")
    expect(source("src/app/globals.css")).toMatch(
      /\.settings-drag-strip::before \{[^}]*max-width: var\(--settings-width\)/
    )
  })

  it("moves preference controls and save actions beside headings only in roomy panes", () => {
    const css = source("src/app/globals.css")
    const grid = css.split("@container (min-width: 46rem) {")[1].split("\n}")[0]
    expect(grid).toContain(
      '[data-settings-page="general"] > [data-settings-section]'
    )
    expect(grid).toContain(
      "grid-template-columns: minmax(10rem, 23%) minmax(0, 1fr)"
    )
    expect(grid).toContain("> :not(:first-child)")
    expect(grid).toContain("grid-column: 2")
    expect(grid).toContain(':not([data-settings-group="full"])')
    expect(css).toMatch(
      /\[data-settings-page\] \[data-settings-group\] \{[^}]*grid-template-columns: minmax\(0, 1fr\)/
    )
  })

  it("keeps group headings outside the card and row labels connected to controls", () => {
    render(
      <div data-settings-surface="">
        <SettingsGroup heading={<h2>Display</h2>}>
          <SettingRow
            title="Notifications"
            description="Show desktop notifications"
            htmlFor="notifications"
            control={<Switch id="notifications" />}
          />
        </SettingsGroup>
      </div>
    )
    expect(
      screen.getByRole("heading").closest("[data-settings-group-body]")
    ).toBeNull()
    const control = screen.getByRole("switch", { name: "Notifications" })
    expect(control.closest("[data-settings-group-body]")).not.toBeNull()
    fireEvent.click(screen.getByText("Notifications"))
    expect(control).toHaveAttribute("aria-checked", "true")
  })

  it("targets description typography without muting warning and error paragraphs", () => {
    render(
      <SettingsSection title="Terminal" description="Choose a shell">
        <p className="text-amber-500">Shell not found</p>
        <p className="text-destructive">Save failed</p>
      </SettingsSection>
    )
    expect(screen.getByText("Choose a shell")).toHaveAttribute(
      "data-settings-description"
    )
    expect(screen.getByText("Shell not found")).not.toHaveAttribute(
      "data-settings-description"
    )
    expect(screen.getByText("Save failed")).not.toHaveAttribute(
      "data-settings-description"
    )
    const css = source("src/app/globals.css")
    expect(css).not.toContain(
      "[data-settings-surface] [data-settings-section] p,"
    )
    expect(css).not.toContain(
      "[data-settings-surface] [data-setting-row] .text-xs"
    )
    expect(css).toContain("[data-settings-surface] [data-settings-description]")
    // The folding affordance must remain visible after removing decorative icons.
    expect(css).not.toContain(
      "[data-settings-surface] [data-settings-section] h2 svg,"
    )
  })

  it("preserves warning and error colors with the real settings stylesheet applied", () => {
    const css = source("src/app/globals.css")
    const start = css.indexOf("/* Desktop settings use quiet grouped rows;")
    const end = css.indexOf("/* Screenshot-measured sidebar ink.", start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const style = document.createElement("style")
    // jsdom cannot resolve CSS variables in shorthand padding or colors.
    const settingsCss = css
      .slice(start, end)
      .split("var(--muted-foreground)")
      .join("rgb(120,120,120)")
      .split("var(--settings-top)")
      .join("2rem")
      .split("var(--settings-gutter)")
      .join("4rem")
    style.textContent = `
      .text-amber-500 { color: rgb(245, 158, 11); }
      .text-destructive { color: rgb(185, 28, 28); }
      ${settingsCss}
    `
    document.head.appendChild(style)
    try {
      render(
        <div data-settings-surface="">
          <div data-settings-page="" data-testid="page">
            <div data-overlayscrollbars-viewport="">
              <div data-testid="nested-list">Log entries</div>
            </div>
          </div>
          <SettingsSection title="Terminal" description="Shell path">
            <p className="text-amber-500">Missing executable</p>
            <p className="text-destructive">Could not save</p>
          </SettingsSection>
        </div>
      )
      expect(
        getComputedStyle(screen.getByText("Missing executable")).color
      ).toBe("rgb(245, 158, 11)")
      expect(getComputedStyle(screen.getByText("Could not save")).color).toBe(
        "rgb(185, 28, 28)"
      )
      expect(getComputedStyle(screen.getByText("Shell path")).color).toBe(
        "rgb(120, 120, 120)"
      )
      const pageStyle = getComputedStyle(screen.getByTestId("page"))
      expect(pageStyle.paddingTop).toBe("2rem")
      expect(pageStyle.paddingInlineStart || pageStyle.paddingLeft).toBe("4rem")
      expect(pageStyle.paddingBottom).toBe("3.5rem")
      expect(getComputedStyle(screen.getByTestId("nested-list")).padding).toBe(
        ""
      )
    } finally {
      style.remove()
    }
  })

  it("exposes all three theme previews as one native keyboard-selectable group", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ThemeProvider defaultTheme="system">
          <AppearanceProvider>
            <AppearanceSettings />
          </AppearanceProvider>
        </ThemeProvider>
      </NextIntlClientProvider>
    )
    const choices = within(
      screen.getByRole("group", { name: en.AppearanceSettings.themeMode })
    )
    expect(choices.getAllByRole("radio")).toHaveLength(3)
    for (const mode of ["system", "light", "dark"] as const) {
      const radio = choices.getByRole("radio", {
        name: en.AppearanceSettings[mode],
      })
      expect(radio).toHaveAttribute("name", "appearance-theme-mode")
      expect(
        radio.closest("label")?.querySelector(`[data-theme-preview="${mode}"]`)
      ).not.toBeNull()
      fireEvent.click(radio)
      expect(radio).toBeChecked()
      expect(choices.getAllByRole("radio", { checked: true })).toHaveLength(1)
    }
  })

  it("gives every reachable settings page a page title without restyling nested headings", () => {
    for (const name of [
      "general-settings",
      "appearance-settings",
      "acp-agent-settings",
      "mcp-settings",
      "skill-packs-settings",
      "skills-settings",
      "shortcut-settings",
      "quick-messages-settings",
      "version-control-settings",
      "chat-channel-settings",
      "model-provider-settings",
      "system-network-settings",
      "web-service-settings",
      "logs-settings",
    ]) {
      expect(source(`src/components/settings/${name}.tsx`)).toContain(
        "<SettingsPageHeader"
      )
    }
    expect(source("src/app/globals.css")).not.toContain(".settings-content h1")
  })

  it("uses the shared input and grouped surfaces across the migrated pages", () => {
    for (const name of [
      "appearance-settings",
      "system-network-settings",
      "logs-settings",
      "backup-settings",
    ]) {
      expect(source(`src/components/settings/${name}.tsx`)).toContain(
        "<SettingsGroup"
      )
    }
    expect(source("src/components/settings/web-service-settings.tsx")).toMatch(
      /<Input\s+type="number"/
    )
    const css = source("src/app/globals.css")
    expect(css).toContain("var(--settings-hairline)")
    expect(css).toContain('[data-settings-surface] [data-slot="input"]')
  })
})

it("shares responsive groups across preferences and keeps dense viewers full width", () => {
  const css = source("src/app/globals.css")
  expect(css).toContain(
    '[data-settings-page] [data-settings-group]:not([data-settings-group="full"])'
  )
  expect(css).not.toMatch(
    /\[data-settings-surface\] \[data-settings-page\] \{[^}]*--primary:/
  )

  expect(css).toContain("background: var(--settings-tint)")
  expect(
    source("src/components/settings/version-control-settings.tsx")
  ).toContain('data-settings-group=""')
  expect(source("src/components/settings/logs-settings.tsx")).toMatch(
    /<SettingsGroup\s+fullWidth/
  )
  expect(source("src/components/settings/shortcut-settings.tsx")).toContain(
    'data-settings-list=""'
  )
})
