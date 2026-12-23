import { prioritizeLan, selectedRoute, type DirectRoute } from "./direct-route"

// Only opt in idempotent reads. Commands and authentication always use HTTP.
const readable = new Set([
  "get_conversation",
  "acp_get_session_snapshot",
  "acp_get_session_snapshot_by_conversation",
  "read_workspace_file_base64",
])

const MAX_BODY = 16 * 1024 * 1024
const INACTIVITY_MS = 4000

// Current tab only. Desktop hosts must not imply that a remote peer is connected.
const listeners = new Set<() => void>()
let status = ""
function report(value: string) {
  status = value
  listeners.forEach((notify) => notify())
}
export function subscribeDirectReads(notify: () => void) {
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
  }
}
export const directReadStatus = () => status

export type ReadFallback = "busy" | "timeout" | "size" | "server"
export type UploadTrace = {
  started: number
  route: DirectRoute
  confirmed: number
  reason?: ReadFallback
  code?: string
}
export class DirectReads {
  private files = false
  private fileBusy = false
  private readonly fileWaiters = new Set<() => void>()
  async claimFile(signal?: AbortSignal) {
    const channel = this.activeChannel
    if (!channel || !this.files || !this.peer) return
    // Concurrent selections should share the direct channel, not send all but
    // the first file through the relay. A queued upload can still be cancelled.
    while (this.fileBusy || this.pending) {
      const waitingForRead = !!this.pending
      signal?.throwIfAborted()
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(deadline)
          this.fileWaiters.delete(wake)
          signal?.removeEventListener("abort", wake)
          resolve()
        }
        const deadline = waitingForRead
          ? setTimeout(wake, INACTIVITY_MS)
          : undefined
        signal?.addEventListener("abort", wake, { once: true })
        this.fileWaiters.add(wake)
      })
      signal?.throwIfAborted()
      if (channel !== this.activeChannel || (waitingForRead && this.pending))
        return
    }
    if (channel !== this.activeChannel) return
    this.fileBusy = true
    return {
      channel,
      peer: this.peer,
      release: () => {
        this.fileBusy = false
        this.fileWaiters.forEach((wake) => wake())
      },
    }
  }
  startUpload(): UploadTrace {
    return { started: performance.now(), route: this.route, confirmed: 0 }
  }
  recordFile(bytes: number, direct: boolean, trace?: UploadTrace) {
    const m = { ...this.metrics }
    if (direct) {
      m.directCount++
      m.directBytes += bytes
    } else {
      m.httpCount++
      m.httpBytes += bytes
    }
    if (trace)
      m.upload = {
        ...trace,
        bytes,
        direct,
        elapsed: performance.now() - trace.started,
      }
    this.metrics = m
    listeners.forEach((notify) => notify())
  }
  private delivered = new WeakSet<Response>()
  private fallbacks = new WeakMap<Response, ReadFallback>()
  private metrics = {
    upload: undefined as
      | (UploadTrace & { bytes: number; direct: boolean; elapsed: number })
      | undefined,
    directBytes: 0,
    httpBytes: 0,
    directCount: 0,
    httpCount: 0,
    fallbackCount: 0,
    lastFallback: null as ReadFallback | null,
  }
  snapshot = () => this.metrics
  get connecting() {
    return !!this.pc && !this.activeChannel
  }
  get activeChannel() {
    return this.channel?.readyState === "open" ? this.channel : undefined
  }

  // Decoded payload bytes, not socket traffic. Never count probes, commands,
  // protocol overhead or unrelated HTTP requests in the direct-read ratio.
  recordRead(command: string, response: Response, body: string) {
    if (!readable.has(command)) return
    const bytes = new Blob([body]).size
    const m = { ...this.metrics }
    if (this.delivered.has(response)) {
      m.directBytes += bytes
      m.directCount++
    } else {
      m.httpBytes += bytes
      m.httpCount++
      let reason = this.fallbacks.get(response)
      if (reason === "server" && (bytes < 32768 || bytes > MAX_BODY))
        reason = "size"
      if (reason) {
        m.fallbackCount++
        m.lastFallback = reason
      }
    }
    this.metrics = m
    listeners.forEach((notify) => notify())
  }
  private pc?: RTCPeerConnection
  private channel?: RTCDataChannel
  private peer?: string
  private retry?: number
  private handshake?: number
  private publicFallback?: number
  private route: DirectRoute = "unknown"
  get selectedPath() {
    return this.route
  }
  private async updatePath(pc: RTCPeerConnection) {
    const route = await selectedRoute(pc)
    if (this.pc !== pc || !this.activeChannel) return
    this.route = route
    report(
      route === "unknown"
        ? "HTTPS + P2P"
        : `HTTPS + P2P · ${route.toUpperCase()}`
    )
  }
  private pending?: {
    id: string
    receive: (part: Uint8Array) => void
    finish: (body?: Blob) => void
  }

  close() {
    window.clearTimeout(this.retry)
    window.clearTimeout(this.publicFallback)
    this.files = false
    this.route = "unknown"
    window.clearTimeout(this.handshake)
    this.pending?.finish()
    const pc = this.pc
    this.pc = this.peer = this.channel = undefined
    pc?.close()
    if (pc) report("HTTPS")
  }

  async connect(base: string, token: string) {
    this.close()
    if (
      !token ||
      !base.startsWith("https://") ||
      !window.RTCPeerConnection ||
      !window.crypto?.randomUUID
    )
      return
    let pc: RTCPeerConnection
    try {
      pc = new RTCPeerConnection()
    } catch {
      return
    }
    this.pc = pc
    report("HTTPS → P2P…")
    const failed = () => {
      if (this.pc !== pc) return
      this.close()
      this.retry = window.setTimeout(
        () => void this.connect(base, token),
        120000
      )
    }
    this.handshake = window.setTimeout(failed, 18000)
    try {
      const channel = pc.createDataChannel("maxcode-read-v1")
      this.channel = channel
      channel.binaryType = "arraybuffer"
      channel.onopen = () => {
        if (this.pc !== pc) return
        window.clearTimeout(this.handshake)
        window.clearTimeout(this.publicFallback)
        report("HTTPS + P2P")
        void this.updatePath(pc)
        const ice = pc.sctp?.transport?.iceTransport
        if (ice)
          ice.onselectedcandidatepairchange = () => void this.updatePath(pc)
      }
      channel.onclose = channel.onerror = failed
      pc.onconnectionstatechange = () => {
        if (
          pc.connectionState === "failed" ||
          pc.connectionState === "disconnected"
        )
          failed()
      }
      channel.onmessage = ({ data }) => {
        if (
          this.pc !== pc ||
          !this.pending ||
          !(data instanceof ArrayBuffer) ||
          data.byteLength < 16
        )
          return
        const id = Array.from(new Uint8Array(data, 0, 16), (b) =>
          b.toString(16).padStart(2, "0")
        ).join("")
        if (id === this.pending.id)
          this.pending.receive(new Uint8Array(data, 16))
      }
      // ICE-lite only needs the browser's checks; no client STUN or trickle signaling.
      const offer = await pc.createOffer()
      if (this.pc !== pc) return
      const res = await fetch(`${base}/api/p2p_offer`, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ sdp: offer.sdp }),
        signal: AbortSignal.timeout(10000),
      })
      if (this.pc !== pc) return
      if (!res.ok || res.status === 204) {
        if (res.status === 503) failed()
        else this.close()
        return
      }
      const { sdp, peer, files } = await res.json()
      if (this.pc !== pc) return
      this.peer = peer
      this.files = files === true
      await pc.setLocalDescription(offer)
      const plan = prioritizeLan(sdp)
      await pc.setRemoteDescription({ type: "answer", sdp: plan.sdp })
      if (plan.later.length && this.pc === pc && !this.activeChannel) {
        this.publicFallback = window.setTimeout(() => {
          if (this.pc !== pc || this.activeChannel) return
          for (const candidate of plan.later) {
            void pc
              .addIceCandidate({ candidate, sdpMLineIndex: 0 })
              .catch(failed)
          }
        }, 650)
      }
    } catch {
      failed()
    }
  }

  async fetch(
    command: string,
    url: string,
    init: RequestInit & { signal: AbortSignal }
  ): Promise<Response> {
    if (
      !(readable.has(command) || command === "network_probe") ||
      !this.peer ||
      this.channel?.readyState !== "open" ||
      this.pending ||
      this.fileWaiters.size ||
      this.fileBusy
    ) {
      if (command === "network_probe") throw Error("Direct channel unavailable")
      if (!readable.has(command) || !this.activeChannel || !this.pending)
        return fetch(url, init)
      const response = await fetch(url, init)
      this.fallbacks.set(response, "busy")
      return response
    }
    const id = crypto.randomUUID()
    const headers = new Headers(init.headers)
    headers.set("x-maxcode-direct", `${this.peer}:${id}`)
    // Data can arrive before the HTTP acknowledgement. Install the receiver first.
    let resolve!: (body?: Blob) => void
    const body = new Promise<Blob | undefined>((r) => {
      resolve = r
    })
    let timer: number | undefined
    const chunks: BlobPart[] = []
    let total = 0
    const finish = (value?: Blob) => {
      window.clearTimeout(timer)
      if (this.pending?.finish === finish) {
        this.pending = undefined
        this.fileWaiters.forEach((wake) => wake())
      }
      resolve(value)
    }
    const abort = () => finish()
    const arm = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(abort, INACTIVITY_MS)
    }
    this.pending = {
      id: id.replace(/-/g, ""),
      finish,
      receive: (part) => {
        if (!part.length) {
          finish(new Blob(chunks))
          return
        }
        total += part.length
        if (total > MAX_BODY) {
          finish()
          return
        }
        chunks.push(part.slice())
        arm()
      },
    }
    init.signal.addEventListener("abort", abort, { once: true })
    try {
      const res = await fetch(url, { ...init, headers })
      if (res.status !== 204) {
        if (command === "network_probe") {
          await res.body?.cancel()
          throw Error("Probe was not delivered directly")
        }
        this.fallbacks.set(res, "server")
        return res
      }
      if (this.pending?.finish === finish) arm()
      const data = await body
      init.signal.throwIfAborted()
      // Only retry a diverted read; never retry an HTTP error or a mutation.
      if (!data) {
        if (command === "network_probe") throw Error("Probe interrupted")
        const fallback = await fetch(url, init)
        this.fallbacks.set(fallback, "timeout")
        return fallback
      }
      if (command !== "network_probe" && this.channel?.readyState === "open") {
        const path =
          this.route === "unknown" ? "" : ` · ${this.route.toUpperCase()}`
        report(
          `HTTPS + P2P${path} · ${(data.size / 1024 / 1024).toFixed(2)} MiB`
        )
      }
      const response = new Response(data)
      this.delivered.add(response)
      return response
    } finally {
      init.signal.removeEventListener("abort", abort)
      finish()
    }
  }
}
