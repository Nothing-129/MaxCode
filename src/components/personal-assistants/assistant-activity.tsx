"use client"

import { useCallback, useEffect, useId, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import {
  AlarmClock,
  CalendarClock,
  CirclePlay,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
} from "lucide-react"
import { toast } from "sonner"
import { ScheduleLabel } from "@/components/automations/schedule-label"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { toErrorMessage } from "@/lib/app-error"
import {
  ASSISTANT_SCHEDULE_CHANGED_EVENT,
  personalAssistantScheduleAct,
  personalAssistantScheduleList,
  type AssistantSchedule,
  type AssistantScheduleRun,
} from "@/lib/personal-assistants-api"
import { onTransportReconnect, subscribe } from "@/lib/platform"
import { cn } from "@/lib/utils"
import {
  AssistantActivityEditor,
  formatScheduleTime,
} from "./assistant-activity-editor"

// Based on MaxCode 0.51.1 (Apache-2.0), personal-agent/routines-section.tsx
// and routine-bits.tsx. Activity and the action menu belong to one assistant.
const OUTCOME_TONE: Record<AssistantScheduleRun["outcome"], string> = {
  running: "text-primary",
  reported: "text-emerald-700 dark:text-emerald-300",
  quiet: "text-muted-foreground",
  failed: "text-destructive",
  missed: "text-amber-700 dark:text-amber-300",
}

const REPEAT_LABEL = {
  daily: "cronFreqDaily",
  weekdays: "cronFreqWeekdays",
  weekly: "cronFreqWeekly",
  monthly: "cronFreqMonthly",
} as const

type ScheduleAction = Parameters<typeof personalAssistantScheduleAct>[2]

export function AssistantActivity({ assistantId }: { assistantId: string }) {
  const t = useTranslations("personalAssistants.activity")
  const ta = useTranslations("personalAssistants")
  const headingId = useId()
  const [schedules, setSchedules] = useState<AssistantSchedule[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<{
    kind: AssistantSchedule["kind"]
    schedule?: AssistantSchedule
  } | null>(null)
  const request = useRef({ version: 0 })

  const refresh = useCallback(async () => {
    const version = ++request.current.version
    try {
      const result = await personalAssistantScheduleList(assistantId)
      if (version !== request.current.version) return
      setSchedules(result)
      setError(null)
    } catch (cause) {
      if (version === request.current.version) setError(toErrorMessage(cause))
    }
  }, [assistantId])

  useEffect(() => {
    const sequence = request.current
    let disposed = false
    queueMicrotask(() => {
      if (!disposed) void refresh()
    })
    const unsubscribe = subscribe<{ assistantId: string }>(
      ASSISTANT_SCHEDULE_CHANGED_EVENT,
      (event) => {
        if (!disposed && event.assistantId === assistantId) void refresh()
      }
    )
    const offReconnect = onTransportReconnect(() => void refresh())
    return () => {
      disposed = true
      ++sequence.version
      void unsubscribe.then((off) => off()).catch(() => {})
      offReconnect?.()
    }
  }, [assistantId, refresh])

  return (
    <section
      className="h-full min-w-0 overflow-y-auto px-4 py-4 sm:px-6"
      aria-labelledby={headingId}
    >
      <div className="mx-auto max-w-3xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3">
          <h3 id={headingId} className="text-sm font-semibold">
            {t("heading")}
          </h3>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditing({ kind: "routine" })}
            >
              <Plus aria-hidden="true" />
              {t("newRoutine")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditing({ kind: "reminder" })}
            >
              <AlarmClock aria-hidden="true" />
              {t("newReminder")}
            </Button>
          </div>
        </div>
        {error && (
          <div className="flex items-start gap-3 py-3">
            <p role="alert" className="wrap-anywhere text-sm text-destructive">
              {error}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void refresh()}
            >
              {ta("retry")}
            </Button>
          </div>
        )}
        {!schedules && !error && (
          <p className="py-3 text-sm text-muted-foreground" role="status">
            {ta("loading")}
          </p>
        )}
        {schedules?.length === 0 && (
          <p className="py-3 text-sm text-muted-foreground">{t("empty")}</p>
        )}
        {schedules && schedules.length > 0 && (
          <ul aria-label={t("heading")} className="divide-y divide-border/70">
            {schedules.map((schedule) => (
              <ScheduleRow
                key={schedule.id}
                schedule={schedule}
                refresh={refresh}
                onEdit={() => setEditing({ kind: schedule.kind, schedule })}
              />
            ))}
          </ul>
        )}
      </div>
      {editing && (
        <AssistantActivityEditor
          assistantId={assistantId}
          kind={editing.kind}
          schedule={editing.schedule}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void refresh()
          }}
        />
      )}
    </section>
  )
}

