import type { FeedbackSettings } from "@/lib/api"
import type { AgentType } from "@/lib/types"

/** Eligibility is not proof of a live channel. The backend verifies the
 * running adapter's handshake, version and delivery contract separately. */
export const STEERING_AGENTS = [
  { agent: "codex", name: "Codex", key: "codex_enabled", attachments: true },
  { agent: "pi", name: "Pi", key: "pi_enabled", attachments: true },
  {
    agent: "claude_code",
    name: "Claude Code",
    key: "claude_code_enabled",
    attachments: true,
  },
  {
    agent: "deepseek",
    name: "DeepSeek",
    key: "deepseek_enabled",
    attachments: true,
  },
  { agent: "zcode", name: "ZCode", key: "zcode_enabled", attachments: false },
] as const satisfies readonly {
  agent: AgentType
  name: string
  key: keyof FeedbackSettings
  attachments: boolean
}[]

export type SteeringKey = (typeof STEERING_AGENTS)[number]["key"]

export function steeringPolicy(agent?: AgentType | null) {
  return STEERING_AGENTS.find((entry) => entry.agent === agent)
}

export function canSteerNatively(
  agent: AgentType | null | undefined,
  channel: "native" | "pull" | undefined,
  hasAttachments = false
) {
  const policy = steeringPolicy(agent)
  return (
    channel === "native" && !!policy && (!hasAttachments || policy.attachments)
  )
}
