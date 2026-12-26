import { Fragment, type ReactNode } from "react"
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import { LiveTurnStats } from "@/components/message/live-turn-stats"
import { MessageListView } from "@/components/message/message-list-view"
import { OverlayHostHiddenProvider } from "@/components/ui/overlay-host-hidden"
import { WorkbenchRouteProvider } from "@/contexts/workbench-route-context"
import * as mobile from "@/hooks/use-mobile"
import enMessages from "@/i18n/messages/en.json"
import * as api from "@/lib/api"
import type { DbConversationDetail, MessageTurn } from "@/lib/types"
import {
  resetConversationRuntimeStore,
  useConversationRuntimeStore,
} from "@/stores/conversation-runtime-store"
import { source } from "./contract-source"

vi.mock("@/hooks/use-open-file-target", () => ({
  useOpenFileTarget: () => vi.fn(),
}))

vi.mock("@/components/message/virtualized-message-thread", () => ({
  VirtualizedMessageThread: ({
    items,
    renderItem,
    getItemKey,
    onOverflowChange,
    children,
  }: {
    items: unknown[]
    renderItem: (item: unknown, index: number) => ReactNode
    getItemKey: (item: unknown, index: number) => string
    onOverflowChange: (overflow: boolean) => void
    children: ReactNode
  }) => (
    <>
      <button onClick={() => onOverflowChange(true)}>Overflow</button>
      {items.map((item, index) => (
        <Fragment key={getItemKey(item, index)}>
          {renderItem(item, index)}
        </Fragment>
      ))}
      {children}
    </>
  ),
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  resetConversationRuntimeStore()
})

it("loads history only when the desktop rail can actually appear", async () => {
  const isMobile = vi.spyOn(mobile, "useIsMobile").mockReturnValue(true)
  const question = (id: string): MessageTurn => ({
    id,
    role: "user",
    blocks: [{ type: "text", text: id }],
    timestamp: "2026-12-25T12:00:00Z",
  })
  vi.spyOn(api, "getFolderConversation").mockResolvedValue({
    summary: { id: 12, folder_id: 1, agent_type: "codex" },
    turns: [question("latest")],
    turns_total: 2,
    turns_offset: 1,
    user_turns_before_offset: 1,
    prefix_hash: "prefix",
  } as DbConversationDetail)
  const outline = vi
    .spyOn(api, "getFolderConversationOutline")
    .mockResolvedValue({
      turns: [question("earlier")],
      turns_total: 2,
      prefix_hash: "prefix",
    })
  await act(async () => {
    useConversationRuntimeStore.getState().actions.fetchDetail(12)
  })
  const conversation = (hidden = false) => (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <WorkbenchRouteProvider>
        <OverlayHostHiddenProvider hidden={hidden}>
          <MessageListView conversationId={12} agentType="codex" />
        </OverlayHostHiddenProvider>
      </WorkbenchRouteProvider>
    </NextIntlClientProvider>
  )
  const view = render(conversation())
  fireEvent.click(view.getByText("Overflow"))
  expect(view.queryByRole("navigation")).toBeNull()
  expect(outline).not.toHaveBeenCalled()
  isMobile.mockReturnValue(false)
  view.rerender(conversation())
  expect(
    await view.findByRole("button", { name: "1. earlier" })
  ).toBeInTheDocument()
  expect(outline).toHaveBeenCalledExactlyOnceWith(12, 1)
  const rail = view.getByRole("navigation")
  rail.scrollTop = 50
  view.rerender(conversation(true))
  expect(view.queryByRole("navigation")).toBeNull()
  expect(view.container).toHaveTextContent("latest")
  expect(
    view.container.querySelector(
      ".maxcode-user-message-action[data-slot=tooltip-trigger]"
    )
  ).toBeNull()
  view.rerender(conversation())
  expect(view.getByRole("navigation").scrollTop).toBe(50)
  expect(view.getByRole("button", { name: "1. earlier" })).toBeInTheDocument()
  const action = view.container.querySelector<HTMLButtonElement>(
    ".maxcode-user-message-action[data-slot=tooltip-trigger]"
  )!
  expect(action).toBeInTheDocument()
  fireEvent.focus(action)
  expect(await view.findByRole("tooltip")).toHaveTextContent(
    action.textContent!
  )
  expect(outline).toHaveBeenCalledTimes(1)
})

it("keeps streaming in the store while a kept-mounted transcript is covered", () => {
  vi.useFakeTimers()
  const conversation = (hidden: boolean, active = true) => (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <WorkbenchRouteProvider>
        <OverlayHostHiddenProvider hidden={hidden}>
          <MessageListView
            conversationId={12}
            agentType="codex"
            connStatus="prompting"
            isActive={active}
            showMessageNav={false}
          />
        </OverlayHostHiddenProvider>
      </WorkbenchRouteProvider>
    </NextIntlClientProvider>
  )
  const setLiveMessage = (text: string) =>
    useConversationRuntimeStore.getState().actions.setLiveMessage(
      12,
      {
        id: "current-reply",
        role: "assistant",
        startedAt: Date.now(),
        content: [{ type: "text", text }],
      },
      true
    )
  setLiveMessage("First chunk")
  const view = render(conversation(false))
  const clock = () => view.container.querySelector("[data-orb-state]")
  const timer = () => vi.advanceTimersByTime(2_000)
  expect(clock()).toBeInTheDocument()
  view.rerender(conversation(true))
  act(() => {
    setLiveMessage("First chunk\n\nAfter hiding")
    timer()
  })
  expect(view.container).not.toHaveTextContent("After hiding")
  expect(
    useConversationRuntimeStore.getState().byConversationId.get(12)?.liveMessage
      ?.content
  ).toEqual([{ type: "text", text: "First chunk\n\nAfter hiding" }])

  view.rerender(conversation(false))
  act(timer)
  expect(view.container).toHaveTextContent("After hiding")
  view.rerender(conversation(false, false))
  act(() => {
    setLiveMessage("After switching tabs")
    timer()
  })
  expect(view.container).not.toHaveTextContent("After switching tabs")
  view.rerender(conversation(false))
  act(timer)
  expect(view.container).toHaveTextContent("After switching tabs")
})

it("stops the live timer and resumes at the real elapsed time", () => {
  vi.useFakeTimers()
  const message = {
    id: "m",
    role: "assistant" as const,
    startedAt: Date.now(),
    content: [],
  }
  const stats = (paused: boolean) => (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <LiveTurnStats message={message} paused={paused} />
    </NextIntlClientProvider>
  )
  const view = render(stats(false))
  act(() => vi.advanceTimersByTime(2_000))
  const elapsed = () => view.container.querySelector(".tabular-nums")
  expect(elapsed()).toHaveTextContent("2s")
  view.rerender(stats(true))
  act(() => vi.advanceTimersByTime(4_000))
  expect(elapsed()).toHaveTextContent("2s")
  view.rerender(stats(false))
  act(() => vi.advanceTimersByTime(0))
  expect(elapsed()).toHaveTextContent("6s")
})

it("pauses looping decorations without catching one-shot animations", () => {
  expect(source("src/app/globals.css")).toMatch(
    /\.conversation-tab-hidden\s+:is\(\.animate-pulse,[^)]+\)[^{]+\{\s*animation-play-state: paused;/
  )
})
