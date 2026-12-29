"use client"

import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from "react"
import { useNow, useTranslations } from "next-intl"
import {
  Activity,
  Archive,
  ChevronDown,
  Clock,
  Folders,
  Pin,
  Plus,
} from "lucide-react"
import { toast } from "sonner"
import { ScrollArea } from "@/components/ui/scroll-area"
import { FocusableVirtualizer } from "@/components/ui/focusable-virtualizer"
import { usePersistedNavigation } from "@/hooks/use-persisted-navigation"
import { useSidebarScrollMotion } from "@/hooks/use-sidebar-scroll-motion"
import { useTabActions, useTabStore } from "@/contexts/tab-context"
import { useWorkbenchRoute } from "@/contexts/workbench-route-context"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { formatFolderLabelWithAlias } from "@/lib/folder-display"
import {
  isConversationSettled,
  labGroup,
  labSnoozeUntil,
  labSettledAt,
  labGroups,
  labHasWoken,
  labKey,
  type LabGroup,
} from "@/lib/conversation-lab"
import { SessionDetailsDialog } from "./session-details-dialog"
import { ConversationDeleteDialog } from "./conversation-delete-dialog"
import { useOptionalTodosView } from "@/contexts/todos-view-context"
import {
  TodoConversationLinkDialog,
  type TodoConversationLinkTarget,
} from "@/components/todos/todo-conversation-link-dialog"
import { formatConversationTitle } from "@/lib/conversation-title"
import { deleteConversation } from "@/lib/api"
import { useSidebarNavigation } from "@/contexts/sidebar-navigation-context"
import { updatedWithinDateRange } from "@/lib/sidebar-navigation"
import { toErrorMessage } from "@/lib/app-error"
import type { DbConversationSummary, FolderDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import { LabComposeButton, labTool } from "./conversation-lab-projects"
import { LabProjectBadge } from "./lab-project-badge"
import { useLabState } from "./conversation-lab-state"
import { useSettledHistory } from "./use-settled-history"

import { LabRow } from "./conversation-lab-row"

interface Row {
  c: DbConversationSummary
  project: string
  projectId: string
  projectFolder: FolderDetail | null
}
const layouts = ["time", "project"] as const
// Short lists can render immediately, before OverlayScrollbars initializes.
const DIRECT_ROW_LIMIT = 60

// Rows already arrive newest first. Map insertion order also puts the most
// recently updated project first, without merging projects with the same alias.
function groupByProject(rows: Row[]) {
  const projects = new Map<string, Row[]>()
  for (const row of rows) {
    const items = projects.get(row.projectId)
    if (items) items.push(row)
    else projects.set(row.projectId, [row])
  }
  return [...projects.values()]
}

const shelves = ["running", "snoozed", "finished"] as const
const shelfAppearance = {
  pinned: {
    icon: Pin,
    color: "text-muted-foreground hover:bg-interaction-hover",
  },
  running: {
    icon: Activity,
    color: "text-[#1677FF]",
  },
  snoozed: {
    icon: Clock,
    color: "text-muted-foreground hover:bg-interaction-hover",
  },
  finished: {
    icon: Archive,
    color: "text-muted-foreground hover:bg-interaction-hover",
  },
} as const

function LabScrollArea({
  children,
  className,
}: {
  children:
    | React.ReactNode
    | ((viewport: HTMLElement | null) => React.ReactNode)
  className: string
}) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null)
  useSidebarScrollMotion(viewport)

  return (
    <ScrollArea
      className={cn("px-2 [overflow-anchor:none]", className)}
      onViewportRef={setViewport}
    >
      {typeof children === "function" ? children(viewport) : children}
    </ScrollArea>
  )
}

function newestFirst(a: Row, b: Row) {
  return (
    Date.parse(b.c.updated_at) - Date.parse(a.c.updated_at) || b.c.id - a.c.id
  )
}

