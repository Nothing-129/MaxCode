"use client"

import { useEffect, useId, useRef, useState, type FormEvent } from "react"
import { useLocale, useTranslations } from "next-intl"
import { CronBuilderDialog } from "@/components/automations/cron-builder-dialog"
import { ScheduleLabel } from "@/components/automations/schedule-label"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { automationComputeNextRun } from "@/lib/api"
import { toErrorMessage } from "@/lib/app-error"
import {
  personalAssistantScheduleSave,
  type AssistantSchedule,
  type AssistantScheduleDraft,
} from "@/lib/personal-assistants-api"
import { assistantSelectClassName } from "./assistant-editor"

// MaxCode 0.51.1, routines editor (Apache-2.0): presets, visual cron builder,
// authoritative next-run preview and immediate trial on the first save.
const PRESETS = [
  { key: "presetDaily", cron: "0 9 * * *" },
  { key: "presetWeekdays", cron: "0 9 * * 1-5" },
  { key: "presetWeekly", cron: "0 9 * * 1" },
] as const

const reminderRepeats = ["daily", "weekdays", "weekly", "monthly"] as const

export function formatScheduleTime(
  value: string,
  zone: string,
  locale: string
) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value))
}

function reminderInputTime(value: string, zone: string) {
  const entries = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .formatToParts(new Date(value))
    .map(({ type, value }) => [type, value])
  const parts = Object.fromEntries(entries)
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}

