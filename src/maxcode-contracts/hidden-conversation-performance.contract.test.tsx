import { Fragment, type ReactNode } from "react"
import { act, cleanup, render } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import { LiveTurnStats } from "@/components/message/live-turn-stats"
import { MessageListView } from "@/components/message/message-list-view"
import { OverlayHostHiddenProvider } from "@/components/ui/overlay-host-hidden"
import { WorkbenchRouteProvider } from "@/contexts/workbench-route-context"
import enMessages from "@/i18n/messages/en.json"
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
    children,
  }: {
    items: unknown[]
    renderItem: (item: unknown, index: number) => ReactNode
    getItemKey: (item: unknown, index: number) => string
    children: ReactNode
  }) => (
    <>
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
  vi.useRealTimers()
  resetConversationRuntimeStore()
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