function LabShelf({
  group,
  mobile = false,
  count,
  onExpandedChange,
  children,
}: {
  mobile?: boolean
  group: keyof typeof shelfAppearance
  count: number
  onExpandedChange?: (open: boolean) => void
  children: (expanded: boolean) => React.ReactNode
}) {
  const t = useTranslations("Folder")
  const key = "maxcode:lab-shelf:" + group
  const label =
    group === "pinned" ? t("sidebar.sectionPinned") : t(`sidebar.lab.${group}`)
  const isActivityShelf = group === "running"
  const { icon: Icon, color } = shelfAppearance[group]
  const [open, setOpen] = useState(() => {
    if (isActivityShelf) return true
    try {
      const saved = localStorage.getItem(key)
      return group === "pinned" ? saved !== "0" : saved === "1"
    } catch {
      return group === "pinned"
    }
  })
  useEffect(() => {
    onExpandedChange?.(open)
  }, [open, onExpandedChange])
  return (
    <>
      <details
        open={open}
        className={cn("group/section shrink-0", isActivityShelf && "mb-2")}
      >
        <summary
          className={cn(
            "flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1 text-xs font-semibold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current",
            mobile && group === "pinned" && "min-h-10",
            color
          )}
          onClick={(e) => {
            e.preventDefault()
            setOpen(!open)
            if (isActivityShelf) return
            try {
              localStorage.setItem(key, open ? "0" : "1")
            } catch {}
          }}
        >
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          {label}
          <span className="font-normal tabular-nums">{count}</span>
          <ChevronDown
            aria-hidden="true"
            className="ms-auto size-3 shrink-0 -rotate-90 rtl:rotate-90 group-open/section:rotate-0 rtl:group-open/section:rotate-0"
          />
        </summary>
        {open && children(true)}
      </details>
      {!open &&
        (group === "snoozed" || group === "finished") &&
        children(false)}
    </>
  )
}

