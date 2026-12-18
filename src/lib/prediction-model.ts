import { isElectron } from "./electron"
import { getTransport } from "./transport"

// Original codex-acp 2.13.1-preview.13 prompt. See suggestion-prompt.txt
// for provenance. The contract checks that the two stay byte-identical.
export const DEFAULT_PREDICTION_PROMPT = `This is an app-generated request for a suggested next user message. The user did not write this message.

Your suggestion will appear in the user's empty message composer. They can accept it, edit it, or ignore it; it will not be sent automatically.

Predict the single message this user is most likely to type next from the visible conversation. Use the whole conversation to understand their current intent and the latest exchange. Choose the action and specific object that best continue that intent, rather than a generally useful follow-up. Express its core naturally in the user's voice, keeping the requirements needed to retain its meaning. Choose the strongest grounded move even if several continuations are possible; uncertainty about exact wording or incidental details is not a reason to return null. Use null only when the conversation offers no grounded next move at all.

Set suggestion to exactly one natural user message, one line, at most 240 characters, or null. No alternatives or explanation.

Return only JSON matching this schema: {"type":"object","properties":{"suggestion":{"type":["string","null"]}},"required":["suggestion"],"additionalProperties":false}`

const storageKey = "maxcode.prediction-model.v1"
export type PredictionModel = {
  baseUrl: string
  model: string
  apiKey: string
  prompt: string
  headers: Record<string, string>
  params: Record<string, unknown>
}
export type PredictionSettings = Omit<PredictionModel, "apiKey"> & {
  enabled: boolean
  revision: string
  apiKeyConfigured: boolean
}

// Read only. Never rewrite or delete an existing desktop/browser profile.
export function legacyPredictionSettings():
  | (PredictionModel & { enabled: boolean })
  | null {
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return null
    const value = JSON.parse(raw)
    if (
      typeof value?.clientId !== "string" ||
      !value.clientId ||
      typeof value.enabled !== "boolean" ||
      !["baseUrl", "model", "apiKey", "prompt"].every(
        (key) => typeof value[key] === "string"
      ) ||
      ![value.params, value.headers].every(
        (item) => item && typeof item === "object" && !Array.isArray(item)
      ) ||
      !Object.values(value.headers).every((v) => typeof v === "string")
    )
      return null
    const { baseUrl, model, apiKey, prompt, headers, params } = value
    return {
      baseUrl,
      model,
      apiKey,
      prompt,
      headers,
      params,
      enabled: value.enabled,
    }
  } catch {
    return null
  }
}

type Listener = (settings: PredictionSettings | null) => void
const listeners = new Set<Listener>()
let generation = 0
let activeRevision: string | null | undefined
let stop: (() => void) | undefined

function publish(settings: PredictionSettings | null) {
  activeRevision = settings?.enabled ? settings.revision : null
  for (const listener of listeners) listener(settings)
}

export async function savePredictionSettings(update: {
  revision: string | null
  enabled?: boolean
  config?: PredictionModel
  clearApiKey?: boolean
}) {
  const view = await getTransport().call<PredictionSettings>(
    "update_prediction_model",
    update
  )
  generation++
  publish(view)
  return view
}

// The desktop bridge is injected only into the bundled local workspace.
// Ordinary web clients must never seed a remote server with local secrets.
let desktopImport: Promise<PredictionSettings | null> | undefined
async function loadProfile() {
  const transport = getTransport()
  const read = () =>
    transport.call<PredictionSettings | null>("get_prediction_model", {})
  const current = await read()
  if (current !== null || !isElectron()) return current
  const local = legacyPredictionSettings()
  if (!local?.baseUrl.trim() || !local.model.trim() || !local.prompt.trim())
    return null
  const { enabled, ...config } = local
  // A null revision makes this create-only. If another window won the race,
  // take the winning profile instead of ever replacing it with this copy.
  desktopImport ??= transport
    .call<PredictionSettings>("update_prediction_model", {
      revision: null,
      enabled,
      config,
    })
    .catch(read)
    .finally(() => {
      desktopImport = undefined
    })
  return desktopImport
}

export function subscribePredictionSettings(
  onChange: Listener,
  onError?: () => void
) {
  listeners.add(onChange)
  async function refresh() {
    const request = ++generation
    try {
      const view = await loadProfile()
      if (request === generation) publish(view)
    } catch {
      if (request === generation) onError?.()
    }
  }
  if (listeners.size === 1) {
    let closed = false
    let unsubscribe: (() => void) | undefined
    let reconnect: (() => void) | undefined
    const listen = async () => {
      const transport = getTransport()
      reconnect = transport.onReconnect?.(refresh)
      const off = await transport.subscribe(
        "prediction-model://changed",
        refresh
      )
      if (closed) off()
      else unsubscribe = off
    }
    void listen().catch(() => {})
    stop = () => {
      closed = true
      reconnect?.()
      unsubscribe?.()
      activeRevision = undefined
      generation++
    }
  }
  void refresh()
  return () => {
    listeners.delete(onChange)
    if (listeners.size === 0) stop?.()
  }
}

export function clientSuggestion(
  text: string | null | undefined,
  clientId?: string | null
) {
  if (clientId && activeRevision !== undefined && clientId !== activeRevision)
    return null
  return text?.trim() || null
}
