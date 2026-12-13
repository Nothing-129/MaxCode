import { act, render } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { describe, expect, it, vi } from "vitest"
import { AssistantNotifications } from "@/components/personal-assistants/assistant-notifications"
import en from "@/i18n/messages/en.json"
import { source } from "./contract-source"

type Notice = { runId: number; title: string; body: string }

const mocks = vi.hoisted(() => ({
  subscribe: vi.fn(),
  notify: vi.fn(),
  toast: vi.fn(),
}))

vi.mock("@/lib/platform", () => ({ subscribe: mocks.subscribe }))
vi.mock("@/lib/desktop-notification", () => ({ notifyDesktop: mocks.notify }))
vi.mock("sonner", () => ({ toast: { info: mocks.toast } }))

describe("personal assistant routines and reminders", () => {
  it("exposes assistant-owned schedules separately from global Automations", () => {
    const server = source("src-tauri/src/bin/maxcode_server.rs")
    expect(server).toContain("personal_assistant_schedule::runner::run(")
    const api = source("src/lib/personal-assistants-api.ts")
    for (const operation of ["list", "save", "act"]) {
      expect(api).toContain(`"personal_assistant_schedule_${operation}"`)
    }
    expect(api).not.toMatch(/\.call\("automation_/)
  })

  it("shows a reminder once and lets desktop preferences redact it", async () => {
    const unsubscribe = vi.fn()
    mocks.subscribe.mockReset().mockResolvedValueOnce(unsubscribe)
    mocks.notify
      .mockReset()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    mocks.toast.mockClear()
    const { unmount } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <AssistantNotifications />
      </NextIntlClientProvider>
    )

    expect(mocks.subscribe).toHaveBeenCalledWith(
      "app://personal-assistant-notice",
      expect.any(Function)
    )
    const onNotice = mocks.subscribe.mock.calls[0][1] as (
      notice: Notice
    ) => Promise<void>
    await act(async () => {
      await onNotice({
        runId: 42,
        title: "Support inbox",
        body: "Check the reply",
      })
    })
    expect(mocks.notify).toHaveBeenCalledWith("work_task", {
      title: "Support inbox",
      body: "Check the reply",
      redactedTitle: en.personalAssistants.title,
      redactedBody: "",
    })
    expect(mocks.toast).not.toHaveBeenCalled()

    await act(async () => {
      await onNotice({
        runId: 43,
        title: "Support inbox",
        body: "Check the reply",
      })
    })
    expect(mocks.toast).toHaveBeenCalledWith(
      "Support inbox",
      expect.objectContaining({
        id: "assistant-schedule-43",
        description: "Check the reply",
        closeButton: true,
      })
    )
    unmount()
    await Promise.resolve()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })
})
