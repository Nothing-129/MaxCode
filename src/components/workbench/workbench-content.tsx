"use client"

import { useRef, type ComponentType } from "react"
import dynamic from "next/dynamic"
import { useSurfaceTransition } from "@/hooks/use-surface-transition"
import {
  useWorkbenchRoute,
  type WorkbenchRouteId,
} from "@/contexts/workbench-route-context"
import { CanvasPage, CanvasPageTitle } from "@/components/canvas/canvas-page"
import { ForgeChromeActions } from "@/components/forge/forge-chrome-actions"
import { ForgePage, ForgePageTitle } from "@/components/forge/forge-page"
import {
  PersonalAssistantsPage,
  PersonalAssistantsPageTitle,
} from "@/components/personal-assistants/personal-assistants-page"
import { TodosChromeActions } from "@/components/todos/todos-chrome-actions"
import { TodosPage, TodosPageTitle } from "@/components/todos/todos-page"

// Both title and body come from the same module. Eagerly importing even the
// small title would pull the page and its editors/charts into every chat.
const AutomationsPage = dynamic(() =>
  import("@/components/automations/automations-page").then(
    (m) => m.AutomationsPage
  )
)
const AutomationsPageTitle = dynamic(() =>
  import("@/components/automations/automations-page").then(
    (m) => m.AutomationsPageTitle
  )
)
const TokenUsagePage = dynamic(() =>
  import("@/components/token-usage/token-usage-page").then(
    (m) => m.TokenUsagePage
  )
)
const TokenUsagePageTitle = dynamic(() =>
  import("@/components/token-usage/token-usage-page").then(
    (m) => m.TokenUsagePageTitle
  )
)

/**
 * Registry of full-page routes that take over the main content region. The
 * `"conversations"` route is the default workspace and is intentionally absent
 * here — it is the fallback rendered underneath. To add a new left-sidebar
 * route: extend WorkbenchRouteId, add an entry below, and add a SidebarNavButton
 * that calls `setRoute("<id>")`.
 */
const WORKBENCH_ROUTES: Partial<Record<WorkbenchRouteId, ComponentType>> = {
  automations: AutomationsPage,
  personalAssistants: PersonalAssistantsPage,
  tasks: TodosPage,
  forge: ForgePage,
  tokenUsage: TokenUsagePage,
  canvas: CanvasPage,
}

/** Optional per-route content for the window-chrome strip above the page
 *  (the h-10 band the fixed corner overlays sit on) — e.g. the page title. */
const WORKBENCH_ROUTE_STRIPS: Partial<Record<WorkbenchRouteId, ComponentType>> =
  {
    automations: AutomationsPageTitle,
    personalAssistants: PersonalAssistantsPageTitle,
    tasks: TodosPageTitle,
    forge: ForgePageTitle,
    tokenUsage: TokenUsagePageTitle,
    canvas: CanvasPageTitle,
  }

/** What a chrome cluster hands its route's buttons: the host's own button
 *  metrics, so one component fits both the desktop overlay (`h-6`) and the
 *  mobile title bar (`h-8`) without knowing which it is in. */
export interface WorkbenchChromeActionsProps {
  buttonClassName: string
  iconClassName: string
}

/** Optional per-route buttons for the window's top-right chrome cluster, drawn
 *  to the LEFT of the settings gear. A full-page route hides the terminal and
 *  aux toggles (they act on the workspace it covers), so its own page-level
 *  controls take that space instead of crowding the page. */
const WORKBENCH_ROUTE_CHROME_ACTIONS: Partial<
  Record<WorkbenchRouteId, ComponentType<WorkbenchChromeActionsProps>>
> = {
  forge: ForgeChromeActions,
  tasks: TodosChromeActions,
}

/**
 * Renders the active non-conversation route page, or nothing when the
 * conversation workspace is active. WorkspaceContent overlays this on top of the
 * (kept-mounted, hidden) conversation surface so live sessions survive the swap.
 */
export function WorkbenchRoutePage() {
  const { routeId } = useWorkbenchRoute()
  const surfaceRef = useRef<HTMLDivElement>(null)
  useSurfaceTransition(surfaceRef, routeId)
  const Page =
    WORKBENCH_ROUTES[routeId === "taskConversation" ? "tasks" : routeId]
  return Page ? (
    <div
      ref={surfaceRef}
      className="h-full min-h-0"
      hidden={routeId === "taskConversation"}
      inert={routeId === "taskConversation" || undefined}
    >
      <Page />
    </div>
  ) : null
}

/** The active route's strip content (page title), or nothing. */
export function WorkbenchRouteStrip() {
  const { routeId } = useWorkbenchRoute()
  const Strip = WORKBENCH_ROUTE_STRIPS[routeId]
  return Strip ? <Strip /> : null
}

/** The active route's chrome-cluster buttons, or nothing. Rendered by both
 *  chrome hosts (RightEdgeChrome on desktop, FolderTitleBar on mobile). */
export function WorkbenchRouteChromeActions(
  props: WorkbenchChromeActionsProps
) {
  const { routeId } = useWorkbenchRoute()
  const Actions = WORKBENCH_ROUTE_CHROME_ACTIONS[routeId]
  return Actions ? <Actions {...props} /> : null
}

/** Whether the active route contributes chrome-strip content — lets the host
 *  style the band (e.g. its bottom border) only when a title renders. */
export function useHasWorkbenchRouteStrip(): boolean {
  const { routeId } = useWorkbenchRoute()
  return WORKBENCH_ROUTE_STRIPS[routeId] != null
}
