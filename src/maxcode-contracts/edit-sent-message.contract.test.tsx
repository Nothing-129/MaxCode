import { readFileSync } from "node:fs"
import { fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { describe, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import enMessages from "@/i18n/messages/en.json"
import { SentMessageEditButton } from "@/components/message/sent-message-edit-button"

function localized(children: ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {children}
    </NextIntlClientProvider>
  )
}

describe("MaxCode: edit sent messages", () => {
  it("opens the original readable text, with no action on read-only surfaces", () => {
    const onEdit = vi.fn()
    const parts = [{ type: "text" as const, text: "Fix C:\\\\tmp &amp; logs" }]
    const view = render(localized(<SentMessageEditButton parts={parts} />))
    expect(screen.queryByRole("button")).toBeNull()
    view.rerender(
      localized(<SentMessageEditButton parts={parts} onEdit={onEdit} />)
    )
    fireEvent.click(screen.getByRole("button", { name: "Edit message" }))
    expect(onEdit).toHaveBeenCalledWith("Fix C:\\tmp & logs")
    view.rerender(
      localized(<SentMessageEditButton parts={[]} onEdit={onEdit} />)
    )
    expect(screen.queryByRole("button")).toBeNull()
  })

  it("keeps the desktop edit slot stable when the composer becomes available", () => {
    const parts = [
      { type: "text" as const, text: "每天处理积分任务。".repeat(100) },
    ]
    const view = render(localized(<SentMessageEditButton parts={parts} />))
    const slot = view.container.firstElementChild
    expect(slot).toHaveClass("size-6", "shrink-0", "max-md:hidden")
    expect(screen.queryByRole("button")).toBeNull()

    view.rerender(
      localized(<SentMessageEditButton parts={parts} onEdit={vi.fn()} />)
    )
    expect(view.container.firstElementChild).toBe(slot)
    const button = screen.getByRole("button", { name: "Edit message" })
    expect(slot).toContainElement(button)
    expect(button).toHaveClass("maxcode-user-message-action")
  })

  it("offers edit as soon as the workspace shows its composer", () => {
    const source = readFileSync(
      "src/components/conversations/conversation-detail-panel.tsx",
      "utf8"
    )
    expect(source).toContain(
      "const composerAvailable = !isWelcomeMode && !acpLoadError"
    )
    expect(source).toContain(
      "onEditMessage={composerAvailable ? handleEditSentMessage : undefined}"
    )
  })

  it("immediately stops and fills the normal composer without a dialog or automatic send", () => {
    const source = readFileSync(
      "src/components/conversations/conversation-detail-panel.tsx",
      "utf8"
    )
    const start = source.indexOf("const handleEditSentMessage")
    const handler = source.slice(start, source.indexOf("\n  )\n", start) + 5)
    expect(handler).toContain("if (!text.trim()) return")
    expect(handler).toContain("mqCancelEditing()")
    expect(handler).toContain("composerDraftRef.current?.replaceText(text)")
    expect(handler).toContain('setComposerInject({ text, mode: "replace" })')
    expect(handler).not.toMatch(/await|connectionReady/)
    expect(handler).toContain('if (connStatus === "prompting")')
    expect(handler).toContain("acpActions.cancel(tabId)")
    expect(handler).not.toMatch(
      /mqRequeueFront|mqEnqueue|handleSend|lifecycleSend/
    )
    expect(source).not.toContain("SentMessageEditor")
    expect(source).toContain("composerDraftRef={composerDraftRef}")
    const list = readFileSync(
      "src/components/message/message-list-view.tsx",
      "utf8"
    )
    expect(list).toMatch(
      /<UserMessageCopyButton[^>]+\/>\s*<SentMessageEditButton/
    )
    expect(list).toContain("onEditMessage={onEditMessage}")
  })
})
