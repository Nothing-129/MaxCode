import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const acp = (file: string) =>
  readFileSync(join(process.cwd(), "src-tauri/src/acp", file), "utf8")

describe("Codex draft process isolation", () => {
  it("only primes the next interactive draft after a successful new session", () => {
    const manager = acp("manager.rs")
    expect(manager).toMatch(
      /fresh_codex\s*=\s*agent_type == AgentType::Codex && session_id\.is_none\(\) && owner_window_label == "web"/
    )
    expect(manager).toMatch(
      /session_started_rx\.await\.is_ok\(\)[\s\S]*?warm_tx\.send/
    )
  })

  it("reserves raw process pipes before any ACP session is attached", () => {
    const pool = acp("codex_standby.rs")
    expect(pool).toContain("plan.prestart(scratch)")
    expect(pool).toContain("child.initialize(&request)")
    expect(pool).not.toMatch(
      /session\/new|session\/prompt|run_conversation_loop/
    )
    expect(acp("agent_process.rs")).toContain("self.pipes.take()")
  })
})
