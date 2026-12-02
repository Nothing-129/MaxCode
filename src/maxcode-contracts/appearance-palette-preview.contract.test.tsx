import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { ThemeProvider } from "next-themes"
import postcss from "postcss"
import { describe, expect, it } from "vitest"
import { AppearanceProvider } from "@/components/appearance-provider"
import { AppearanceSettings } from "@/components/settings/appearance-settings"
import en from "@/i18n/messages/en.json"
import { source } from "./contract-source"

describe("workspace palette previews", () => {
  it("shows both real workspace palettes and lets the keyboard select one", async () => {
    localStorage.clear()
    const user = userEvent.setup()
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ThemeProvider defaultTheme="light">
          <AppearanceProvider>
            <AppearanceSettings />
          </AppearanceProvider>
        </ThemeProvider>
      </NextIntlClientProvider>
    )
    const group = screen.getByRole("group", {
      name: en.AppearanceSettings.themeColor.sectionTitle,
    })
    const radios = within(group).getAllByRole("radio")
    expect(radios).toHaveLength(2)
    expect(radios[0]).toHaveAccessibleName("Default")
    expect(radios[1]).toHaveAccessibleName(
      en.AppearanceSettings.themeColor.options.hbuilderx
    )
    expect(radios[0]).toBeChecked()

    // Apply the actual palette rules so a change to either preview or workspace
    // colors must still agree in light and dark mode.
    const style = document.createElement("style")
    const rules: string[] = []
    postcss.parse(source("src/app/globals.css")).walkRules((rule) => {
      if (
        rule.selector.includes("[data-theme=") &&
        rule.nodes.some(
          (node) => node.type === "decl" && node.prop === "--primary"
        )
      ) {
        rules.push(rule.toString())
      }
    })
    style.textContent = rules.join("\n")
    document.head.append(style)
    try {
      for (const [index, color] of ["neutral", "hbuilderx"].entries()) {
        const label = radios[index].closest("label")!
        const previews = label.querySelectorAll<HTMLElement>(
          "[data-workspace-palette-preview]"
        )
        expect(previews).toHaveLength(2)
        for (const [modeIndex, preview] of Array.from(previews).entries()) {
          expect(preview.dataset.theme).toBe(color)
          expect(preview).toHaveAttribute("aria-hidden", "true")
          expect(preview).toHaveClass(
            modeIndex === 1 ? "dark:flex" : "dark:hidden"
          )
          document.documentElement.dataset.theme = color
          document.documentElement.classList.toggle("dark", modeIndex === 1)
          const actual = getComputedStyle(preview)
          const workspace = getComputedStyle(document.documentElement)
          for (const token of [
            "--background",
            "--foreground",
            "--sidebar",
            "--primary",
            "--primary-foreground",
          ]) {
            expect(workspace.getPropertyValue(token)).not.toBe("")
            expect(actual.getPropertyValue(token)).toBe(
              workspace.getPropertyValue(token)
            )
          }
        }
      }
    } finally {
      style.remove()
      document.documentElement.classList.remove("dark")
      document.documentElement.dataset.theme = "neutral"
    }

    radios[0].focus()
    await user.keyboard("{ArrowRight}")
    expect(radios[1]).toHaveFocus()
    expect(radios[1]).toBeChecked()
    expect(document.documentElement.dataset.theme).toBe("hbuilderx")
    await user.keyboard("{ArrowLeft}")
    expect(radios[0]).toBeChecked()
    expect(document.documentElement.dataset.theme).toBe("neutral")
  })
})
