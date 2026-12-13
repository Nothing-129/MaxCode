export const MAXCODE_WS_PROTOCOL = "maxcode-events"
const MAXCODE_WS_TOKEN_PROTOCOL_PREFIX = "maxcode-token."

function base64UrlEncode(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ""
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "")
}

export function buildMaxCodeWebSocketProtocols(token: string): string[] {
  const trimmed = token.trim()
  if (!trimmed) return [MAXCODE_WS_PROTOCOL]
  return [
    MAXCODE_WS_PROTOCOL,
    `${MAXCODE_WS_TOKEN_PROTOCOL_PREFIX}${base64UrlEncode(trimmed)}`,
  ]
}
