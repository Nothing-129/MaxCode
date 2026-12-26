import { fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import { AuxPanel } from "@/components/layout/aux-panel"
import { DatePicker } from "@/components/ui/date-picker"
import en from "@/i18n/messages/en.json"

const { imports, panel, calendar, showCalendar } = vi.hoisted(() => {
  let showCalendar!: () => void
  const calendar = new Promise<void>((resolve) => {
    showCalendar = resolve
  })
  return {
    imports: vi.fn(),
    panel: {
      isOpen: false,
      activeTab: "file_tree",
      width: 400,
      setActiveTab: vi.fn(),
    },
    calendar,
    showCalendar,
  }
})

vi.mock("@/contexts/aux-panel-context", () => ({
  useAuxPanelContext: () => panel,
}))
vi.mock("@/contexts/active-folder-context", () => ({
  useActiveFolder: () => ({ activeFolderId: 1 }),
}))
vi.mock("@/hooks/use-is-active-chat-mode", () => ({
  useIsActiveChatMode: () => false,
}))
vi.mock("@/hooks/use-appearance", () => ({
  useZoomLevel: () => ({ zoomLevel: 100 }),
}))
vi.mock("@/components/layout/aux-panel-session-details-tab", () => ({
  SessionDetailsTab: () => <span>Details</span>,
}))
vi.mock("@/components/layout/aux-panel-file-tree-tab", () => {
  imports("files")
  return { FileTreeTab: () => <input aria-label="File search" /> }
})
vi.mock("@/components/layout/aux-panel-git-changes-tab", () => {
  imports("changes")
  return { GitChangesTab: () => <span>Working tree</span> }
})
vi.mock("@/components/layout/aux-panel-git-log-tab", () => {
  imports("log")
  return { GitLogTab: () => <span>Commit history</span> }
})
vi.mock("@/components/ui/calendar", async (original) => {
  await calendar
  return original()
})

it("loads only visited folder tabs and retains their state on return", async () => {
  const view = () => (
    <NextIntlClientProvider locale="en" messages={en}>
      <AuxPanel />
    </NextIntlClientProvider>
  )
  const { rerender } = render(view())
  panel.isOpen = true
  panel.activeTab = "session_details"
  rerender(view())
  expect(screen.getByText("Details")).toBeVisible()
  expect(imports).not.toHaveBeenCalled()
  panel.activeTab = "file_tree"
  rerender(view())
  const filter = await screen.findByLabelText("File search")
  fireEvent.change(filter, { target: { value: "index" } })
  expect(imports.mock.calls).toEqual([["files"]])
  panel.activeTab = "changes"
  rerender(view())
  expect(await screen.findByText("Working tree")).toBeVisible()
  expect(imports.mock.calls).toEqual([["files"], ["changes"]])
  panel.activeTab = "git_log"
  rerender(view())
  expect(await screen.findByText("Commit history")).toBeVisible()
  panel.activeTab = "file_tree"
  rerender(view())
  expect(screen.getByLabelText("File search")).toBe(filter)
  expect(filter).toHaveValue("index")
  expect(imports.mock.calls).toEqual([["files"], ["changes"], ["log"]])
})

it("keeps typed input focused when a slow calendar arrives", async () => {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <DatePicker
        id="due"
        label="Due"
        value="2026-10-14"
        onValueChange={vi.fn()}
      />
    </NextIntlClientProvider>
  )
  fireEvent.click(screen.getByRole("button", { name: "Due" }))
  const input = screen.getByRole("textbox", { name: /Enter date/ })
  input.focus()
  fireEvent.change(input, { target: { value: "2026-10-2" } })
  showCalendar()
  expect(await screen.findByRole("grid")).toBeVisible()
  expect(input).toHaveValue("2026-10-2")
  expect(input).toHaveFocus()
})
