// Original codex-acp 2.13.1-preview.13 prompt. See suggestion-prompt.txt
// for provenance. The contract checks that the two stay byte-identical.
export const DEFAULT_PREDICTION_PROMPT = `This is an app-generated request for a suggested next user message. The user did not write this message.

Your suggestion will appear in the user's empty message composer. They can accept it, edit it, or ignore it; it will not be sent automatically.

Predict the single message this user is most likely to type next from the visible conversation. Use the whole conversation to understand their current intent and the latest exchange. Choose the action and specific object that best continue that intent, rather than a generally useful follow-up. Express its core naturally in the user's voice, keeping the requirements needed to retain its meaning. Choose the strongest grounded move even if several continuations are possible; uncertainty about exact wording or incidental details is not a reason to return null. Use null only when the conversation offers no grounded next move at all.

Set suggestion to exactly one natural user message, one line, at most 240 characters, or null. No alternatives or explanation.

Return only JSON matching this schema: {"type":"object","properties":{"suggestion":{"type":["string","null"]}},"required":["suggestion"],"additionalProperties":false}`

const storageKey = "maxcode.prediction-model.v1"
export type PredictionModel = {
  clientId: string
  baseUrl: string
  model: string
  apiKey: string
  prompt: string
  headers: Record<string, string>
  params: Record<string, unknown>
}
export type PredictionSettings = PredictionModel & { enabled: boolean }

export function readPredictionSettings(): PredictionSettings | null {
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
    return value
  } catch {
    return null
  }
}

export function savePredictionSettings(settings: PredictionSettings) {
  localStorage.setItem(storageKey, JSON.stringify(settings))
}

export function activePredictionModel(): PredictionModel | undefined {
  const settings = readPredictionSettings()
  if (
    !settings?.enabled ||
    !settings.baseUrl ||
    !settings.model ||
    !settings.prompt.trim()
  )
    return
  const { clientId, baseUrl, model, apiKey, prompt, headers, params } = settings
  return { clientId, baseUrl, model, apiKey, prompt, headers, params }
}

export function clientSuggestion(
  text: string | null | undefined,
  clientId?: string | null
) {
  if (clientId && clientId !== activePredictionModel()?.clientId) return null
  return text?.trim() || null
}
