import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import { RestartRecovery } from "@/components/conversations/restart-recovery"
import type { DbConversationDetail } from "@/lib/types"
import messages from "@/i18n/messages/en.json"

it("never replays an interrupted message without the owner's explicit continuation", async () => {
  const send = vi.fn()
  const detail = {
    interrupted_at_restart: true,
    summary: { status: "in_progress", kind: "regular", external_id: "native" },
  } as DbConversationDetail
  const banner = (blocked: boolean, status: string) => (
    <NextIntlClientProvider locale="en" messages={messages}>
      <RestartRecovery
        detail={{ ...detail, summary: { ...detail.summary, status } }}
        blocked={blocked}
        onContinue={send}
      />
    </NextIntlClientProvider>
  )
  const view = render(banner(true, "in_progress"))
  expect(screen.queryByRole("button")).toBeNull()
  view.rerender(banner(false, "cancelled"))
  expect(screen.queryByRole("button")).toBeNull()
  view.rerender(banner(false, "in_progress"))
  expect(send).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole("button", { name: "Continue task" }))
  expect(send).toHaveBeenCalledExactlyOnceWith(
    messages.Folder.chat.sessionFailure.restartPrompt
  )
  expect(screen.queryByRole("button")).toBeNull()
})
