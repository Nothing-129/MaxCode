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

  it("allows only adapter loading before the foreground handshake", () => {
    const pool = acp("codex_standby.rs")
    const gate = pool.indexOf("pending_handshake_after_head_start(handshake)")
    const load = pool.indexOf("plan.prestart(scratch)")
    const wait = pool.indexOf("if let Some(handshake) = pending")
    const check = pool.indexOf("handshake.await.map_err")
    const initialize = pool.indexOf("child.initialize(&request)")
    expect(gate).toBeGreaterThan(-1)
    expect(load).toBeGreaterThan(gate)
    expect(wait).toBeGreaterThan(load)
    expect(check).toBeGreaterThan(wait)
    expect(initialize).toBeGreaterThan(check)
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

  it("keeps a project spare across folderless drafts and uses the configured idle sweep", () => {
    const pool = acp("codex_standby.rs")
    const prepare = pool.slice(pool.indexOf("async fn prepare_next("))
    expect(prepare).toMatch(
      /var_os\("CODEG_DATA_DIR"\)[\s\S]*?is_chat_draft\(cwd,[\s\S]*?return None;[\s\S]*?let key = identity\(/
    )
    expect(acp("manager.rs")).toMatch(
      /pub async fn sweep_idle_with_db\([\s\S]*?self\.codex_standby\.sweep_idle\(idle_timeout\)\.await;/
    )
  })
})