function ScheduleRow({
  schedule,
  refresh,
  onEdit,
}: {
  schedule: AssistantSchedule
  refresh: () => Promise<void>
  onEdit: () => void
}) {
  const t = useTranslations("personalAssistants.activity")
  const ta = useTranslations("Automations")
  const locale = useLocale()
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const runningAction = useRef(false)
  const routine = schedule.kind === "routine"
  const running = schedule.runs.some((run) => run.outcome === "running")
  const last = schedule.runs.find((run) => run.outcome !== "running")
  const next =
    schedule.queuedAt &&
    (!schedule.nextRunAt ||
      Date.parse(schedule.queuedAt) < Date.parse(schedule.nextRunAt))
      ? schedule.queuedAt
      : schedule.nextRunAt
  const canSnooze =
    !routine &&
    schedule.enabled &&
    !schedule.queuedAt &&
    schedule.runs.some((run) => run.outcome === "reported")
  const done = canSnooze && !schedule.repeat && !next
  const when = (value: string) =>
    formatScheduleTime(value, schedule.timezone, locale)
  const Icon = routine ? CalendarClock : AlarmClock

  async function act(action: ScheduleAction) {
    if (runningAction.current) return
    runningAction.current = true
    setBusy(true)
    try {
      await personalAssistantScheduleAct(
        schedule.assistantId,
        schedule.id,
        action
      )
      await refresh()
    } catch (cause) {
      toast.error(toErrorMessage(cause))
    } finally {
      runningAction.current = false
      setBusy(false)
    }
  }

  return (
    <li className="min-w-0 py-3" data-assistant-schedule={schedule.kind}>
      <div className="flex min-w-0 items-start gap-2">
        <Icon
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <button
              type="button"
              onClick={onEdit}
              className="wrap-anywhere rounded-sm text-start text-sm font-semibold hover:underline focus-visible:outline-1 focus-visible:outline-ring"
            >
              {schedule.name}
            </button>
            {(!schedule.enabled || done) && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                {t(done ? "done" : "paused")}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs leading-5 text-muted-foreground">
            {schedule.cron && <ScheduleLabel cron={schedule.cron} />}
            {schedule.repeat && (
              <span>{ta(REPEAT_LABEL[schedule.repeat])}</span>
            )}
            <span>{schedule.timezone}</span>
            {running ? (
              <span className="text-primary">{t("outcome.running")}</span>
            ) : schedule.enabled && next ? (
              <span>
                {routine ? ta("nextRun") : t("when")} {when(next)}
              </span>
            ) : null}
          </div>
          {schedule.pausedReason === "failures" && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              {t("pausedFailures")}
            </p>
          )}
          {last && (
            <p
              className={cn(
                "wrap-anywhere text-xs leading-5",
                OUTCOME_TONE[last.outcome]
              )}
            >
              {t("lastRun", { outcome: t(`outcome.${last.outcome}`) })}
              {" · "}
              {when(last.completedAt ?? last.scheduledAt)}
            </p>
          )}
          {canSnooze && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="mt-1"
              disabled={busy || running}
              onClick={() => void act("snooze")}
            >
              {t("snooze15m")}
            </Button>
          )}
          {schedule.runs.length > 0 && (
            <details className="mt-1 text-xs">
              <summary className="cursor-pointer rounded-sm py-1 text-muted-foreground hover:text-foreground focus-visible:outline-1 focus-visible:outline-ring">
                {ta("runHistory")}
              </summary>
              <ol className="mt-1 grid gap-1 border-s border-border ps-2">
                {schedule.runs.map((run) => (
                  <li
                    key={run.id}
                    className="wrap-anywhere text-muted-foreground"
                  >
                    <time dateTime={run.completedAt ?? run.scheduledAt}>
                      {when(run.completedAt ?? run.scheduledAt)}
                    </time>
                    {" · "}
                    <span className={OUTCOME_TONE[run.outcome]}>
                      {t(`outcome.${run.outcome}`)}
                    </span>
                    {run.detail && (
                      <p className="whitespace-pre-wrap">{run.detail}</p>
                    )}
                  </li>
                ))}
              </ol>
            </details>
          )}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={t("more")}
              disabled={busy}
            >
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {routine && (
              <DropdownMenuItem
                disabled={!schedule.enabled || running}
                onSelect={() => void act("runNow")}
              >
                <Play aria-hidden="true" />
                {t("runNow")}
              </DropdownMenuItem>
            )}
            {!done && (
              <DropdownMenuItem
                onSelect={() => void act(schedule.enabled ? "pause" : "resume")}
              >
                {schedule.enabled ? (
                  <Pause aria-hidden="true" />
                ) : (
                  <CirclePlay aria-hidden="true" />
                )}
                {t(schedule.enabled ? "pause" : "resume")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={onEdit}>
              <Pencil aria-hidden="true" />
              {t("edit")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => setDeleting(true)}
            >
              <Trash2 aria-hidden="true" />
              {t("delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(routine ? "deleteRoutine" : "deleteReminder")}
            </AlertDialogTitle>
            <AlertDialogDescription>{schedule.name}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{ta("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => void act("delete")}
            >
              {t("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  )
}
