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
it("counts decoded UTF-8 across chunk boundaries without making a payload-sized Blob", () => {
  const direct = new DirectReads()
  const response = new Response(null, {
    headers: { "Content-Length": "3", "Content-Encoding": "gzip" },
  })
  const bodies = [
    "a".repeat(400000),
    "a".repeat(32767) + "🌱" + "中".repeat(23000),
    ("a".repeat(32767) + "🌱").repeat(4),
    "中\ud800x\udc00",
    "",
  ]
  const blob = vi.fn()
  vi.stubGlobal("Blob", blob)
  for (const body of bodies)
    direct.recordRead("get_conversation", response, body)
  expect(direct.snapshot()).toMatchObject({
    httpBytes: bodies.reduce((sum, body) => sum + Buffer.byteLength(body), 0),
    httpCount: bodies.length,
  })
  expect(blob).not.toHaveBeenCalled()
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
    for (const text of ["a", "回复", ""])
      channel.onmessage({
        data: new Uint8Array([...id, ...Buffer.from(text)]).buffer,
      })
    return new Response(null, { status: 204 })
  })
  const response = await direct.fetch("get_conversation", "/read", init)
  const body = await response.text()
  expect(body).toBe("a回复")
  const blob = vi.fn()
  vi.stubGlobal("Blob", blob)
  direct.recordRead("get_conversation", response, body)
  expect(blob).not.toHaveBeenCalled()
  expect(direct.snapshot()).toMatchObject({
    directBytes: Buffer.byteLength(body),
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

it("serializes a burst of ten reads over the same open direct channel", async () => {
  const { direct, http, channel } = open()
  await direct.connect(origin, "token")
  http.mockImplementation(async (_, options) => {
    await Promise.resolve()
    const header = new Headers(options?.headers).get("x-maxcode-direct")!
    const id = Buffer.from(header.split(":")[1].replace(/-/g, ""), "hex")
    for (const text of ["ok", ""])
      channel.onmessage({
        data: new Uint8Array([...id, ...Buffer.from(text)]).buffer,
      })
    return new Response(null, { status: 204 })
  })
  await Promise.all(
    Array.from({ length: 10 }, async () => {
      const res = await direct.fetch("get_conversation", "/read", init)
      direct.recordRead("get_conversation", res, await res.text())
    })
  )
  expect(direct.snapshot()).toMatchObject({
    directCount: 10,
    httpCount: 0,
    fallbackCount: 0,
  })
  direct.close()
})

it("bounds queue time, skips cancelled reads and falls back only once", async () => {
  vi.useFakeTimers()
  const { direct, http } = open()
  await direct.connect(origin, "token")
  let release!: () => void
  http
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(new Response("first"))
        })
    )
    .mockResolvedValueOnce(new Response("second"))
  const first = direct.fetch("get_conversation", "/read", init)
  const cancel = new AbortController()
  const cancelled = direct.fetch("get_conversation", "/read", {
    signal: cancel.signal,
  })
  const second = direct.fetch("get_conversation", "/read", init)
  cancel.abort()
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" })
  await vi.advanceTimersByTimeAsync(1199)
  expect(http).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  const res = await second
  direct.recordRead("get_conversation", res, await res.text())
  expect(direct.snapshot()).toMatchObject({
    fallbackCount: 1,
    lastFallback: "busy",
  })
  expect(http.mock.calls[2][1]).toBe(init)
  release()
  await first
  expect(http).toHaveBeenCalledTimes(3)
  direct.close()
})
