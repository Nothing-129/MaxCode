import { readFileSync } from "node:fs"
import { render } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { expect, it } from "vitest"
import { FeedbackNotesDisplay } from "@/components/chat/feedback-notes-display"
import enMessages from "@/i18n/messages/en.json"
import { denormalizeSnapshot } from "@/lib/snapshot-denormalize"
import type { LiveSessionSnapshot } from "@/lib/types"

it("restores native feedback once at its original position on a fresh client", () => {
  const created = "2026-12-04T15:00:00Z"
  const ref = { kind: "steering_ref", feedback_id: "native" } as const
  const snapshot: LiveSessionSnapshot = {
    connection_id: "conn-1",
    conversation_id: null,
    folder_id: null,
    external_id: null,
    pending_permission: null,
    modes: null,
    current_mode: null,
    config_options: null,
    prompt_capabilities: null,
    usage: null,
    fork_supported: false,
    available_commands: [],
    selectors_ready: false,
    event_seq: 9,
    status: "prompting",
    active_tool_calls: [],
    feedback: [
      {
        id: "native",
        text: "use pnpm",
        status: "delivered",
        created_at: created,
      },
      { id: "pull", text: "other", status: "delivered", created_at: created },
      { id: "pending", text: "wait", status: "pending", created_at: created },
    ],
    live_message: {
      id: "live",
      role: "assistant",
      started_at: created,
      content: [
        { kind: "text", text: "before" },
        ref,
        ref,
        { kind: "steering_ref", feedback_id: "pending" },
        { kind: "text", text: "after" },
      ],
    },
  }
  expect(denormalizeSnapshot(snapshot).liveMessage?.content).toEqual([
    { type: "text", text: "before" },
    {
      type: "steering",
      id: "native",
      text: "use pnpm",
      createdAt: created,
      blocks: null,
    },
    { type: "text", text: "after" },
  ])
})

it("removes the whole delivered receipt even without a transcript position", () => {
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <FeedbackNotesDisplay
        notes={[
          {
            id: "1",
            text: "done",
            status: "delivered",
            created_at: "2026-12-04",
          },
        ]}
      />
    </NextIntlClientProvider>
  )
  expect(container).toBeEmptyDOMElement()
})

it("groups the status before a borderless single-line pending summary", () => {
  const text = "Please include the latest changes"
  const view = render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <FeedbackNotesDisplay
        notes={[{ id: "1", text, status: "pending", created_at: "2026-12-04" }]}
      />
    </NextIntlClientProvider>
  )
  const summary = view.getByTitle(text)
  const row = summary.parentElement!
  expect(row.textContent).toBe(enMessages.LiveFeedback.pending + "·" + text)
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
