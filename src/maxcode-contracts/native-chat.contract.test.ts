import { readFileSync } from "node:fs"
import { expect, it } from "vitest"

const rust = (path: string) => readFileSync(`src-tauri/src/${path}.rs`, "utf8")

it("keeps direct chat operator opt-in and preserves the ACP and Codex routes", () => {
  const native = rust("acp/connection/native_chat")
  const connection = rust("acp/connection")
  expect(native).toContain('AgentType::Pi => "MAXCODE_NATIVE_PI_CHAT"')
  expect(native).toContain(
    'AgentType::ClaudeCode => "MAXCODE_NATIVE_CLAUDE_CHAT"'
  )
  expect(native).toContain("pi_project_trust_launch_block")
  expect(native).toContain("native_session_file")
  expect(native).not.toContain("--dangerously-skip-permissions")
  expect(connection).toMatch(/Ok\(None\) => \{\s*build_agent\(/)
  expect(connection).toContain("codex::run(")
  expect(connection).toContain("native_chat::run(")
})
