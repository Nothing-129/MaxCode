import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const acp = (file: string) =>
  readFileSync(join(process.cwd(), "src-tauri/src/acp", file), "utf8")

describe("Codex draft process isolation", () => {
  it("only publishes the next interactive draft after a successful new session", () => {
    const manager = acp("manager.rs")
    expect(manager).toMatch(
      /fresh_codex\s*=\s*agent_type == AgentType::Codex && session_id\.is_none\(\) && owner_window_label == "web"/
    )
    expect(manager).toMatch(
      /session_started_rx\.await\.is_ok\(\)[\s\S]*?warm_tx\.send/
    )
  })

  it("overlaps startup with session creation but gates publication on both successes", () => {
    const connection = acp("connection.rs")
    expect(connection).toMatch(
      /kickoff\.send\(\(\)\)[\s\S]*?send_new_session_capturing_models\(/
    )
    const pool = acp("codex_standby.rs")
    expect(pool).toMatch(/ready\.await[\s\S]*?slot\.starting = Some/)
    expect(pool).toMatch(
      /try_join!\(admitted, initialize\)[\s\S]*?slot\.generation == generation[\s\S]*?slot\.idle = Some/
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
