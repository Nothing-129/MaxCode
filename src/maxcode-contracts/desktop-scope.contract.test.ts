import { describe, expect, it } from "vitest"
import { DEFAULT_SHORTCUTS } from "@/lib/keyboard-shortcuts"
import { source } from "./contract-source"

describe("Desktop workspace scope", () => {
  it("keeps agent commands separate from the retired terminal and assistant APIs", () => {
    expect(
      Object.keys(DEFAULT_SHORTCUTS).filter((key) => key.includes("terminal"))
    ).toEqual([])
    expect(source("src/app/workspace/layout.tsx")).not.toMatch(
      /TerminalPanel|TerminalProvider|AssistantNotifications/
    )
    expect(source("src/contexts/workbench-route-context.tsx")).not.toContain(
      "personalAssistants"
    )
    expect(source("src-tauri/src/web/router.rs")).not.toMatch(
      /handlers::terminal::|personal_assistant_|save_file_content|save_file_copy/
    )
    expect(source("src-tauri/src/bin/maxcode_server.rs")).not.toContain(
      "personal_assistant_schedule"
    )
    expect(source("src-tauri/src/acp/manager.rs")).not.toContain(
      "personal_assistant::prompt_context"
    )
    expect(source("src-tauri/src/acp/terminal_runtime.rs")).toContain(
      "classify_shell_family"
    )
  })
  it("keeps selection available without workspace edits or autosaves", () => {
    const panel = source("src/components/files/file-workspace-panel.tsx")
    expect(panel).toContain("readOnly: true")
    expect(panel).toContain("domReadOnly: true")
    expect(panel).toContain("activeSessionTabId")
    expect(panel).not.toMatch(
      /saveActiveFile|updateFileTabContent|handleEditorChange/
    )
  })
  it("keeps the Electron Web entry and omits Docker publishing", () => {
    expect(source("electron/main.cjs")).toContain(
      'loadURL(backend.backendUrl + "/workspace")'
    )
    expect(source(".github/workflows/release.yml")).not.toMatch(/docker/i)
  })
})
