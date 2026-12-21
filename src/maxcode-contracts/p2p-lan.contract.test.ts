// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest"
import { prioritizeLan, selectedRoute } from "@/lib/transport/direct-route"
import { DirectReads } from "@/lib/transport/direct-reads"

const candidate = (ip: string) =>
  `a=candidate:1 1 udp 2130706431 ${ip} 39086 typ host`
const wan = candidate("203.0.113.4")
const locals = ["192.168.1.1", "10.5.1.1", "172.31.0.1"].map(candidate)
const sdp = ["v=0", wan, ...locals, "a=end-of-candidates", ""].join("\r\n")

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("retains every LAN interface and does not terminate trickle before public fallback", () => {
  const plan = prioritizeLan(sdp)
  expect(plan.sdp).toBe(["v=0", ...locals, ""].join("\r\n"))
  expect(plan.later).toEqual([wan.slice(2)])
  for (const single of [wan, ...locals])
    expect(prioritizeLan(single)).toEqual({ sdp: single, later: [] })
})

it.each([
  ["192.168.10.123", "lan"],
  ["172.16.0.1", "lan"],
  ["172.32.0.1", "wan"],
  ["203.0.113.8", "wan"],
  ["host.local", "unknown"],
  [undefined, "unknown"],
])("labels only the selected remote address %s", async (address, expected) => {
  const pc = {
    getStats: async () =>
      new Map<string, unknown>([
        ["other", { type: "remote-candidate", address: "10.0.1.9" }],
        ["transport", { type: "transport", selectedCandidatePairId: "p" }],
        ["p", { type: "candidate-pair", remoteCandidateId: "remote" }],
        ["remote", { type: "remote-candidate", address }],
      ]),
  } as unknown as RTCPeerConnection
  expect(await selectedRoute(pc)).toBe(expected)
})

it.each([true, false])(
  "only tries public ICE when LAN is unavailable (connected: %s)",
  async (connected) => {
    vi.useFakeTimers()
    const channel = { readyState: "connecting", onopen: () => {} }
    const fallback = vi.fn(async () => {})
    class Peer {
      createDataChannel() {
        return channel
      }
      async createOffer() {
        return { sdp: "local" }
      }
      async setLocalDescription() {}
      async setRemoteDescription() {}
      addIceCandidate = fallback
      close() {}
    }
    vi.stubGlobal("window", globalThis)
    vi.stubGlobal("RTCPeerConnection", Peer)
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ peer: "peer", sdp }))
    )
    const direct = new DirectReads()
    await direct.connect("https://example.test", "token")
    expect(fallback).not.toHaveBeenCalled()
    if (connected) {
      channel.readyState = "open"
      channel.onopen()
    }
    await vi.advanceTimersByTimeAsync(700)
    expect(fallback).toHaveBeenCalledTimes(connected ? 0 : 1)
    direct.close()
  }
)
