"use client"
import { ConversationActionsMenu } from "./conversation-actions-menu"

import { formatConversationTitle } from "@/lib/conversation-title"
import { useState } from "react"
import { useFormatter, useLocale, useNow, useTranslations } from "next-intl"
import {
  AlarmClock,
  CircleCheck,
  CircleAlert,
  CircleDotDashed,
  ShieldQuestionMark,
  MessageCircleQuestionMark,
  SquarePen,
  Clock,
  Pin,
  Undo2,
} from "lucide-react"
import { toast } from "sonner"
import { AgentIcon } from "@/components/agent-icon"
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { updateConversationTitle } from "@/lib/api"
import { toErrorMessage } from "@/lib/app-error"
import { isImeCompositionKey } from "@/lib/ime-composition"
import {
  compactLabTime,
  formatLabWorkingDuration,
  isLabCompletionStatus,
  labHasWoken,
  labSnoozeUntil,
  labSettledAt,
  type LabGroup,
  type LabMark,
} from "@/lib/conversation-lab"
import type { DbConversationSummary } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useConversationUnreadStore } from "@/stores/conversation-unread-store"
import { useConversationRuntimeStore } from "@/stores/conversation-runtime-store"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { CustomSnooze, SnoozeChoices } from "./conversation-lab-snooze"
import { ConversationUnreadDot } from "./conversation-unread-dot"
import { LabProjectBadge } from "./lab-project-badge"
import type { LabSignal } from "@/lib/conversation-lab-status"
import {
  buildConversationDraftStorageKey,
  loadMessageInputDraftV2,
} from "@/lib/message-input-draft"
import { formatRelative } from "./sidebar-conversation-grouping"
import { labTool } from "./conversation-lab-projects"

const rowAction = cn(labTool, "hover:bg-transparent")
const replaceWithActions =
  "group-hover/row:hidden group-has-[[aria-haspopup=menu][data-state=open]]/row:hidden"

const badgeStyles = {
  approval: [ShieldQuestionMark, "text-amber-700 dark:text-amber-400"],
  input: [MessageCircleQuestionMark, "text-indigo-600 dark:text-indigo-300"],
  working: [LabActivityIcon, "text-[#1677FF]"],
  goal: [LabActivityIcon, "text-[#1677FF]"],
  waiting: [CircleDotDashed, "text-muted-foreground"],
  failed: [CircleAlert, "text-destructive"],
  limited: [CircleAlert, "text-amber-700 dark:text-amber-400"],
  woken: [AlarmClock, "text-orange-700 dark:text-orange-400"],
} as const

function LabActivityIcon({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block shrink-0 rounded-full border-[1.5px] border-current/25 border-t-current border-r-current animate-spin motion-reduce:animate-none",
        className
      )}
    />
  )
}

function LabAgent({
  agent,
  visible,
}: {
  agent: DbConversationSummary["agent_type"]
  visible: boolean
}) {
  return (
    <AgentIcon
      agentType={agent}
      className={cn(
        "size-3.5 opacity-70",
        !visible &&
          "invisible group-hover/row:visible group-focus-within/row:visible"
      )}
    />
  )
}

export function LabRowMetadata({
  c,
  project,
  hasProject,
  now,
  showAgent,
}: {
  c: DbConversationSummary
  project: string
  hasProject: boolean
  now?: number
  showAgent: boolean
}) {
  const format = useFormatter()
  const updated = Date.parse(c.updated_at)
  const time =
    now !== undefined && Number.isFinite(updated)
      ? format.relativeTime(now - updated < 60_000 ? now : updated, now)
      : undefined
  return (
    <span className="flex min-w-0 items-center gap-1.5 overflow-hidden text-xs text-muted-foreground">
      {(hasProject || !time) && (
        <span className="truncate" title={project}>
          {project}
        </span>
      )}
      {hasProject && time && <span aria-hidden="true">·</span>}
      {time && (
        <time dateTime={c.updated_at} className="shrink-0 tabular-nums">
          {time}
        </time>
      )}
      <LabAgent agent={c.agent_type} visible={showAgent} />
    </span>
  )
}

function WorkingDuration({ start }: { start: number }) {
  const now = useNow({ updateInterval: 1000 })
  return (
    <span className="tabular-nums" dir="ltr">
      {formatLabWorkingDuration(now.getTime() - start)}
    </span>
  )
}

