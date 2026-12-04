import { readFileSync } from "node:fs"
import { render } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { expect, it } from "vitest"
import { FeedbackNotesDisplay } from "@/components/chat/feedback-notes-display"
import enMessages from "@/i18n/messages/en.json"

it("groups the status before a borderless single-line feedback summary", () => {
  const text = "Please include the latest changes"
  const view = render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <FeedbackNotesDisplay
        notes={[
          { id: "1", text, status: "delivered", created_at: "2026-12-04" },
        ]}
      />
    </NextIntlClientProvider>
  )
  const summary = view.getByTitle(text)
  const row = summary.parentElement!
  expect(row.textContent).toBe(enMessages.LiveFeedback.delivered + "·" + text)
  expect(summary).toHaveClass("truncate")
  expect(row.className).not.toMatch(/\b(?:border|bg-)/)
})

it("places feedback above the separate composer", () => {
  const source = readFileSync(
    "src/components/chat/conversation-shell.tsx",
    "utf8"
  )
  expect(source).toMatch(/\{feedbackList\}\s*<\/div>[\s\S]*?<ChatInput/)
})
