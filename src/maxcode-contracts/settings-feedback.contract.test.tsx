import { fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { describe, expect, it, vi } from "vitest"
import { QuickMessagesSettings } from "@/components/settings/quick-messages-settings"
import { ShortcutSettings } from "@/components/settings/shortcut-settings"
import en from "@/i18n/messages/en.json"
import { quickMessagesList } from "@/lib/api"

vi.mock("@/lib/api", () => ({ quickMessagesList: vi.fn() }))

function renderSettings(page: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      {page}
    </NextIntlClientProvider>
  )
}

describe("settings feedback", () => {
  it("explains how to create the first quick message when the list is empty", async () => {
    vi.mocked(quickMessagesList).mockResolvedValueOnce([])
    renderSettings(<QuickMessagesSettings />)
    expect(await screen.findByRole("status")).toHaveTextContent(
      en.QuickMessagesSettings.emptyList
    )
  })

  it("distinguishes an unmatched search from an empty list and restores matches", async () => {
    vi.mocked(quickMessagesList).mockResolvedValueOnce([
      {
        id: 1,
        sort_order: 0,
        title: "Review",
        content: "Read the patch",
        created_at: "",
        updated_at: "",
      },
    ])
    renderSettings(<QuickMessagesSettings />)
    const input = await screen.findByRole("textbox", {
      name: en.QuickMessagesSettings.searchPlaceholder,
    })
    fireEvent.change(input, { target: { value: "missing" } })
    expect(screen.getByRole("status")).toHaveTextContent(
      en.QuickMessagesSettings.noMatches
    )
    fireEvent.change(input, { target: { value: "patch" } })
    expect(screen.queryByText(en.QuickMessagesSettings.noMatches)).toBeNull()
    expect(screen.getByText("Review")).toBeInTheDocument()
  })

  it("names the shortcut recorder with its action and current value or prompt", () => {
    renderSettings(<ShortcutSettings />)
    const title = en.ShortcutSettings.actions.toggle_search.title
    const recorder = screen.getByRole("button", {
      name: new RegExp("^" + title + " .+"),
    })
    fireEvent.click(recorder)
    expect(recorder).toHaveAccessibleName(
      title + " " + en.ShortcutSettings.recording
    )
    fireEvent.keyDown(window, { key: "Escape" })
    expect(recorder).not.toHaveAccessibleName(
      title + " " + en.ShortcutSettings.recording
    )
    expect(recorder).toHaveAccessibleName(new RegExp("^" + title + " .+"))
  })
})
