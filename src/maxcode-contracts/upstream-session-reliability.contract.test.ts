import { expect, it } from "vitest"
import { source } from "./contract-source"

it("routes startup refusal, Antigravity compaction and Windows cleanup through active paths", () => {
  const connection = source("src-tauri/src/acp/connection.rs")
  expect(connection).toContain("if claude_refused_to_start(&e)")
  expect(connection).toMatch(
    /if let Some\(card\) = antigravity_turn_compaction/
  )
  expect(source("src-tauri/src/acp/agent_process.rs")).toContain(
    "crate::process_tree::blocking::kill_tree(pid)"
  )
  expect(source("src-tauri/src/acp/manager.rs")).toContain(
    "crate::process_tree::blocking::kill_tree_with_config(pid, &config)"
  )
  expect(source("src-tauri/src/process.rs")).toMatch(
    /pub fn tokio_command[\s\S]*?command\.stdin\(std::process::Stdio::null\(\)\)/
  )
})
