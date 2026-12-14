"use client"

import { ChartNoAxesColumn, Settings } from "lucide-react"
import { useTranslations } from "next-intl"
import { useSidebarNavigation } from "@/contexts/sidebar-navigation-context"
import { useSidebarContext } from "@/contexts/sidebar-context"
import {
  isTaskWorkspaceRoute,
  useWorkbenchRoute,
} from "@/contexts/workbench-route-context"
import { useAutomationsView } from "@/contexts/automations-view-context"
import { useOptionalTodosView } from "@/contexts/todos-view-context"
import { openSettingsWindow } from "@/lib/api"
import { SidebarCodexQuota } from "./sidebar-codex-quota"
import { SidebarRailIcon } from "./sidebar-navigation-icon"
import { railUtilityClassName } from "./status-bar-action"
import { StatusBarAlerts } from "./status-bar-alerts"
import { useAppUpdate } from "@/components/providers/update-provider"
import { SettingsAbout } from "@/components/settings/settings-about"
import { usePlatform } from "@/hooks/use-platform"
import { isNativeDesktop } from "@/lib/platform"
import { cn } from "@/lib/utils"

const railDestinationClassName =
  "relative flex size-10 shrink-0 items-center justify-center rounded-[12px] bg-clip-content p-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
const selectedDestinationClassName =
  "bg-[#eaeaea] text-sidebar-foreground dark:bg-sidebar-foreground/[0.06]"
const unselectedDestinationClassName =
  "text-[#8d8d8d] hover:bg-sidebar-foreground/5 hover:text-sidebar-foreground dark:text-muted-foreground dark:hover:text-sidebar-foreground"

export function WorkspaceNavigationRail({
  mobile = false,
}: { mobile?: boolean } = {}) {
  const t = useTranslations("Folder.sidebar.navigation")
  const todoText = useTranslations("Todos")
  const { isMac: platformIsMac } = usePlatform()
  const navigation = useSidebarNavigation()
  const update = useAppUpdate()
  const { routeId, setRoute } = useWorkbenchRoute()
  const { isOpen, toggle, close } = useSidebarContext()
  const { unseenFailures } = useAutomationsView()
  const unreadCount = useOptionalTodosView()?.unreadCount ?? 0
  if (!navigation) return null

  const active = isTaskWorkspaceRoute(routeId)
    ? "tasks"
    : routeId === "conversations"
      ? navigation.view
      : routeId
  const statisticsSelected = routeId === "tokenUsage"

  return (
    <nav
      aria-label={t("label")}
      data-workspace-navigation
      data-mobile-navigation={mobile || undefined}
      className="flex h-full min-h-0 w-14 shrink-0 flex-col items-center border-r border-sidebar-border/40 bg-[#f8f8f8] dark:bg-sidebar/80 px-1.5 pb-3 text-sidebar-foreground"
    >
      {!mobile && platformIsMac && isNativeDesktop() ? (
        <div data-drag-region className="h-14 w-full shrink-0" />
      ) : (
        <div aria-hidden="true" className="h-2 w-full shrink-0" />
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {navigation.order.map((id) => {
          const selected = active === id
          const hasUnread = id === "tasks" && unreadCount > 0
          const label = hasUnread
            ? todoText("unreadNavigationLabel", { count: unreadCount })
            : t(id)
          return (
            <button
              key={id}
              type="button"
              title={label}
              aria-label={label}
              aria-current={selected ? "page" : undefined}
              onClick={() => {
                if (
                  id === "automations" ||
                  id === "tasks" ||
                  id === "personalAssistants"
                ) {
                  if (id === "tasks" && !isOpen) toggle()
                  setRoute(id)
                  if (mobile && id !== "tasks") close()
                } else {
                  navigation.setView(id)
                  setRoute("conversations")
                  if (!isOpen) toggle()
                }
              }}
              className={cn(
                railDestinationClassName,
                selected
                  ? selectedDestinationClassName
                  : unselectedDestinationClassName
              )}
            >
              <SidebarRailIcon name={id} selected={selected} />
              {hasUnread && (
                <span
                  aria-hidden="true"
                  className="absolute end-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-700 px-0.5 text-[9px] leading-none font-semibold text-white tabular-nums"
                >
                  {unreadCount > 99 ? "99+" : unreadCount}
                </span>
              )}
              {id === "automations" && unseenFailures > 0 && (
                <span className="absolute right-1 top-1 size-1.5 rounded-full bg-destructive" />
              )}
            </button>
          )
        })}
      </div>
      <div
        data-navigation-utilities
        className="mt-2 flex shrink-0 flex-col items-center gap-1"
      >
        <SidebarCodexQuota compact />
        <button
          type="button"
          aria-label={t("statistics")}
          title={t("statistics")}
          aria-current={statisticsSelected ? "page" : undefined}
          onClick={() => {
            setRoute("tokenUsage")
            if (mobile) close()
          }}
          className={cn(
            railDestinationClassName,
            statisticsSelected
              ? selectedDestinationClassName
              : railUtilityClassName
          )}
        >
          <ChartNoAxesColumn
            className="size-[1.125rem]"
            strokeWidth={statisticsSelected ? 1.9 : 1.7}
          />
        </button>
        <SettingsAbout compact />
        <button
          type="button"
          title={[t("settings"), update?.currentVersion]
            .filter(Boolean)
            .join(" · ")}
          aria-label={t("settings")}
          onClick={() => {
            if (mobile) close()
            void openSettingsWindow().catch(console.error)
          }}
          className={cn(
            "relative flex size-10 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            railUtilityClassName
          )}
        >
          <Settings className="size-[1.125rem]" strokeWidth={1.7} />
        </button>
        <StatusBarAlerts compact />
      </div>
    </nav>
  )
}
