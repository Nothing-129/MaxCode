// Loaded explicitly by MaxCode for this Pi RPC process only.
import { readFileSync, writeFileSync } from "node:fs"

export default function register(pi) {
  const marker = process.env.MAXCODE_PI_FAST
  if (!marker) return
  const catalog = new Map(
    Object.entries(JSON.parse(readFileSync(marker + ".models", "utf8")))
  )
  pi.on("before_provider_request", ({ payload }, { model }) => {
    const tiers = catalog.get(model?.id)
    if (!tiers?.length) return
    let tier
    try {
      tier = readFileSync(marker, "utf8")
    } catch (error) {
      if (error.code === "ENOENT") return
      throw error
    }
    if (tiers.includes(tier)) return { ...payload, service_tier: tier }
  })
  writeFileSync(marker + ".ready", "")
}
