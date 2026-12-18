import { expect, it } from "vitest"
import { source } from "./contract-source"

it("resolves the saved chat directory before ACP reuse or launch", () => {
  const handler = source("src-tauri/src/web/handlers/acp.rs")
  const connect = handler.slice(handler.indexOf("pub async fn acp_connect("))
  expect(connect).toMatch(
    /let working_dir = connect_working_dir\([\s\S]*?\.spawn_agent\(\s*params\.agent_type,\s*working_dir,\s*params\.session_id,/
  )
  expect(source("src-tauri/src/acp/connection.rs")).toContain(
    '"/../src/maxcode-contracts/deepseek-chat-resume.contract.rs"'
  )
})
