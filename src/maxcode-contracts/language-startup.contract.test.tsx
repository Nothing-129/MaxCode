import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useLocale } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import { AppI18nProvider } from "@/components/i18n-provider"
import { getSystemLanguageSettings } from "@/lib/api"
import { LANGUAGE_SETTINGS_STORAGE_KEY } from "@/lib/i18n"
import type { SystemLanguageSettings } from "@/lib/types"
import { source } from "./contract-source"

vi.mock("@/lib/api", () => ({ getSystemLanguageSettings: vi.fn() }))

function Workspace() {
  return (
    <>
      <output>{useLocale()}</output>
      <input aria-label="Draft" />
    </>
  )
}

afterEach(() => {
  localStorage.removeItem(LANGUAGE_SETTINGS_STORAGE_KEY)
  vi.restoreAllMocks()
})

it("opens in the cached language before the server replies and preserves the draft when it corrects the language", async () => {
  localStorage.setItem(
    LANGUAGE_SETTINGS_STORAGE_KEY,
    JSON.stringify({ mode: "manual", language: "zh_cn" })
  )
  let finish!: (settings: SystemLanguageSettings) => void
  vi.mocked(getSystemLanguageSettings).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  render(
    <AppI18nProvider>
      <Workspace />
    </AppI18nProvider>
  )
  await screen.findByText("zh-CN")
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "pending draft" },
  })
  await act(async () => finish({ mode: "manual", language: "ar" }))
  await screen.findByText("ar")
  expect(document.documentElement.dir).toBe("rtl")
  expect(screen.getByRole("textbox")).toHaveValue("pending draft")
})

it("uses the device language without a cache or a reachable settings service", async () => {
  localStorage.setItem(LANGUAGE_SETTINGS_STORAGE_KEY, "broken")
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["ja-JP"])
  vi.mocked(getSystemLanguageSettings).mockRejectedValue(new Error("offline"))
  vi.spyOn(console, "error").mockImplementation(() => {})
  render(
    <AppI18nProvider>
      <Workspace />
    </AppI18nProvider>
  )
  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent("ja")
  )
})

it("keeps full dictionaries out of the exported root layout", () => {
  const layout = source("src/app/layout.tsx")
  expect(layout).not.toContain("initialMessages")
  expect(layout).not.toContain("getMessagesForLocale")
})
