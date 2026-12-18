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

export class DirectReads {
  private pc?: RTCPeerConnection
  private channel?: RTCDataChannel
  private peer?: string
  private retry?: number
  private handshake?: number
  private pending?: {
    id: string
    receive: (part: Uint8Array) => void
    finish: (body?: Blob) => void
  }

  close() {
    window.clearTimeout(this.retry)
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
        report("HTTPS + P2P")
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
      const { sdp, peer } = await res.json()
      if (this.pc !== pc) return
      this.peer = peer
      await pc.setLocalDescription(offer)
      await pc.setRemoteDescription({ type: "answer", sdp })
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
      !readable.has(command) ||
      !this.peer ||
      this.channel?.readyState !== "open" ||
      this.pending
    )
      return fetch(url, init)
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
      if (this.pending?.finish === finish) this.pending = undefined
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
      if (res.status !== 204) return res
      if (this.pending?.finish === finish) arm()
      const data = await body
      init.signal.throwIfAborted()
      // Only retry a diverted read; never retry an HTTP error or a mutation.
      if (!data) return fetch(url, init)
      if (this.channel?.readyState === "open") {
        report(`HTTPS + P2P · ${(data.size / 1024 / 1024).toFixed(2)} MiB`)
      }
      return new Response(data)
    } finally {
      init.signal.removeEventListener("abort", abort)
      finish()
    }
  }
}
