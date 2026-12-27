// @vitest-environment-options {"url":"https://work.example/"}
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ComposerConnectionStatus } from "@/components/chat/composer-connection-status"
import { DirectReads } from "@/lib/transport/direct-reads"

const h = vi.hoisted(() => ({
  transport: vi.fn(),
  probe: vi.fn(),
  retry: vi.fn(),
  reconnect: vi.fn(),
}))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/lib/transport", () => ({ activeReadTransport: h.transport }))
vi.mock("@/lib/transport/network-probe", () => ({ measurePath: h.probe }))
vi.mock("@/contexts/acp-connections-context", () => ({
  useConnectionStore: () => ({
    subscribeKey: () => () => {},
    getConnectPending: () => undefined,
    getConnection: () => undefined,
  }),
  useAcpActions: () => ({
    reconnect: h.reconnect,
    getReconnectInfo: () => null,
  }),
}))
vi.mock("@/lib/transport/web-connection-store", () => ({
  subscribeWebConnection: () => () => {},
  getWebConnectionSnapshot: () => "connected",
  getWebConnectionServerSnapshot: () => "connected",
  reconnectWebNow: vi.fn(),
}))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

it("keeps the heartbeat trigger untouched; only a click inside runs a probe, closing aborts it", async () => {
  const direct = new DirectReads()
  h.transport.mockReturnValue({ direct, reconnectDirect: h.retry })
  h.probe.mockImplementation(() => new Promise(() => {}))
  render(<ComposerConnectionStatus tabId="tab" />)
  const trigger = screen.getByRole("button")
  const original = trigger.innerHTML
  expect(h.transport).not.toHaveBeenCalled()
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByText("retryDirect"))
  expect(h.retry).toHaveBeenCalledOnce()
  expect(h.reconnect).not.toHaveBeenCalled()
  expect(h.probe).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(/speedTest · 2 MiB/))
  expect(h.probe).toHaveBeenCalledTimes(1)
  const [path, signal] = h.probe.mock.calls[0]
  expect(path).toBeNull()
  expect(trigger.innerHTML).toBe(original)
  fireEvent.click(trigger)
  await waitFor(() => expect(signal.aborted).toBe(true))
  expect(trigger.innerHTML).toBe(original)
})

it("distinguishes the last HTTPS upload from the active direct route and read fallback", async () => {
  const direct = new DirectReads()
  vi.spyOn(direct, "activeChannel", "get").mockReturnValue({} as RTCDataChannel)
  direct.recordFile(18 * 1048576, false, {
    ...direct.startUpload(),
    code: "HTTP 504",
    reason: "server",
    confirmed: 524288,
  })
  h.transport.mockReturnValue({ direct, reconnectDirect: h.retry })
  render(<ComposerConnectionStatus tabId="tab" />)
  expect(screen.queryByText(/lastUpload/)).toBeNull()
  fireEvent.click(screen.getByRole("button"))
  await screen.findByText(/lastUpload · HTTPS/)
  expect(screen.getByText(/HTTP 504 · confirmed/)).toBeInTheDocument()
  expect(direct.snapshot().fallbackCount).toBe(0)
})

it("measures both paths independently and excludes probes and writes from read totals", async () => {
  const direct = new DirectReads()
  vi.spyOn(direct, "activeChannel", "get").mockReturnValue({} as RTCDataChannel)
  for (const command of ["network_probe", "acp_prompt", "get_conversation"])
    direct.recordRead(command, new Response(), "abc")
  h.transport.mockReturnValue({ direct, reconnectDirect: h.retry })
  h.probe
    .mockRejectedValueOnce(new Error("busy"))
    .mockResolvedValueOnce({ latency: 21, down: 4.2, up: 1.5 })
  render(<ComposerConnectionStatus tabId="tab" />)
  fireEvent.click(screen.getByRole("button"))
  fireEvent.click(await screen.findByText(/speedTest · 4 MiB/))
  await screen.findByText(/21 ms/)
  expect(screen.getByText(/probeFailed/)).toBeInTheDocument()
  expect(h.probe.mock.calls.map((c) => c[0])).toEqual([direct, null])
  expect(direct.snapshot()).toMatchObject({
    httpCount: 1,
    httpBytes: 3,
    directBytes: 0,
  })
})

it("shows completed upload rates and optional raw packet totals without starting a probe", async () => {
  const direct = new DirectReads()
  vi.spyOn(performance, "now").mockReturnValue(10000)
  direct.recordFile(10 * 1048576, true, {
    ...direct.startUpload(),
    started: 0,
    firstCreditMs: 23,
    prepareMs: 47,
    processingMs: 5,
    parallel: "used",
    udpSent: 9213,
    udpReceived: 9196,
  })
  h.transport.mockReturnValue({ direct })
  render(<ComposerConnectionStatus tabId="tab" />)
  fireEvent.click(screen.getByRole("button"))
  const summary = await screen.findByText(/8.39 Mbps · uploadParallel/)
  fireEvent.click(summary)
  expect(summary.closest("details")).toHaveAttribute("open")
  expect(screen.getByText("9213 / 9196")).toBeVisible()
  expect(screen.getByText("47 ms")).toBeVisible()
  expect(h.probe).not.toHaveBeenCalled()
})
