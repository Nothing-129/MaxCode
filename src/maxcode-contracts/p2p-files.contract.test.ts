// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest"
import { directDownload, directUpload } from "@/lib/transport/direct-files"
import { DirectReads } from "@/lib/transport/direct-reads"

const block = 512 * 1024
function setup() {
  const direct = new DirectReads()
  const packets: Uint8Array[] = []
  const channel = Object.assign(new EventTarget(), {
    readyState: "open",
    bufferedAmount: 0,
    send: (p: Uint8Array) => packets.push(p),
  })
  Object.assign(direct, { channel, peer: crypto.randomUUID(), files: true })
  function receive(id: string, bytes: Uint8Array) {
    const prefix = Buffer.from(id.replace(/-/g, ""), "hex")
    for (const part of [bytes, new Uint8Array()]) {
      const frame = new Uint8Array(16 + part.length)
      frame.set(prefix)
      frame.set(part, 16)
      channel.dispatchEvent(new MessageEvent("message", { data: frame.buffer }))
    }
  }
  return { direct, packets, receive }
}
const attachment = {
  kind: "attachment" as const,
  file: new File(["payload"], "report.pdf"),
  session_id: "tab",
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("uploads only metadata over HTTPS and waits for a credit before each bounded file slice", async () => {
  const { direct, packets, receive } = setup()
  const file = new File([new Uint8Array(block + 37).fill(7)], "clip.mp4")
  vi.spyOn(file, "arrayBuffer").mockRejectedValue(Error("unbounded read"))
  const http = vi.fn(async (_: string, init: RequestInit) => {
    const meta = JSON.parse(String(init.body))
    expect(meta).toMatchObject({
      kind: "attachment",
      session_id: "tab",
      size: file.size,
      name: file.name,
    })
    expect(String(init.body).length).toBeLessThan(512)
    for (const len of [block, 37]) {
      receive(meta.id, Uint8Array.of(1))
      await vi.waitFor(() =>
        expect(packets.length).toBe(Math.ceil((32 + len) / 16368))
      )
      expect(packets.every((p) => p.length <= 16384)).toBe(true)
      const bytes = Buffer.concat(packets.splice(0).map((p) => p.subarray(16)))
      expect(bytes.subarray(32)).toEqual(Buffer.alloc(len, 7))
      expect(bytes.subarray(0, 32)).toEqual(
        Buffer.from(await crypto.subtle.digest("SHA-256", bytes.subarray(32)))
      )
    }
    return Response.json({ path: "clip.mp4" })
  })
  vi.stubGlobal("fetch", http)
  const result = await directUpload(direct, "token", { ...attachment, file })
  expect(await result?.json()).toEqual({ path: "clip.mp4" })
  expect(direct.snapshot().directBytes).toBe(file.size)
  expect(http).toHaveBeenCalledOnce()
})

it("waits for an in-flight chat read rather than silently using the relay", async () => {
  const { direct } = setup()
  vi.stubGlobal("window", globalThis)
  let finish!: () => void
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = () => resolve(new Response("ok"))
        })
    )
  )
  const read = direct.fetch("get_conversation", "/read", {
    signal: new AbortController().signal,
  })
  const waiting = direct.claimFile()
  finish()
  await read
  const lease = await waiting
  expect(lease?.channel).toBe(direct.activeChannel)
  lease?.release()
})

it("queues concurrent files and allows cancelling a waiting upload", async () => {
  const { direct } = setup()
  const first = await direct.claimFile()
  const controller = new AbortController()
  const second = direct.claimFile(controller.signal)
  const third = direct.claimFile()
  controller.abort()
  await expect(second).rejects.toMatchObject({ name: "AbortError" })
  first!.release()
  const last = await third
  expect(last?.channel).toBe(first?.channel)
  last!.release()
})

it("does not silently replay an ambiguous last block or a rejected request", async () => {
  const { direct, receive, packets } = setup()
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: string, init: RequestInit) => {
      receive(JSON.parse(String(init.body)).id, Uint8Array.of(1))
      await vi.waitFor(() => expect(packets).toHaveLength(1))
      throw Error("lost final acknowledgement")
    })
  )
  await expect(directUpload(direct, "token", attachment)).rejects.toThrow(
    "lost final"
  )
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 403 }))
  )
  expect((await directUpload(direct, "token", attachment))?.status).toBe(403)
  expect(direct.snapshot().directCount).toBe(0)
})

it("falls back before commit but propagates a user's cancellation", async () => {
  const { direct } = setup()
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 503 }))
  )
  expect(await directUpload(direct, "token", attachment)).toBeUndefined()
  await expect(
    directUpload(direct, "token", {
      ...attachment,
      signal: AbortSignal.abort(),
    })
  ).rejects.toMatchObject({ name: "AbortError" })
  expect(fetch).toHaveBeenCalledOnce()
})

it("keeps confirmed blocks separate from the HTTP retry and records the exact failure", async () => {
  const { direct, receive, packets } = setup()
  const trace = direct.startUpload()
  const file = new File([new Uint8Array(block + 1)], "video.mp4")
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: string, init: RequestInit) => {
      const { id } = JSON.parse(String(init.body))
      receive(id, Uint8Array.of(1))
      await vi.waitFor(() => expect(packets.length).toBe(33))
      receive(id, Uint8Array.of(1))
      await vi.waitFor(() => expect(packets.length).toBe(34))
      return new Response(null, {
        status: 503,
        headers: {
          "x-maxcode-file": "discarded",
          "x-maxcode-file-reason": "idle",
        },
      })
    })
  )
  expect(
    await directUpload(direct, "token", { ...attachment, file, trace })
  ).toBeUndefined()
  direct.recordFile(file.size, false, trace)
  expect(direct.snapshot()).toMatchObject({
    upload: {
      direct: false,
      reason: "timeout",
      code: "idle",
      confirmed: block,
    },
    httpBytes: file.size,
    directBytes: 0,
  })
})

it("rejects a damaged download before publishing or counting it and removes staging", async () => {
  const { direct, receive } = setup()
  const write = vi.fn(),
    abort = vi.fn(async () => {}),
    removeEntry = vi.fn(async () => {}),
    save = vi.fn()
  const dir = {
    removeEntry,
    getFileHandle: async () => ({
      createWritable: async () => ({ write, abort }),
    }),
  }
  vi.stubGlobal("navigator", {
    storage: {
      getDirectory: async () => ({ getDirectoryHandle: async () => dir }),
    },
  })
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: string, init: RequestInit) => {
      receive(JSON.parse(String(init.body)).id, new Uint8Array(35))
      await vi.waitFor(() => expect(init.signal?.aborted).toBe(true))
      return Response.json(3)
    })
  )
  expect(await directDownload(direct, "token", "ticket", save)).toBe(false)
  expect(write).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  expect(abort).toHaveBeenCalledOnce()
  expect(removeEntry).toHaveBeenCalledOnce()
  expect(direct.snapshot().directBytes).toBe(0)
})