export function AssistantActivityEditor({
  assistantId,
  kind,
  schedule,
  onClose,
  onSaved,
}: {
  assistantId: string
  kind: AssistantScheduleDraft["kind"]
  schedule?: AssistantSchedule
  onClose: () => void
  onSaved: () => void
}) {
  const t = useTranslations("personalAssistants.activity")
  const ta = useTranslations("Automations")
  const locale = useLocale()
  const id = useId()
  const routine = kind === "routine"
  const ownerZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  const [form, setForm] = useState<AssistantScheduleDraft>(() => ({
    kind,
    name: schedule?.name ?? "",
    prompt: schedule?.prompt ?? "",
    timezone: schedule?.timezone ?? ownerZone,
    cron: routine ? (schedule?.cron ?? PRESETS[1].cron) : null,
    dueAt: schedule?.dueAt
      ? reminderInputTime(schedule.dueAt, schedule.timezone)
      : null,
    repeat: schedule?.repeat ?? null,
  }))
  const [builder, setBuilder] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState<{ key: string; time: string } | null>(
    null
  )
  const busy = useRef(false)
  const cron = form.cron?.trim() ?? ""
  const zone = form.timezone.trim() || ownerZone
  const previewKey = `${cron}\n${zone}`
  const nextRun = preview?.key === previewKey ? preview.time : null

  useEffect(() => {
    if (!routine || !cron) return
    let alive = true
    const timer = setTimeout(() => {
      void automationComputeNextRun(cron, zone)
        .then((time) => {
          if (alive && time) setPreview({ key: previewKey, time })
        })
        .catch(() => {
          if (alive) setPreview(null)
        })
    }, 300)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [cron, previewKey, routine, zone])

  function set<K extends keyof AssistantScheduleDraft>(
    field: K,
    value: AssistantScheduleDraft[K]
  ) {
    setForm((previous) => ({ ...previous, [field]: value }))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy.current) return
    const name = form.name.trim()
    const prompt = form.prompt.trim()
    if (!name) return setError(t("needTitle"))
    if (routine && !prompt) return setError(t("needWhat"))
    if (routine && !cron) return setError(t("needCron"))
    const dueAt =
      schedule?.dueAt &&
      zone === schedule.timezone &&
      form.dueAt === reminderInputTime(schedule.dueAt, zone)
        ? schedule.dueAt
        : form.dueAt
    busy.current = true
    setSaving(true)
    setError(null)
    try {
      await personalAssistantScheduleSave(assistantId, schedule?.id ?? null, {
        ...form,
        name,
        prompt: routine ? prompt : prompt || name,
        timezone: zone,
        cron: routine ? cron : null,
        dueAt,
      })
      onSaved()
    } catch (cause) {
      setError(toErrorMessage(cause))
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy.current && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {routine
              ? t(schedule ? "editRoutine" : "newRoutine")
              : t(schedule ? "editReminder" : "newReminder")}
          </DialogTitle>
          <DialogDescription>
            {routine
              ? t(schedule ? "editNote" : "trialNote")
              : t("reminderNote")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} aria-busy={saving} className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>{t("name")}</Label>
            <Input
              id={`${id}-name`}
              required
              maxLength={120}
              disabled={saving}
              value={form.name}
              onChange={(event) => set("name", event.target.value)}
            />
          </div>
          {routine && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-what`}>{t("what")}</Label>
              <Textarea
                id={`${id}-what`}
                required
                maxLength={4000}
                rows={4}
                disabled={saving}
                value={form.prompt}
                aria-describedby={`${id}-what-hint`}
                className="focus-visible:ring-1 focus-visible:ring-ring"
                onChange={(event) => set("prompt", event.target.value)}
              />
              <p
                id={`${id}-what-hint`}
                className="text-xs text-muted-foreground"
              >
                {t("kindBrainHint")}
              </p>
            </div>
          )}
          {routine ? (
            <div className="grid gap-2">
              <Label htmlFor={`${id}-cron`}>{ta("cron")}</Label>
              <div className="flex flex-wrap gap-1.5">
                {PRESETS.map((preset) => (
                  <Button
                    key={preset.key}
                    type="button"
                    size="xs"
                    variant={cron === preset.cron ? "default" : "outline"}
                    aria-pressed={cron === preset.cron}
                    disabled={saving}
                    onClick={() => set("cron", preset.cron)}
                  >
                    {t(preset.key)}
                  </Button>
                ))}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => setBuilder(true)}
                >
                  {t("custom")}
                </Button>
              </div>
              <Input
                id={`${id}-cron`}
                required
                className="font-mono"
                disabled={saving}
                value={form.cron ?? ""}
                aria-describedby={`${id}-cron-preview`}
                onChange={(event) => set("cron", event.target.value)}
              />
              <p
                id={`${id}-cron-preview`}
                className="text-xs text-muted-foreground"
              >
                <ScheduleLabel cron={cron} />
              </p>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-due`}>{t("when")}</Label>
                <Input
                  id={`${id}-due`}
                  type="datetime-local"
                  required
                  disabled={saving}
                  value={form.dueAt ?? ""}
                  onChange={(event) => set("dueAt", event.target.value || null)}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-repeat`}>{t("repeat")}</Label>
                <select
                  id={`${id}-repeat`}
                  disabled={saving}
                  value={form.repeat ?? ""}
                  className={assistantSelectClassName}
                  onChange={(event) => {
                    set(
                      "repeat",
                      reminderRepeats.find(
                        (item) => item === event.target.value
                      ) ?? null
                    )
                  }}
                >
                  <option value="">{t("once")}</option>
                  <option value="daily">{ta("cronFreqDaily")}</option>
                  <option value="weekdays">{ta("cronFreqWeekdays")}</option>
                  <option value="weekly">{ta("cronFreqWeekly")}</option>
                  <option value="monthly">{ta("cronFreqMonthly")}</option>
                </select>
              </div>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-zone`}>{ta("timezone")}</Label>
            <Input
              id={`${id}-zone`}
              placeholder={ownerZone}
              disabled={saving}
              value={form.timezone}
              aria-describedby={`${id}-zone-hint`}
              onChange={(event) => set("timezone", event.target.value)}
            />
            <p id={`${id}-zone-hint`} className="text-xs text-muted-foreground">
              {t("ownerZone", { zone: ownerZone })}
              {nextRun && (
                <>
                  {" · "}
                  {ta("nextRun")} {formatScheduleTime(nextRun, zone, locale)}
                </>
              )}
            </p>
          </div>
          {error && (
            <p className="wrap-anywhere text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={saving}
            >
              {ta("cancel")}
            </Button>
            <Button type="submit" disabled={saving}>
              {t(routine && !schedule ? "saveRun" : "save")}
            </Button>
          </DialogFooter>
        </form>
        {builder && (
          <CronBuilderDialog
            open={builder}
            onOpenChange={setBuilder}
            cron={cron}
            timezone={zone}
            onApply={(value) => set("cron", value)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
