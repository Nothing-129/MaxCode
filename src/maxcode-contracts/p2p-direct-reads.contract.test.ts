// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest"
import { DirectReads } from "@/lib/transport/direct-reads"

const origin = "https://work.example"
const init = { method: "POST", signal: new AbortController().signal }
function open() {
  const channel = {
    readyState: "open",
    onmessage: vi.fn<(event: { data: ArrayBuffer }) => void>(),
  }
  class Peer {
    createDataChannel() {
      return channel
    }
    async createOffer() {
      return { sdp: "mock" }
    }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    close() {}
  }
  vi.stubGlobal("window", globalThis)
  vi.stubGlobal("RTCPeerConnection", Peer)
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ peer: "session", sdp: "test" }))
  vi.stubGlobal("fetch", http)
  const direct = new DirectReads()
  return { direct, http, channel }
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
it("only negotiates authenticated HTTPS, never redirects writes or retries a rejection", async () => {
  const { direct, http } = open()
  await direct.connect("http://work.example", "token")
  await direct.connect(origin, "")
  expect(http).not.toHaveBeenCalled()
  await direct.connect(origin, "token")
  http.mockResolvedValue(new Response(null, { status: 401 }))
  await direct.fetch("acp_prompt", "/send", init)
  expect(http.mock.calls[1][1]).toBe(init)
  expect((await direct.fetch("get_conversation", "/read", init)).status).toBe(
    401
  )
  expect(http).toHaveBeenCalledTimes(3)
  direct.close()
})
it("assembles matching binary chunks even before HTTP acknowledges diversion", async () => {
  const { direct, http, channel } = open()
  await direct.connect(origin, "token")
  http.mockImplementationOnce(async (_, options) => {
    const header = new Headers(options?.headers).get("x-maxcode-direct")!
    const id = Buffer.from(header.split(":")[1].replace(/-/g, ""), "hex")
    channel.onmessage({ data: new ArrayBuffer(16) })
    for (const text of ["a", "b", ""])
      channel.onmessage({
        data: new Uint8Array([...id, ...Buffer.from(text)]).buffer,
      })
    return new Response(null, { status: 204 })
  })
  const response = await direct.fetch("get_conversation", "/read", init)
  const body = await response.text()
  expect(body).toBe("ab")
  direct.recordRead("get_conversation", response, body)
  expect(direct.snapshot()).toMatchObject({
    directBytes: 2,
    directCount: 1,
    httpCount: 0,
  })
  direct.close()
})
it("falls back once without the direct header when the channel stalls", async () => {
  vi.useFakeTimers()
  const { direct, http } = open()
  await direct.connect(origin, "token")
  http
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response("via HTTP"))
  const read = direct.fetch("read_workspace_file_base64", "/file", init)
  await vi.advanceTimersByTimeAsync(4100)
  const response = await read
  const body = await response.text()
  expect(body).toBe("via HTTP")
  direct.recordRead("read_workspace_file_base64", response, body)
  expect(direct.snapshot()).toMatchObject({
    httpCount: 1,
    fallbackCount: 1,
    lastFallback: "timeout",
  })
  expect(http.mock.calls[2][1]).toBe(init)
  direct.close()
})

it("never reports HTTP probe payload as direct or retries a failed probe", async () => {
  const { direct, http } = open()
  await direct.connect(origin, "token")
  http.mockResolvedValueOnce(new Response("not direct"))
  await expect(direct.fetch("network_probe", "/probe", init)).rejects.toThrow(
    "not delivered directly"
  )
  expect(http).toHaveBeenCalledTimes(2)
  expect(direct.snapshot()).toMatchObject({ httpCount: 0, directCount: 0 })
  direct.close()
})

it("cancels an in-flight direct read without issuing a fallback request", async () => {
  const { direct, http } = open()
  await direct.connect(origin, "token")
  const controller = new AbortController()
  http.mockResolvedValueOnce(new Response(null, { status: 204 }))
  const read = direct.fetch("get_conversation", "/read", {
    ...init,
    signal: controller.signal,
  })
  controller.abort()
  await expect(read).rejects.toMatchObject({ name: "AbortError" })
  expect(http).toHaveBeenCalledTimes(2)
  direct.close()
})
