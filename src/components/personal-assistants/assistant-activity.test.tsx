import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/i18n/messages/en.json"
import type { AssistantSchedule } from "@/lib/personal-assistants-api"
import { AssistantActivity } from "./assistant-activity"

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  act: vi.fn(),
  next: vi.fn(),
}))

vi.mock("@/lib/personal-assistants-api", () => ({
  ASSISTANT_SCHEDULE_CHANGED_EVENT: "app://personal-assistant-schedule-changed",
  personalAssistantScheduleList: mocks.list,
  personalAssistantScheduleSave: mocks.save,
  personalAssistantScheduleAct: mocks.act,
}))
vi.mock("@/lib/api", () => ({ automationComputeNextRun: mocks.next }))
vi.mock("@/lib/platform", () => ({
  onTransportReconnect: () => () => {},
  subscribe: async () => () => {},
}))

const label = en.personalAssistants.activity

const routine: AssistantSchedule = {
  id: 7,
  assistantId: "assistant-a",
  name: "Check messages",
  prompt: "Read messages and report those I should answer",
  kind: "routine",
  cron: "*/20 * * * *",
  timezone: "Asia/Shanghai",
  dueAt: null,
  repeat: null,
  enabled: true,
  nextRunAt: "2026-12-10T09:40:00Z",
  queuedAt: null,
  pausedReason: null,
  runs: [],
}

function renderActivity() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AssistantActivity assistantId={routine.assistantId} />
    </NextIntlClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue([])
  mocks.next.mockResolvedValue(null)
})

describe("assistant activity", () => {
  it("creates a 20-minute routine and pauses only the selected assistant's routine", async () => {
    const user = userEvent.setup()
    mocks.save.mockImplementationOnce(async () => {
      mocks.list.mockResolvedValue([routine])
      return routine
    })
    mocks.act.mockImplementationOnce(async () => {
      mocks.list.mockResolvedValue([
        { ...routine, enabled: false, pausedReason: "owner" },
      ])
    })
    renderActivity()

    await user.click(screen.getByRole("button", { name: label.newRoutine }))
    const dialog = within(screen.getByRole("dialog"))
    await user.type(dialog.getByLabelText(label.name), routine.name)
    await user.type(dialog.getByLabelText(label.what), routine.prompt)
    const cron = dialog.getByLabelText(en.Automations.cron)
    await user.clear(cron)
    await user.type(cron, routine.cron!)
    const timezone = dialog.getByLabelText(en.Automations.timezone)
    await user.clear(timezone)
    await user.type(timezone, routine.timezone)
    await user.click(dialog.getByRole("button", { name: label.saveRun }))

    expect(mocks.save).toHaveBeenCalledWith(
      routine.assistantId,
      null,
      expect.objectContaining({
        cron: routine.cron,
        kind: "routine",
        timezone: routine.timezone,
      })
    )
    await screen.findByRole("button", { name: routine.name })
    await user.click(screen.getByRole("button", { name: label.more }))
    await user.click(await screen.findByRole("menuitem", { name: label.pause }))
    expect(mocks.act).toHaveBeenCalledWith(
      routine.assistantId,
      routine.id,
      "pause"
    )
    expect(await screen.findByText(label.paused)).toBeVisible()
  })

  it("edits a repeating reminder in the reminder's own time zone", async () => {
    const user = userEvent.setup()
    const reminder: AssistantSchedule = {
      ...routine,
      id: 8,
      name: "Reply to the team",
      prompt: "Reply to the team",
      kind: "reminder",
      cron: null,
      timezone: "America/New_York",
      dueAt: "2026-11-01T06:30:45Z",
      nextRunAt: "2026-11-01T06:30:45Z",
      repeat: "weekdays",
    }
    mocks.list.mockResolvedValue([reminder])
    mocks.save.mockResolvedValue(reminder)
    renderActivity()

    await user.click(await screen.findByRole("button", { name: reminder.name }))
    let dialog = within(screen.getByRole("dialog"))
    expect(dialog.getByLabelText(label.when)).toHaveValue("2026-11-01T01:30")
    expect(dialog.getByLabelText(label.repeat)).toHaveValue("weekdays")
    await user.click(dialog.getByRole("button", { name: label.save }))
    expect(mocks.save).toHaveBeenLastCalledWith(
      reminder.assistantId,
      reminder.id,
      expect.objectContaining({ dueAt: reminder.dueAt })
    )
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    await user.click(screen.getByRole("button", { name: reminder.name }))
    dialog = within(screen.getByRole("dialog"))
    const when = dialog.getByLabelText(label.when)
    fireEvent.change(when, { target: { value: "2026-07-01T10:45" } })
    await user.click(dialog.getByRole("button", { name: label.save }))
    expect(mocks.save).toHaveBeenLastCalledWith(
      reminder.assistantId,
      reminder.id,
      expect.objectContaining({
        dueAt: "2026-07-01T10:45",
        timezone: "America/New_York",
        repeat: "weekdays",
      })
    )
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  it("snoozes a delivered reminder without treating it as paused", async () => {
    const user = userEvent.setup()
    const reminder: AssistantSchedule = {
      ...routine,
      id: 8,
      name: "Reply to the team",
      kind: "reminder",
      cron: null,
      dueAt: "2026-12-10T09:40:00Z",
      nextRunAt: null,
      runs: [
        {
          id: 1,
          scheduledAt: "2026-12-10T09:40:00Z",
          completedAt: "2026-12-10T09:40:00Z",
          outcome: "reported",
          detail: null,
        },
      ],
    }
    mocks.list.mockResolvedValue([reminder])
    mocks.act.mockImplementationOnce(async () => {
      mocks.list.mockResolvedValue([
        { ...reminder, queuedAt: "2026-12-10T09:55:00Z" },
      ])
    })
    renderActivity()

    expect(await screen.findByText(label.done)).toBeVisible()
    const snooze = screen.getByRole("button", { name: label.snooze15m })
    await user.click(snooze)
    expect(mocks.act).toHaveBeenCalledWith(
      reminder.assistantId,
      reminder.id,
      "snooze"
    )
    await waitFor(() => expect(snooze).not.toBeInTheDocument())
    expect(screen.queryByText(label.done)).toBeNull()
    expect(screen.queryByText(label.paused)).toBeNull()
  })
})
