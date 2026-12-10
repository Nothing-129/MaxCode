import { fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { WorkspaceNavigationRail } from "@/components/layout/workspace-navigation-rail"
import {
  WorkbenchRoutePage,
  WorkbenchRouteStrip,
} from "@/components/workbench/workbench-content"
import { SidebarNavigationProvider } from "@/contexts/sidebar-navigation-context"
import { WorkbenchRouteProvider } from "@/contexts/workbench-route-context"
import en from "@/i18n/messages/en.json"
import { source } from "./contract-source"

const { close } = vi.hoisted(() => ({ close: vi.fn() }))

vi.mock("@/contexts/sidebar-context", () => ({
  useSidebarContext: () => ({ isOpen: true, toggle: vi.fn(), close }),
}))
vi.mock("@/contexts/automations-view-context", () => ({
  useAutomationsView: () => ({ unseenFailures: 0 }),
}))
vi.mock("@/components/layout/sidebar-codex-quota", () => ({
  SidebarCodexQuota: () => null,
}))
vi.mock("@/components/layout/status-bar-alerts", () => ({
  StatusBarAlerts: () => null,
}))
vi.mock("@/components/settings/settings-about", () => ({
  SettingsAbout: () => null,
}))
vi.mock("@/components/automations/automations-page", () => ({
  AutomationsPage: () => null,
  AutomationsPageTitle: () => null,
}))
vi.mock("@/components/canvas/canvas-page", () => ({
  CanvasPage: () => null,
  CanvasPageTitle: () => null,
}))
vi.mock("@/components/forge/forge-page", () => ({
  ForgePage: () => null,
  ForgePageTitle: () => null,
}))
vi.mock("@/components/forge/forge-chrome-actions", () => ({
  ForgeChromeActions: () => null,
}))
vi.mock("@/components/todos/todos-page", () => ({
  TodosPage: () => null,
  TodosPageTitle: () => null,
}))
vi.mock("@/components/todos/todos-chrome-actions", () => ({
  TodosChromeActions: () => null,
}))
vi.mock("@/components/token-usage/token-usage-page", () => ({
  TokenUsagePage: () => null,
  TokenUsagePageTitle: () => null,
}))
vi.mock("@/components/personal-assistants/personal-assistants-page", () => ({
  PersonalAssistantsPage: () => <div>Assistant workspace</div>,
  PersonalAssistantsPageTitle: () => <h1>Assistants</h1>,
}))

function openWorkbench(mobile: boolean) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <WorkbenchRouteProvider>
        <SidebarNavigationProvider>
          <WorkspaceNavigationRail mobile={mobile} />
          <WorkbenchRouteStrip />
          <WorkbenchRoutePage />
        </SidebarNavigationProvider>
      </WorkbenchRouteProvider>
    </NextIntlClientProvider>
  )
}

beforeEach(() => {
  localStorage.clear()
  close.mockClear()
})

describe("dedicated personal assistants workbench", () => {
  it("reserves the assistant area for its own list and content on desktop", () => {
    expect(source("src/app/workspace/layout.tsx")).toMatch(
      /sidebarOpenRequested\s*&&\s*routeId !== "tokenUsage"\s*&&\s*routeId !== "personalAssistants"/
    )
  })

  it.each([false, true])(
    "opens from the function rail (mobile: %s)",
    (mobile) => {
      openWorkbench(mobile)
      expect(screen.queryByText("Assistant workspace")).not.toBeInTheDocument()

      const assistants = screen.getByRole("button", { name: "Assistants" })
      fireEvent.click(assistants)
      expect(assistants).toHaveAttribute("aria-current", "page")
      expect(screen.getByRole("heading", { name: "Assistants" })).toBeVisible()
      expect(screen.getByText("Assistant workspace")).toBeVisible()
      expect(close).toHaveBeenCalledTimes(mobile ? 1 : 0)

      fireEvent.click(screen.getByRole("button", { name: "Chats" }))
      expect(assistants).not.toHaveAttribute("aria-current")
      expect(screen.queryByText("Assistant workspace")).not.toBeInTheDocument()
    }
  )

  it("restores the area after reopening the workbench", () => {
    const initial = openWorkbench(false)
    fireEvent.click(screen.getByRole("button", { name: "Assistants" }))
    initial.unmount()

    openWorkbench(false)
    expect(screen.getByRole("button", { name: "Assistants" })).toHaveAttribute(
      "aria-current",
      "page"
    )
    expect(screen.getByText("Assistant workspace")).toBeVisible()
  })
})