export function ConversationLab({
  mobile,
  onNavigate,
}: {
  mobile: boolean
  onNavigate?: () => void
}) {
  const t = useTranslations("Folder.sidebar")
  const l = useTranslations("Folder.sidebar.lab")
  const untitled = useTranslations("Folder.conversationCard")(
    "untitledConversation"
  )
  const folders = useAppWorkspaceStore((s) => s.allFolders)
  const workspaceRows = useAppWorkspaceStore((s) => s.conversations)
  const loading = useAppWorkspaceStore((s) => s.conversationsLoading)
  const error = useAppWorkspaceStore((s) => s.conversationsError)
  const refresh = useAppWorkspaceStore((s) => s.refreshConversations)
  const {
    openTab,
    openChatModeTab,
    openNewConversationTab,
    openDraftAfterConversationDelete,
  } = useTabActions()
  const { openConversations } = useWorkbenchRoute()
  const selected = useTabStore(
    (s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.conversationId
  )
  const selectedSummary = useTabStore((s) =>
    selected == null ? undefined : s.childSummaries?.get(selected)
  )
  const todoState = useOptionalTodosView()?.state
  const tTodos = useTranslations("Todos")
  const [linkTarget, setLinkTarget] =
    useState<TodoConversationLinkTarget | null>(null)
  const [dialog, setDialog] = useState<{
    kind: "details" | "delete"
    c: DbConversationSummary
  } | null>(null)
  async function remove(c: DbConversationSummary) {
    try {
      await deleteConversation(c.id)
      afterOpen(openDraftAfterConversationDelete(c.id, c.folder_id))
      await refresh()
    } catch (e) {
      toast.error(toErrorMessage(e))
    }
  }
  const [layout, setLayout] = usePersistedNavigation(
    "maxcode:lab-layout",
    "time",
    layouts
  )
  const LayoutIcon = layout === "time" ? Clock : Folders
  const switchLabel =
    layout === "time" ? l("switchToProject") : l("switchToTime")
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(
    () => new Set()
  )
  function toggleProject(id: string) {
    setCollapsedProjects((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const history = useSettledHistory()
  // Only a settled selection can add a row to the paged list. Moving from
  // an ordinary conversation to a draft must not refilter and sort history.
  const selectedSettled = useMemo(() => {
    if (!history.enabled || selected == null) return
    const row = workspaceRows.find((item) => item.id === selected)
    if (row) return isConversationSettled(row) ? row : undefined
    return selectedSummary?.lab_settled_at ? selectedSummary : undefined
  }, [history.enabled, workspaceRows, selected, selectedSummary])
  const conversations = useMemo(() => {
    if (!history.enabled) return workspaceRows
    // Live events can include settled rows. Keep the current tab visible
    // while collapsed, without duplicating it when its page arrives.
    const all = new Map(history.items.map((c) => [c.id, c]))
    if (selectedSettled && !all.has(selectedSettled.id))
      all.set(selectedSettled.id, selectedSettled)
    for (const row of workspaceRows) {
      if (!isConversationSettled(row) || all.has(row.id)) all.set(row.id, row)
    }
    return Array.from(all.values())
  }, [history.enabled, history.items, workspaceRows, selectedSettled])
  const now = useNow({ updateInterval: 5000 }).getTime()
  const { marks, signals, seenFailures, change } = useLabState()
  const { date, endDate, startTime, endTime } = useSidebarNavigation() ?? {}
  const chatLabel = t("sectionChats")
  const rows = useMemo(() => {
    const byId = new Map(folders.map((f) => [f.id, f]))
    return conversations
      .flatMap((c): Row[] => {
        if (
          (!c.pinned_at &&
            date &&
            endDate &&
            startTime &&
            endTime &&
            !updatedWithinDateRange(
              c.updated_at,
              date,
              endDate,
              startTime,
              endTime
            )) ||
          c.hide_from_conversation_list ||
          c.parent_id != null ||
          (c.kind !== "regular" && c.kind !== "chat")
        )
          return []
        const folder = byId.get(c.folder_id)
        const root = byId.get(folder?.parent_id ?? c.folder_id) ?? folder
        const project =
          root && root.kind !== "chat" && c.kind !== "chat" ? root : null
        return [
          {
            c,
            project: project ? formatFolderLabelWithAlias(project) : chatLabel,
            projectId: project ? String(project.id) : "none",
            projectFolder: project,
          },
        ]
      })
      .sort(newestFirst)
  }, [conversations, folders, chatLabel, date, endDate, startTime, endTime])
  const groups = useMemo(() => {
    const g: Record<LabGroup, Row[]> = {
      pinned: [],
      main: [],
      running: [],
      snoozed: [],
      finished: [],
    }
    for (const row of rows)
      g[
        labGroup(row.c, marks.get(labKey(row.c)), now, signals.get(row.c.id))
      ].push(row)
    const markedAt = (r: Row) => {
      const mark = marks.get(labKey(r.c))
      return (
        (r.c.lab_settled_at || labSettledAt(mark)) ??
        labSnoozeUntil(mark) ??
        Date.parse(r.c.updated_at)
      )
    }
    g.pinned.sort(
      (a, b) => Date.parse(b.c.pinned_at!) - Date.parse(a.c.pinned_at!)
    )
    g.finished.sort((a, b) => markedAt(b) - markedAt(a))
    g.snoozed.sort((a, b) => markedAt(a) - markedAt(b))
    return g
  }, [rows, marks, now, signals])
  const finishedCount = history.enabled
    ? history.total +
      groups.finished.filter(({ c }) => !isConversationSettled(c)).length
    : groups.finished.length
  const visibleShelves = shelves.filter((group) =>
    group === "finished"
      ? finishedCount > 0 || mobile
      : groups[group].length > 0
  )
  const [settledLimit, setSettledLimit] = useState(10)
  function afterOpen(opened: unknown) {
    if (!opened) {
      toast.info(t("folderHeaderMenu.splitLimitReached"))
      return false
    }
    openConversations()
    onNavigate?.()
    return true
  }
  function start(f?: FolderDetail) {
    afterOpen(f ? openNewConversationTab(f.id, f.path) : openChatModeTab())
  }
  function open(c: DbConversationSummary) {
    const opened = afterOpen(
      openTab(c.folder_id, c.id, c.agent_type, c.title ?? undefined)
    )
    if (!opened) return false
    if (!isConversationSettled(c) && labHasWoken(marks.get(labKey(c)), now))
      change(c)
    return true
  }
  function renderRow(
    group: LabGroup,
    { c, project, projectId, projectFolder }: Row
  ) {
    return (
      <LabRow
        key={labKey(c)}
        c={c}
        project={project}
        hasProject={projectId !== "none"}
        projectColor={projectFolder?.color}
        group={group}
        grouped={group === "main" && layout === "project"}
        mark={marks.get(labKey(c))}
        now={now}
        selected={selected === c.id}
        open={() => open(c)}
        signal={signals.get(c.id)}
        failureSeen={seenFailures.get(labKey(c)) === signals.get(c.id)?.edge}
        change={(mark) =>
          change(
            c,
            mark,
            typeof mark === "number" && mark > now
              ? signals.get(c.id)?.edge
              : undefined
          )
        }
        details={() => setDialog({ kind: "details", c })}
        remove={() => setDialog({ kind: "delete", c })}
        linkTodo={
          todoState &&
          (todoState.mode === "personal" || todoState.active_team_id)
            ? () =>
                setLinkTarget({
                  conversationId: c.id,
                  title: formatConversationTitle(c.title) || untitled,
                  scopeId:
                    todoState.mode === "personal"
                      ? "personal"
                      : todoState.active_team_id!,
                  scopeName:
                    todoState.mode === "personal"
                      ? tTodos("personalMode")
                      : (todoState.teams.find(
                          (team) => team.id === todoState.active_team_id
                        )?.name ?? tTodos("teamMode")),
                })
            : undefined
        }
      />
    )
  }
  function renderRows(group: LabGroup, expanded = true) {
    const items = groups[group]
    const paged = group === "finished" && history.enabled
    const limit = group === "finished" && !paged ? settledLimit : items.length
    const visible = items.filter(
      (r, i) => (expanded && i < limit) || r.c.id === selected
    )
    const remaining = paged ? history.remaining : items.length - visible.length
    return (
      <>
        {visible.map((item) => renderRow(group, item))}
        {expanded && paged && history.pending && (
          <p role="status" className="px-3 py-1 text-xs text-muted-foreground">
            {l("loading")}
          </p>
        )}
        {expanded &&
          remaining > 0 &&
          !(paged && (history.pending || history.error)) && (
            <button
              className="px-3 py-1 text-xs text-muted-foreground"
              onClick={
                paged ? history.loadMore : () => setSettledLimit(limit + 25)
              }
            >
              {t("showMoreConversations", {
                count: remaining,
              })}
            </button>
          )}
      </>
    )
  }

  // One scroll range for the pinned shelf, project headings and conversations.
  // Keep rows as data so a large project doesn't build every menu and draft.
  const mainItems: (Row | ReactElement)[] = []
  if (groups.pinned.length > 0) {
    mainItems.push(
      <Fragment key="pinned">
        <LabShelf mobile={mobile} group="pinned" count={groups.pinned.length}>
          {() => renderRows("pinned")}
        </LabShelf>
        <hr
          aria-hidden="true"
          data-lab-pinned-divider=""
          className="mx-2 my-1.5 border-sidebar-border/60"
        />
      </Fragment>
    )
  }
  if (layout === "time") {
    for (const row of groups.main) mainItems.push(row)
  } else {
    for (const [index, items] of groupByProject(groups.main).entries()) {
      const { projectId, project, projectFolder } = items[0]
      const expanded = !collapsedProjects.has(projectId)
      const composeLabel = l("composeInProject", { project })
      mainItems.push(
        <div key={projectId} className={index > 0 ? "pt-3" : undefined}>
          <div className="group/project flex items-center rounded-md pe-0.5 hover:bg-interaction-hover">
            <button
              type="button"
              className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-xs font-semibold text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2"
              aria-expanded={expanded}
              onClick={() => toggleProject(projectId)}
            >
              <LabProjectBadge name={projectId === "none" ? null : project} />
              <span className="truncate">{project}</span>
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  "size-3.5 shrink-0",
                  !expanded && "-rotate-90 rtl:rotate-90"
                )}
              />
            </button>
            <button
              type="button"
              aria-label={composeLabel}
              title={composeLabel}
              className={cn(
                labTool,
                "opacity-0 group-hover/project:opacity-100 group-focus-within/project:opacity-100 [@media(hover:none)]:opacity-100"
              )}
              onClick={() => start(projectFolder ?? undefined)}
            >
              <Plus aria-hidden="true" className="size-4" />
            </button>
          </div>
        </div>
      )
      if (expanded) {
        for (const row of items) mainItems.push(row)
      }
    }
  }
  if (!error && !finishedCount && !labGroups.some((g) => groups[g].length)) {
    mainItems.push(
      <p
        key="empty"
        role="status"
        className="p-2 text-xs text-muted-foreground"
      >
        {loading || history.pending
          ? l("loading")
          : t("noMatchingConversations")}
      </p>
    )
  }
  function renderItem(item: Row | ReactElement) {
    return "c" in item ? renderRow("main", item) : item
  }
  return (
    <section
      aria-label={t("navigation.lab")}
      className="flex min-h-0 flex-1 flex-col pb-2"
    >
      <div
        data-sidebar-actions
        className={cn(
          "relative flex shrink-0 items-center gap-1.5 ps-1.5 pe-2",
          mobile ? "pe-1.5 pb-2.5" : "pb-3",
          mobile && groups.pinned.length > 0 && "pb-3.5"
        )}
      >
        <LabComposeButton start={start} />
        {/* Center the 40px touch target without stretching the 32px action row. */}
        <button
          type="button"
          className={cn(labTool, mobile && "-my-1 h-10 w-8")}
          aria-label={switchLabel}
          title={switchLabel}
          onClick={() => setLayout(layout === "time" ? "project" : "time")}
        >
          <LayoutIcon aria-hidden="true" className="size-4" />
        </button>
        {groups.pinned.length > 0 && (
          <hr
            aria-hidden="true"
            data-lab-toolbar-divider=""
            className={cn(
              "pointer-events-none absolute inset-x-4 border-sidebar-border/60",
              mobile ? "bottom-1.75" : "bottom-1.5"
            )}
          />
        )}
      </div>
      {history.error && (
        <button
          className="mx-2 p-2 text-start text-xs text-destructive"
          onClick={history.retry}
        >
          {history.error} · {l("retry")}
        </button>
      )}
      {error && (
        <button
          onClick={() => void refresh()}
          className="mx-2 p-2 text-start text-xs text-destructive"
        >
          {error} · {l("retry")}
        </button>
      )}
      <div className="min-h-0 flex-1">
        <LabScrollArea className="h-full">
          {(viewport) => {
            if (groups.main.length <= DIRECT_ROW_LIMIT)
              return mainItems.map(renderItem)
            // OverlayScrollbars creates its real viewport after mount.
            if (!viewport) return null
            const current = mainItems.findIndex(
              (item) => "c" in item && item.c.id === selected
            )
            // The compact project rows and two-line timeline rows need
            // independent height estimates when switching layouts.
            return (
              <FocusableVirtualizer
                key={layout}
                data={mainItems}
                scrollRef={{ current: viewport }}
                getKey={(item) => ("c" in item ? labKey(item.c) : item.key!)}
                currentIndex={current}
                bufferSize={400}
              >
                {renderItem}
              </FocusableVirtualizer>
            )
          }}
        </LabScrollArea>
      </div>
      {visibleShelves.length > 0 && (
        <LabScrollArea className="min-h-0 max-h-[55%] shrink-0 border-t border-sidebar-border/60">
          {visibleShelves.map((group) => (
            <LabShelf
              key={group}
              group={group}
              count={
                group === "finished" ? finishedCount : groups[group].length
              }
              onExpandedChange={
                group === "finished" ? history.setExpanded : undefined
              }
            >
              {(expanded) => renderRows(group, expanded)}
            </LabShelf>
          ))}
        </LabScrollArea>
      )}
      {linkTarget && (
        <TodoConversationLinkDialog
          target={linkTarget}
          onClose={() => setLinkTarget(null)}
        />
      )}
      {dialog?.kind === "details" && (
        <SessionDetailsDialog
          open
          summary={dialog.c}
          onOpenChange={(open) => {
            if (!open) setDialog(null)
          }}
        />
      )}
      {dialog?.kind === "delete" && (
        <ConversationDeleteDialog
          open
          title={dialog.c.title}
          onConfirm={() => void remove(dialog.c)}
          onOpenChange={(open) => {
            if (!open) setDialog(null)
          }}
        />
      )}
    </section>
  )
}
