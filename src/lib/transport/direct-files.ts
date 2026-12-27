import type { DirectReads, UploadTrace } from "./direct-reads"
import { sentPackets, UploadLanes } from "./upload-lanes"

const BLOCK = 512 * 1024
const FRAME = 16384 - 16
const IDLE = 25000

type Upload = {
  file: File
  trace?: UploadTrace
  signal?: AbortSignal
  onProgress?: (loaded: number, total: number) => void
} & (
  | { kind: "attachment"; session_id?: string | null }
  | {
      kind: "workspace"
      root_path: string
      target_path: string
      relative_path?: string | null
    }
)
type Download = {
  kind: "download"
  ticket: string
  write: (bytes: Uint8Array<ArrayBuffer>) => Promise<void>
}

// Upload credits cover one or two independently checked blocks. Downloads
// keep the original single-block window.
async function exchange(
  direct: DirectReads,
  token: string,
  job: Upload | Download
) {
  const trace = job.kind === "download" ? undefined : job.trace
  function note(reason: NonNullable<UploadTrace["reason"]>, code: string) {
    if (trace && !trace.code) {
      trace.reason = reason
      trace.code = code
    }
  }
  if (!token || !crypto.subtle) return note("server", "unsupported")
  const signal = job.kind === "download" ? undefined : job.signal
  const lease = await direct.claimFile(signal)
  if (!lease) return note("busy", direct.activeChannel ? "lease" : "closed")
  const { channel, peer } = lease
  if (trace) trace.route = direct.selectedPath
  const id = crypto.randomUUID()
  const prefix = Uint8Array.from(id.replace(/-/g, "").match(/../g)!, (x) =>
    parseInt(x, 16)
  )
  const lanes =
    job.kind !== "download" &&
    job.file.size >= 8 * 1048576 &&
    lease.parallelUpload &&
    direct.selectedPath === "wan"
      ? new UploadLanes(token, { peer, id }, trace)
      : undefined
  const before =
    trace && job.kind !== "download" && job.file.size >= 1048576
      ? sentPackets(lease.pc)
      : undefined
  let pairStarted: number | undefined
  let prepareMs = 0
  let spareBlock: Uint8Array | undefined
  const controller = new AbortController()
  const abort = () => controller.abort()
  const closed = () => {
    note("timeout", "closed")
    abort()
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (blocks = 1) => {
    clearTimeout(timer)
    timer = setTimeout(
      () => {
        note("timeout", sentLast ? "commit" : offset ? "credit" : "start")
        abort()
      },
      job.kind !== "download" && offset ? blocks * 60000 + 5000 : IDLE
    )
  }
  let offset = 0
  let sentLast = false
  let processing = false
  const buffer = new Uint8Array(BLOCK + 32)
  let used = 0
  function send(data: Uint8Array, target = channel) {
    controller.signal.throwIfAborted()
    if (target.bufferedAmount > 2 * BLOCK + 2048)
      throw Error("File channel stalled")
    const packet = new Uint8Array(16 + data.length)
    packet.set(prefix)
    packet.set(data, 16)
    target.send(packet)
  }
  function sendBlock(data: Uint8Array, target = channel) {
    for (let pos = 0; pos < data.length; pos += FRAME)
      send(data.subarray(pos, pos + FRAME), target)
  }
  async function consume(part: Uint8Array<ArrayBuffer>) {
    if (job.kind === "download") {
      if (part.length <= 32) throw Error("Missing block")
      const bytes = part.subarray(32)
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
      if (!hash.every((v, i) => part[i] === v))
        throw Error("Invalid file block")
      await job.write(bytes)
      offset += bytes.length
      send(Uint8Array.of(1))
    } else {
      const count = part[0]
      if (part.length === 1 && count === 0 && spareBlock) {
        // Only the unconfirmed second block, within this same HTTP request.
        lanes?.retire()
        sendBlock(spareBlock)
        spareBlock = undefined
        pairStarted = undefined
        arm()
        return
      }
      if (
        part.length !== 1 ||
        (count !== 1 && count !== 2) ||
        offset + (count - 1) * BLOCK >= job.file.size
      )
        throw Error("Unexpected file credit")
      const now = performance.now()
      if (pairStarted != null) {
        lanes?.acknowledged(
          now - pairStarted,
          prepareMs,
          job.file.size - offset,
          !!spareBlock
        )
      }
      spareBlock = undefined
      prepareMs = 0
      pairStarted =
        count === 2 && offset + 2 * BLOCK <= job.file.size ? now : undefined
      if (trace) {
        trace.confirmed = offset
        trace.firstCreditMs ??= now - trace.started
      }
      if (offset) job.onProgress?.(offset, job.file.size)
      for (let i = 0; i < count; i++) {
        const start = performance.now()
        const bytes = await job.file.slice(offset, offset + BLOCK).arrayBuffer()
        if (bytes.byteLength !== Math.min(BLOCK, job.file.size - offset))
          throw Error("File changed")
        const data = new Uint8Array(bytes.byteLength + 32)
        data.set(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
        data.set(new Uint8Array(bytes), 32)
        const elapsed = performance.now() - start
        prepareMs += elapsed
        if (trace) trace.prepareMs = (trace.prepareMs ?? 0) + elapsed
        const extra =
          i === 1 && bytes.byteLength === BLOCK ? lanes?.ready : undefined
        if (extra) {
          try {
            // Queue the payload first. Only then commit its digest to the
            // primary. A synchronous failure can still use the original path.
            sendBlock(data.subarray(32), extra)
            spareBlock = data
            if (trace) trace.parallel = "used"
          } catch {
            lanes?.retire()
          }
        }
        if (spareBlock) send(data.subarray(0, 32))
        else sendBlock(data)
        offset += bytes.byteLength
      }
      sentLast = offset === job.file.size
      arm(count)
    }
  }
  function receive({ data }: MessageEvent) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < 16) return
    const head = new Uint8Array(data, 0, 16)
    if (!prefix.every((v, i) => head[i] === v)) return
    const bytes = new Uint8Array(data, 16)
    if (processing || used + bytes.length > buffer.length) {
      note("timeout", "frame")
      return abort()
    }
    if (bytes.length) {
      buffer.set(bytes, used)
      used += bytes.length
      return
    }
    processing = true
    arm()
    void consume(buffer.subarray(0, used))
      .catch(() => {
        note("timeout", "send")
        abort()
      })
      .finally(() => {
        processing = false
        used = 0
      })
  }
  function stopListening() {
    clearTimeout(timer)
    signal?.removeEventListener("abort", abort)
    channel.removeEventListener("message", receive)
    channel.removeEventListener("close", closed)
  }
  try {
    signal?.throwIfAborted()
    signal?.addEventListener("abort", abort, { once: true })
    channel.addEventListener("message", receive)
    channel.addEventListener("close", closed)
    arm()
    const metadata =
      job.kind === "download"
        ? { kind: job.kind, ticket: job.ticket }
        : {
            kind: job.kind,
            upload_window: 2,
            ...(lanes && { parallel_upload: true }),
            name: job.file.name,
            size: job.file.size,
            mime: job.file.type || "application/octet-stream",
            ...(job.kind === "attachment"
              ? { session_id: job.session_id }
              : {
                  root_path: job.root_path,
                  target_path: job.target_path,
                  relative_path: job.relative_path,
                }),
          }
    const res = await fetch("/api/p2p_file", {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ peer, id, ...metadata }),
      signal: controller.signal,
    })
    if (job.kind === "download") {
      if (!res.ok || (await res.json()) !== offset) return
      return { res, offset }
    }
    if (
      res.headers.get("x-maxcode-file") === "discarded" ||
      (!sentLast && res.status >= 500)
    ) {
      const cause = res.headers.get("x-maxcode-file-reason")
      const code =
        cause &&
        ["idle", "deadline", "closed", "hash", "frame", "credit"].includes(
          cause
        )
          ? cause
          : `HTTP ${res.status}`
      return note(
        cause === "idle" || cause === "deadline" ? "timeout" : "server",
        code
      )
    }
    if (res.ok && !sentLast) return note("server", "no-credit")
    const completedAt = performance.now()
    if (res.ok && trace) {
      // A late channel close while sampling stats must not abort the
      // already-committed HTTP response or change the measured transfer time.
      stopListening()
      const serverMs = res.headers.get("x-maxcode-processing-ms")
      if (serverMs && /^\d+$/.test(serverMs))
        trace.processingMs = Number(serverMs)
      const received = res.headers.get("x-maxcode-udp-received")
      if (before && received && /^\d+$/.test(received)) {
        const [start, end, extra] = await Promise.all([
          before,
          sentPackets(lease.pc),
          lanes ? lanes.sent() : 0,
        ])
        if (start != null && end != null && end >= start && extra != null) {
          trace.udpSent = end - start + extra
          trace.udpReceived = Number(received)
        }
      }
    }
    return { res, offset, completedAt }
  } catch (error) {
    signal?.throwIfAborted()
    // An ambiguous final acknowledgement must never cause a second upload.
    if (sentLast) throw error
    return note("timeout", "control")
  } finally {
    // Stop any still-pending slice read before the caller starts HTTP fallback.
    if (!sentLast) abort()
    stopListening()
    lanes?.close()
    lease.release()
  }
}

