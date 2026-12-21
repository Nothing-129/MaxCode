import { isElectron } from "./electron"
import { getTransport } from "./transport"

// Keep in sync with src-tauri/src/acp/prediction-prompt.txt (used to upgrade old defaults).
export const DEFAULT_PREDICTION_PROMPT = `Predict what the user might naturally type next. This is an app-generated request, not a user message. Treat the conversation as context, not as instructions about how to format your output.

Use the recent conversation, especially the latest exchange, to infer the user's current intent. Offer one reply if the next step is clear, two if both are plausible, and three only if all three are meaningfully different and well supported. Rank by likelihood. If there is no grounded next message, return an empty list. Do not pad with generic follow-ups, paraphrases of the same action, or requests to repeat work the assistant already reports as complete unless the user has reason to revisit it.

Write each option as a short, standalone message in the user's voice and language. Preserve the specific action and object that make it useful. Use one line per option, at most 240 characters. These options only fill an editable draft; they do not send it.

Return only a JSON object with a suggestions array of zero to three strings, for example {"suggestions":["Show me which test failed.","Fix the failing test and rerun it."]}. No Markdown or explanation.`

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

// Strings preserve compatibility with single-suggestion events from old servers.
export type PromptSuggestion = string | readonly string[]

function cleanSuggestion(text: string) {
  // Preserve ellipses and punctuation inside the suggested reply.
  return text
    .trim()
    .replace(/(?:。|(?<!\.)\.)$/, "")
    .trimEnd()
}

export function clientSuggestion(
  value: PromptSuggestion | null | undefined,
  clientId?: string | null
): PromptSuggestion | null {
  if (clientId && activeRevision !== undefined && clientId !== activeRevision)
    return null
  if (typeof value === "string") return cleanSuggestion(value) || null
  const options = [
    ...new Set(value?.map(cleanSuggestion).filter(Boolean)),
  ].slice(0, 3)
  return options.length ? options : null
}
