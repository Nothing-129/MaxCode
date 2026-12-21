export type DirectRoute = "lan" | "wan" | "unknown"

function routeOf(address?: string): DirectRoute {
  if (!address || !/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return "unknown"
  const [a, b] = address.split(".").map(Number)
  return a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
    ? "lan"
    : "wan"
}

// One bundled data m-line. Hold back public candidates briefly so a fast NAT
// hairpin cannot win nomination before the browser has checked private routes.
export function prioritizeLan(sdp: string) {
  const lines = sdp.split(/\r?\n/)
  const candidates = lines.filter((line) => line.startsWith("a=candidate:"))
  const local = candidates.filter(
    (line) => routeOf(line.split(/\s+/)[4]) === "lan"
  )
  const deferred = candidates.filter((line) => !local.includes(line))
  if (!local.length || !deferred.length) return { sdp, later: [] as string[] }
  return {
    sdp: lines
      .filter(
        (line) => !deferred.includes(line) && line !== "a=end-of-candidates"
      )
      .join("\r\n"),
    later: deferred.map((line) => line.slice(2)),
  }
}

// Never infer a successful path from the offer, origin or client's network.
export async function selectedRoute(
  pc: RTCPeerConnection
): Promise<DirectRoute> {
  try {
    const stats = await pc.getStats()
    const values: RTCStats[] = []
    stats.forEach((s) => values.push(s))
    const transport = values.find((s) => s.type === "transport") as
      | RTCTransportStats
      | undefined
    const pair = transport?.selectedCandidatePairId
      ? stats.get(transport.selectedCandidatePairId)
      : (values.find(
          (s) =>
            s.type === "candidate-pair" &&
            (s as RTCIceCandidatePairStats).nominated &&
            (s as RTCIceCandidatePairStats).state === "succeeded"
        ) as RTCIceCandidatePairStats | undefined)
    const remote = pair && stats.get(pair.remoteCandidateId)
    return routeOf(remote?.address ?? remote?.ip)
  } catch {
    return "unknown"
  }
}