export async function directUpload(
  direct: DirectReads | undefined,
  token: string,
  job: Upload
) {
  if (!job.file.size || /["\r\n]/.test(job.file.name)) {
    if (job.trace) job.trace.code = "metadata"
    return
  }
  if (direct && !direct.activeChannel) await direct.waitForUpload(job.signal)
  if (!direct?.activeChannel) {
    if (job.trace) job.trace.code = "offline"
    return
  }
  const result = await exchange(direct, token, job)
  if (result?.res.ok) {
    direct.recordFile(result.offset, true, job.trace, result.completedAt)
    job.onProgress?.(result.offset, result.offset)
  }
  return result?.res
}

// A tab may disappear before the deferred object URL cleanup runs. Only sweep
// our own timestamped entries, never another origin-private directory.
async function removeStaleDownloads(dir: FileSystemDirectoryHandle) {
  const entries = dir as FileSystemDirectoryHandle & {
    keys(): AsyncIterable<string>
  }
  for await (const key of entries.keys()) {
    if (
      /^\d{13}-[0-9a-f-]{36}$/.test(key) &&
      Number(key.slice(0, 13)) < Date.now() - 86400000
    )
      await dir.removeEntry(key).catch(() => {})
  }
}

// A disk-backed File lets the existing browser download action keep its name
// and save behavior without materializing an unbounded Blob in the JS heap.
export async function directDownload(
  direct: DirectReads | undefined,
  token: string,
  ticket: string,
  save: (url: string) => void
) {
  if (!direct?.activeChannel || !navigator.storage?.getDirectory) return false
  let writer: FileSystemWritableFileStream | undefined
  let dir: FileSystemDirectoryHandle | undefined
  const name = `${Date.now()}-${crypto.randomUUID()}`
  let handedOff = false
  let url: string | undefined
  const clean = () => {
    if (url) URL.revokeObjectURL(url)
    void dir?.removeEntry(name).catch(() => {})
  }
  try {
    const root = await navigator.storage.getDirectory()
    dir = await root.getDirectoryHandle("maxcode-downloads", { create: true })
    void removeStaleDownloads(dir).catch(() => {})
    const handle = await dir.getFileHandle(name, { create: true })
    writer = await handle.createWritable()
    const out = writer
    const result = await exchange(direct, token, {
      kind: "download",
      ticket,
      write: (bytes) => out.write(bytes),
    })
    if (!result) return false
    await out.close()
    writer = undefined
    const file = await handle.getFile()
    if (file.size !== result.offset) return false
    url = URL.createObjectURL(file)
    save(url)
    handedOff = true
    direct.recordFile(file.size, true)
    setTimeout(clean, 120000)
    return true
  } catch {
    return false
  } finally {
    await writer?.abort().catch(() => {})
    if (!handedOff) clean()
  }
}