export function LabRow({
  c,
  project,
  hasProject,
  projectColor,
  group,
  grouped = false,
  mixedAgents = false,
  mark,
  now,
  selected,
  open,
  change,
  signal,
  failureSeen,
  linkTodo,
  details,
  remove,
}: {
  c: DbConversationSummary
  project: string
  hasProject: boolean
  projectColor?: string
  group: LabGroup
  grouped?: boolean
  mixedAgents?: boolean
  mark?: LabMark
  now: number
  selected: boolean
  open: () => void
  change: (mark?: LabMark) => void
  signal?: LabSignal
  failureSeen: boolean
  linkTodo?: () => void
  details: () => void
  remove: () => void
}) {
  const l = useTranslations("Folder.sidebar.lab")
  const sidebar = useTranslations("Folder.sidebar")
  const t = useTranslations("Folder.conversationCard")
  const locale = useLocale()
  const [custom, setCustom] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState("")
  const [saving, setSaving] = useState(false)
  const update = useAppWorkspaceStore((s) => s.updateConversationLocal)
  const unread = useConversationUnreadStore((s) => s.unreadIds.has(c.id))
  const started = useConversationRuntimeStore((s) =>
    group === "running"
      ? s.byConversationId.get(c.id)?.liveMessage?.startedAt
      : undefined
  )
  const snoozed = group === "snoozed"
  const finished = group === "finished"
  const compact = snoozed || finished
  const singleLine = compact || grouped
  const action = snoozed ? "wake" : finished ? "unsettle" : "finish"
  const wake = () => change()
  const toggleSettlement = () =>
    change(finished ? undefined : { settledAt: Date.now() })
  const title = formatConversationTitle(c.title) || t("untitledConversation")
  const ActionIcon = snoozed ? AlarmClock : finished ? Undo2 : CircleCheck
  const liveKind =
    signal?.kind === "preparing" ||
    (signal?.kind === "failed" && signal.runFailure && failureSeen)
      ? undefined
      : (signal?.kind ?? (c.status === "in_progress" ? "working" : undefined))
  const showWoke = !compact && !liveKind && labHasWoken(mark, now)
  const canSnooze =
    signal?.kind !== "approval" &&
    signal?.kind !== "preparing" &&
    !signal?.child
  const hasDraft =
    !selected &&
    !!loadMessageInputDraftV2(buildConversationDraftStorageKey(c.id))
  const status = liveKind ?? (showWoke ? "woken" : undefined)
  const showCompletion = !status && unread && isLabCompletionStatus(c.status)
  const isWorking = status === "working" || status === "goal"
  const hideRowActions =
    !compact && (group === "running" || isWorking || status === "waiting")
  const BadgeIcon = status ? badgeStyles[status][0] : undefined
  const automationStart = c.automation_started_at
    ? Date.parse(c.automation_started_at)
    : NaN
  const start = Number.isFinite(automationStart)
    ? automationStart
    : (signal?.startedAt ?? started)
  const hasTimer = isWorking && start != null && Number.isFinite(start)
  const shelfNamesStatus = group === "running" && status === "working"
  const showAgent = mixedAgents || selected
  async function rename() {
    if (!name.trim() || saving) return
    setSaving(true)
    try {
      await updateConversationTitle(c.id, name.trim())
      update(c.id, { title: name.trim() })
      setRenaming(false)
    } catch (e) {
      toast.error(toErrorMessage(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn(
              "group/row relative grid grid-cols-[minmax(0,1fr)_auto] items-center rounded-lg",
              group === "main" && !grouped
                ? "[--lab-row-inset:0.3125rem]"
                : "[--lab-row-inset:0.4375rem]",
              selected
                ? "bg-black/[0.065] dark:bg-white/[0.12]"
                : "hover:bg-interaction-hover dark:hover:bg-interaction-hover/50"
            )}
          >
            {/* Hover controls size the last column. On two-line rows only
                the metadata yields space, so the title never jumps. */}
            <button
              onClick={open}
              aria-current={selected ? "page" : undefined}
              className={cn(
                "col-span-full row-start-1 grid grid-cols-subgrid items-center gap-y-0.5 rounded-lg px-2 text-start",
                compact ? "py-1.5" : "py-(--lab-row-inset)",
                grouped && "ps-[1.625rem]"
              )}
            >
              {compact ? (
                <span className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span title={project}>
                    <LabProjectBadge
                      name={hasProject ? project : null}
                      folderColor={projectColor}
                    />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sidebar-foreground">
                    {title}
                  </span>
                  <span
                    className={cn(
                      "flex shrink-0 items-center gap-1",
                      replaceWithActions,
                      snoozed && "text-amber-600 dark:text-amber-400"
                    )}
                  >
                    {snoozed && <Clock className="size-3" />}
                    {snoozed
                      ? compactLabTime(
                          (labSnoozeUntil(mark) ?? now) - now,
                          locale,
                          true
                        )
                      : compactLabTime(
                          now -
                            (c.lab_settled_at ||
                              labSettledAt(mark) ||
                              Date.parse(c.updated_at)),
                          locale
                        )}
                  </span>
                </span>
              ) : (
                <>
                  <span
                    className={cn(
                      "flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground",
                      !grouped && "col-span-full"
                    )}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <span
                        className="truncate text-sm font-normal text-sidebar-foreground"
                        title={title}
                      >
                        {title}
                      </span>
                      {grouped && (
                        <LabAgent agent={c.agent_type} visible={showAgent} />
                      )}
                    </span>
                    {hasDraft && (
                      <SquarePen
                        role="img"
                        aria-label={l("draft")}
                        className="size-3.5 shrink-0"
                      />
                    )}
                    {c.pinned_at && <Pin className="size-3 shrink-0" />}
                    {status && BadgeIcon ? (
                      <span
                        aria-hidden={showWoke || undefined}
                        className={cn(
                          "inline-flex shrink-0 items-center whitespace-nowrap font-medium",
                          status === "working" && hasTimer
                            ? "gap-1.5"
                            : "gap-1",
                          badgeStyles[status][1],
                          showWoke && (grouped ? "hidden" : "invisible")
                        )}
                      >
                        <BadgeIcon
                          aria-hidden="true"
                          className={isWorking ? "size-2.5" : "size-3.5"}
                        />
                        <span
                          className={shelfNamesStatus ? "sr-only" : undefined}
                        >
                          {l(status)}
                        </span>
                        {hasTimer && <WorkingDuration start={start} />}
                      </span>
                    ) : showCompletion ? (
                      <ConversationUnreadDot
                        label={`${l("done")} · ${sidebar("unreadBadge")}`}
                        className="bg-[#52C41A]"
                      />
                    ) : grouped ? (
                      <time
                        dateTime={c.updated_at}
                        className={cn(
                          "shrink-0 tabular-nums",
                          replaceWithActions
                        )}
                      >
                        {formatRelative(c.updated_at, now)}
                      </time>
                    ) : null}
                  </span>
                  {!grouped && (
                    <LabRowMetadata
                      c={c}
                      project={project}
                      hasProject={hasProject}
                      now={
                        group === "running" || isWorking || showCompletion
                          ? undefined
                          : now
                      }
                      showAgent={showAgent}
                    />
                  )}
                </>
              )}
            </button>
            {!hideRowActions && (
              <div
                className={cn(
                  "relative col-start-2 row-start-1 me-1 hidden items-center group-hover/row:flex has-[[data-state=open]]:flex",
                  !singleLine && "self-end"
                )}
              >
                {!compact && canSnooze && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        tabIndex={-1}
                        className={rowAction}
                        aria-label={l("snooze")}
                        title={l("snooze")}
                      >
                        <Clock className="size-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <SnoozeChoices
                        snooze={change}
                        custom={() => setCustom(true)}
                      />
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                <button
                  tabIndex={-1}
                  className={cn(
                    rowAction,
                    !singleLine && "w-auto gap-1 px-1.5 text-xs"
                  )}
                  onClick={snoozed ? wake : toggleSettlement}
                  title={l(action)}
                  aria-label={l(action)}
                >
                  <ActionIcon className="size-3.5" />
                  {!singleLine && l("settleShort")}
                </button>
              </div>
            )}
            {showWoke && (
              <button
                type="button"
                aria-label={l("dismissWoke")}
                title={l("dismissWoke")}
                onClick={() => change()}
                className={cn(
                  "inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-sm text-xs font-medium text-orange-700 hover:underline focus-visible:ring-2 dark:text-orange-400",
                  grouped
                    ? "col-start-3 row-start-1 me-2"
                    : "absolute end-2 top-(--lab-row-inset)"
                )}
              >
                <AlarmClock aria-hidden="true" className="size-3.5" />
                {l("woken")}
              </button>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ConversationActionsMenu
            context
            conversation={c}
            folderId={c.folder_id}
            pinned={!!c.pinned_at}
            rename={() => {
              setName(title)
              setRenaming(true)
            }}
            details={details}
            remove={remove}
            linkTodo={linkTodo}
          />
        </ContextMenuContent>
      </ContextMenu>
      {custom && (
        <CustomSnooze close={() => setCustom(false)} snooze={change} />
      )}
      {renaming && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!saving) setRenaming(v)
          }}
        >
          <DialogContent>
            <DialogTitle>{t("renameConversation")}</DialogTitle>
            <form
              className="grid gap-3"
              onSubmit={(e) => {
                e.preventDefault()
                void rename()
              }}
            >
              <Input
                autoFocus
                aria-label={t("rename")}
                value={name}
                disabled={saving}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeCompositionKey(e) && e.key === "Enter")
                    e.preventDefault()
                }}
              />
              <Button disabled={!name.trim() || saving}>{t("save")}</Button>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
