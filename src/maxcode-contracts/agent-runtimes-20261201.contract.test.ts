import { describe, expect, it } from "vitest"

import { source } from "./contract-source"

describe("MaxCode contract: the reviewed December agent runtimes", () => {
  it("keeps Codex history on its saved provider and recognizes spend limits", () => {
    const connection = source("src-tauri/src/acp/connection.rs")
    expect(connection).toContain("session_provider_missing")
    expect(connection).toContain(
      "parse_session_failure_record_files_codex_spend_limits_as_limits"
    )
    expect(source("src-tauri/src/acp/registry.rs")).toContain(
      "codex-acp@2.13.1-preview.13"
    )
  })

  it("shows Claude's automatic Remote Control without pinning idle sessions", () => {
    const connection = source("src-tauri/src/acp/connection.rs")
    expect(connection).toContain(
      "claude_startup_remote_control_preserves_an_explicit_handoff"
    )
    expect(source("src/lib/connection-teardown.ts")).toContain(
      "!conn.remoteControl.at_startup"
    )
    expect(source("src-tauri/src/acp/manager.rs")).toContain("!info.at_startup")
  })

  it("reads both Antigravity histories and only copies a legacy session when opened", () => {
    const parser = source("src-tauri/src/parsers/antigravity.rs")
    expect(parser).toContain(
      "migrate_legacy_session_includes_uncheckpointed_wal_data"
    )
    expect(parser).toContain(
      "migrate_legacy_session_copies_db_and_brain_and_stays_idempotent"
    )
    expect(source("src-tauri/src/parsers/mod.rs")).toContain(
      'agent: "antigravity-acp"'
    )
    expect(source("src-tauri/src/acp/connection.rs")).toContain(
      "antigravity_native_auth_respects_the_configured_method"
    )
  })
})
