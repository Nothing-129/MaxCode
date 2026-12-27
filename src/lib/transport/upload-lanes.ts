import type { UploadTrace } from "./direct-reads"

// Stats cover a slightly wider interval than the server's receive counter.
// Compare the two raw totals, never report the difference as exact packet loss.
export async function sentPackets(pc?: RTCPeerConnection) {
  if (!pc) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const stats = await Promise.race([
      pc.getStats(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 100)
      }),
    ])
    let count: number | undefined
    stats?.forEach((s) => {
      if (s.type === "transport") count = (s as RTCTransportStats).packetsSent
    })
    return count
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

// One trial per file. Measure complete, acknowledged 1 MiB windows only.
// Negotiation never holds up the primary. The second peer can't initiate
// a file, and never changes the tab's read/reconnect state.
export class UploadLanes {
  private pc?: RTCPeerConnection
  private channel?: RTCDataChannel
  private readonly stop = new AbortController()
  private lastSolo = 0
  private baseline = 0
  private samples = 0
  private total = 0
  private initial?: number
  private retiredCount?: Promise<number | undefined>

  constructor(
    private readonly token: string,
    private readonly upload: { peer: string; id: string },
    private readonly trace?: UploadTrace
  ) {}

  private async open() {
    try {
      const pc = (this.pc = new RTCPeerConnection())
      const channel = pc.createDataChannel("maxcode-read-v1")
      channel.onopen = async () => {
        this.initial = await sentPackets(pc)
        if (!this.stop.signal.aborted) this.channel = channel
      }
      const offer = await pc.createOffer()
      const signal = AbortSignal.any([
        this.stop.signal,
        AbortSignal.timeout(6000),
      ])
      const response = await fetch("/api/p2p_offer", {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ sdp: offer.sdp, upload: this.upload }),
        signal,
      })
      if (!response.ok || response.status === 204) return this.close()
      const { sdp, parallel_upload } = await response.json()
      if (parallel_upload !== true) return this.close()
      await pc.setLocalDescription(offer)
      await pc.setRemoteDescription({ type: "answer", sdp })
    } catch {
      this.close()
    }
  }

  // Subtract local file work when deciding whether to try another connection.
  acknowledged(
    ms: number,
    prepareMs: number,
    remaining: number,
    split: boolean
  ) {
    if (this.stop.signal.aborted) return
    if (split) {
      this.total += ms
      if (++this.samples === 3) {
        // Stop if three pairs took less than 10% off the single-peer time.
        if (this.total >= this.samples * this.baseline * 0.9) this.retire()
        this.samples = this.total = 0
      }
      return
    }
    if (this.channel?.readyState === "closed") return this.retire()
    if (this.channel?.readyState !== "open") {
      if (ms - prepareMs < 550 || remaining < 4 * 1048576) {
        this.lastSolo = 0
        return
      }
      if (this.lastSolo && !this.pc) void this.open()
    }
    if (this.lastSolo) this.baseline = (this.lastSolo + ms) / 2
    this.lastSolo = ms
  }

  get ready() {
    return this.baseline && this.channel?.readyState === "open"
      ? this.channel
      : undefined
  }

  retire() {
    if (this.trace?.parallel === "used") this.trace.parallel = "retired"
    this.retiredCount = this.sent()
    this.stop.abort()
    this.channel = undefined
    void this.retiredCount.then(() => this.pc?.close())
  }

  async sent(): Promise<number | undefined> {
    if (this.retiredCount) return this.retiredCount
    if (!this.pc || !this.channel) return 0
    if (this.initial == null || this.stop.signal.aborted) return
    const end = await sentPackets(this.pc)
    if (end != null && end >= this.initial) return end - this.initial
  }

  close() {
    this.stop.abort()
    this.channel = undefined
    this.pc?.close()
  }
}
