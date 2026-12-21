import type { DirectReads } from "./direct-reads"
import { getMaxCodeToken } from "./web-auth"

const SIZE = 1024 * 1024
const CHUNK = 16 * 1024
export type ProbeResult = { latency: number; down: number; up: number }

// The channel is ordered and reliable. An ACK for the last frame therefore
// confirms the entire upload. Never send a real attachment or a business RPC.
function sendProbe(
  channel: RTCDataChannel,
  ping: boolean,
  signal: AbortSignal
) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const frame = new Uint8Array(ping ? 16 : CHUNK)
    frame.set(new TextEncoder().encode("MCPROBE1"))
    const nonce = crypto.getRandomValues(new Uint8Array(8))
    frame.set(nonce, 8)
    let remaining = ping ? 1 : SIZE / CHUNK
    const threshold = channel.bufferedAmountLowThreshold
    const finish = (ok: boolean) => {
      signal.removeEventListener("abort", cancel)
      channel.removeEventListener("close", cancel)
      channel.removeEventListener("message", ack)
      channel.removeEventListener("bufferedamountlow", pump)
      channel.bufferedAmountLowThreshold = threshold
      if (ok) resolve()
      else reject(new Error("Probe interrupted"))
    }
    const cancel = () => finish(false)
    const ack = ({ data }: MessageEvent) => {
      if (
        remaining ||
        !(data instanceof ArrayBuffer) ||
        data.byteLength !== nonce.length
      )
        return
      const bytes = new Uint8Array(data)
      if (nonce.every((b, i) => bytes[i] === b)) finish(true)
    }
    const pump = () => {
      try {
        while (remaining && channel.bufferedAmount < 128 * 1024) {
          frame[15] = nonce[7] ^ (remaining - 1)
          channel.send(frame)
          remaining--
        }
      } catch {
        cancel()
      }
    }
    channel.bufferedAmountLowThreshold = 64 * 1024
    signal.addEventListener("abort", cancel, { once: true })
    channel.addEventListener("close", cancel, { once: true })
    channel.addEventListener("message", ack)
    channel.addEventListener("bufferedamountlow", pump)
    pump()
  })
}

// End-to-end application rates include the HTTP control request. Never label
// fallback traffic as P2P. One run transfers 1 MiB each way per available path.
export async function measurePath(
  direct: DirectReads | null,
  stop: AbortSignal
): Promise<ProbeResult> {
  const channel = direct?.activeChannel
  if (direct && !channel) throw Error("No direct connection")
  const url = `${window.location.origin}/api/network_probe`
  const init = {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    headers: { Authorization: `Bearer ${getMaxCodeToken()}` },
  } as const
  const deadline = () => AbortSignal.any([stop, AbortSignal.timeout(20000)])
  async function send(ping: boolean) {
    if (channel) return sendProbe(channel, ping, deadline())
    const res = await fetch(url, {
      ...init,
      signal: deadline(),
      body: new Uint8Array(ping ? 1 : SIZE),
    })
    if (!res.ok || (await res.text()) !== "ok")
      throw Error("Upload probe failed")
  }
  const start = performance.now()
  await send(true)
  const ping = performance.now()
  const request = { ...init, signal: deadline() }
  const response = direct
    ? await direct.fetch("network_probe", url, request)
    : await fetch(url, request)
  if (!response.ok || (await response.arrayBuffer()).byteLength !== SIZE)
    throw Error("Download probe failed")
  const downloaded = performance.now()
  await send(false)
  const mbps = (ms: number) => (SIZE * 8) / Math.max(1, ms) / 1000
  return {
    latency: Math.round(ping - start),
    down: mbps(downloaded - ping),
    up: mbps(performance.now() - downloaded),
  }
}
