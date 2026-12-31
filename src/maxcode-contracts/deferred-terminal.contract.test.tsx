import { fireEvent, render, screen } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { expect, it, vi } from "vitest"
import { ContentPartsRenderer } from "@/components/message/content-parts-renderer"
import en from "@/i18n/messages/en.json"
import { getHistoryToolOutput } from "@/lib/api"

vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getHistoryToolOutput: vi.fn(),
}))
vi.mock("@/components/ai-elements/terminal", () => ({
  Terminal: ({ output }: { output: string }) => <pre>{output}</pre>,
}))

it("reads a completed command's full output only on open, and retries a failed fetch", async () => {
  const reference = {
    conversationId: 42,
    turnId: "turn-4",
    blockIndex: 1,
    toolId: "call-1",
    digest: "full-content-digest",
  }
  const read = vi
    .mocked(getHistoryToolOutput)
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce("complete output")
  const view = render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ContentPartsRenderer
        expandedActivity
        role="assistant"
        parts={[
          {
            type: "tool-call",
            toolCallId: reference.toolId,
            toolName: "Bash",
            input: JSON.stringify({ command: "echo test" }),
            output: "preview…",
            deferredOutput: reference,
            state: "output-available",
          },
        ]}
      />
    </NextIntlClientProvider>
  )
  expect(read).not.toHaveBeenCalled()
  const button = view.container.querySelector('button[aria-expanded="false"]')
  expect(button).not.toBeNull()
  fireEvent.click(button!)
  fireEvent.click(await screen.findByRole("button", { name: "Refresh" }))
  expect(await screen.findByText(/complete output/)).toBeInTheDocument()
  expect(read).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenLastCalledWith(reference)
  expect(screen.queryByText(/preview…/)).toBeNull()
})
