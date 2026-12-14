import { describe, expect, it } from "vitest"
import { parsePermissionToolCall } from "@/lib/permission-request"
import { isSearchNoMatchResult } from "@/lib/search-no-match"
import { denormalizeSnapshot } from "@/lib/snapshot-denormalize"
import { inferLiveToolName } from "@/lib/tool-call-normalization"
import type { LiveSessionSnapshot } from "@/lib/types"
import { source } from "./contract-source"

const acp = (file: string) => source("src-tauri/src/acp/" + file)
const driver = (file: string) => acp("connection/codex/" + file + ".rs")

describe("Codex App Server", () => {
  it("shows the proposed file and reason before an edit is approved", () => {
    const diff = "--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1,1 @@\n+ok"
    const approval = parsePermissionToolCall({
      kind: "edit",
      status: "pending",
      rawInput: { changes: { "a.txt": { diff } } },
      _meta: {
        permission: {
          version: 1,
          title: "Make edits?",
          description: "write file",
        },
      },
    })
    expect(approval.fileChanges).toMatchObject([
      { path: "a.txt", unifiedDiff: diff },
    ])
    expect(approval.reason).toBe("write file")
  })

  it("renders companion calls and empty search results with their existing tool cards", () => {
    expect(
      inferLiveToolName({
        title: "maxcode-mcp: get_delegation_status",
        kind: "other",
        rawInput: JSON.stringify({
          server: "maxcode-mcp",
          tool: "get_delegation_status",
          arguments: { task_id: "example" },
        }),
      })
    ).toBe("get_delegation_status")
    const input = JSON.stringify({ pattern: "missing", path: "." })
    const toolName = inferLiveToolName({
      title: "Search for 'missing' in .",
      kind: "search",
      rawInput: input,
      meta: { "maxcode.codexSearchAction": true },
    })
    expect(
      isSearchNoMatchResult({
        toolName,
        input,
        isError: true,
        output: JSON.stringify({ exit_code: 1, formatted_output: "" }),
      })
    ).toBe(true)
  })

  it("routes only Codex to the official CLI and uses its stdio handshake", () => {
    const registry = acp("registry.rs")
    const start = registry.indexOf("AgentType::Codex => AcpAgentMeta")
    const entry = registry.slice(
      start,
      registry.indexOf("AgentType::Gemini =>", start)
    )
    expect(entry).toContain('package: "@openai/codex@')
    expect(entry).toContain('cmd: "codex"')
    expect(entry).toContain('["app-server", "--listen", "stdio://"]')
    expect(entry).not.toContain("codex-acp")
    expect(acp("connection.rs")).toMatch(
      /if agent_type == AgentType::Codex\s*\{\s*codex::run\([\s\S]*?\} else \{\s*run_connection\(/
    )
    expect(driver("mod")).toContain('call("initialize", initialize_params())')
    expect(driver("mod")).toContain('"initialized"')
    expect(driver("mod")).toContain("codex-app-server.contract.rs")
    expect(driver("mod")).not.toContain('"session/new"')
    expect(
      source("src/maxcode-contracts/codex-app-server-web.contract.rs")
    ).toContain("native_codex_serves_the_existing_http_and_websocket_clients")
    expect(source("src-tauri/src/commands/agent_auto_updates.rs")).toContain(
      "legacy_codex_marker_selects_only_its_verified_official_cli"
    )
  })

  it("restores a Codex suggestion as a draft hint and clears it on the next turn", () => {
    expect(
      source("src/maxcode-contracts/codex-app-server.contract.rs")
    ).toContain("codex-suggestions.contract.rs")
    const snapshot: LiveSessionSnapshot = {
      connection_id: "codex",
      conversation_id: null,
      folder_id: null,
      status: "connected",
      external_id: "old-thread",
      live_message: null,
      active_tool_calls: [],
      pending_permission: null,
      modes: null,
      current_mode: null,
      config_options: null,
      prompt_capabilities: null,
      usage: null,
      fork_supported: true,
      available_commands: [],
      selectors_ready: true,
      event_seq: 17,
    }
    const offered = denormalizeSnapshot({
      ...snapshot,
      prompt_suggestion: "再跑一次测试",
    })
    expect(offered.promptSuggestion).toBe("再跑一次测试")
    expect(offered.liveMessage).toBeNull()
    const next = denormalizeSnapshot({
      ...snapshot,
      event_seq: 18,
      status: "prompting",
    })
    expect(next.promptSuggestion).toBeNull()
  })

  it("keeps saved thread identity and treats the native sandbox as authoritative", () => {
    const rust = source("src/maxcode-contracts/codex-app-server.contract.rs")
    for (const scenario of [
      "failed_resume_never_substitutes_a_new_thread",
      "resumed_thread_can_send_before_optional_metadata_arrives",
      "codex_reuses_complete_catalog_across_threads_without_sharing_selections",
      "codex_retries_incomplete_pages_and_shares_concurrent_catalog_reads",
      "catalog_refresh_keeps_last_good_result_until_expiry",
      "real_codex_roundtrip_and_provider_change",
      "approvals_are_serialized_and_withdrawn_requests_stay_closed",
      "turn_steering_is_scoped_and_interrupt_releases_the_gate",
      "resume_and_fork_keep_saved_identity_and_provider",
      "direct_stdio_selectors_content_tools_and_usage",
      "native_commands_use_their_own_methods",
      "background_terminals_are_stopped_by_native_process_id",
      "interactive_questions_and_plan_reviews_use_the_existing_cards",
      "uncertain_delivery_and_process_exit_do_not_replay",
      "preflight_checks_the_selected_cli_and_never_falls_back_on_a_bad_override",
      "custom_permission_profiles_are_never_rounded_to_broader_presets",
    ])
      expect(rust).toContain("fn " + scenario)
    expect(driver("mod")).toContain('config.remove("model_provider")')
    expect(driver("mod")).toContain("provider_id(&response) != Some(provider)")
    expect(driver("turns")).toContain('"thread/fork"')
    expect(
      source("src/components/settings/acp-agent-settings.tsx")
    ).not.toContain("sandboxModeReadOnlyAcpWarning")
  })
})
