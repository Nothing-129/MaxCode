import { describe, expect, it } from "vitest"
import { source } from "./contract-source"

describe("manual title regeneration", () => {
  it("places a separate action directly below Rename", () => {
    const menu = source(
      "src/components/conversations/conversation-actions-menu.tsx"
    )
    expect(menu).toMatch(
      /item\(t\("rename"\), <Pencil \/>, rename\)\}\s*\{item\(\s*refreshTitleLabel,/
    )
    expect(menu).toContain(
      "conversationId != null && !refreshing ? refreshTitle : undefined"
    )
    expect(
      JSON.parse(source("src/i18n/messages/zh-CN.json")).Folder.conversationCard
        .refreshTitle
    ).toBe("重新生成标题")
  })

  it("keeps explicit regeneration separate from automatic first-turn naming", () => {
    expect(source("src/lib/api.ts")).toContain(
      'call("refresh_conversation_title"'
    )
    const backend = source("src-tauri/src/session_title.rs")
    expect(backend).toContain("let seed = recent_title_seed(turns)")
    expect(backend).toContain("let prompt = manual_title_prompt(&seed, locale)")
    expect(backend).toContain('title_prompt(seed, "", locale)')
    expect(backend).toContain("只为用户最近一个明确的任务起名，建议 6～12 字")
    expect(backend).toContain("request_title(&settings, prompt, 1)")
    expect(backend).toContain("if let Some(seed) = original_title_seed(turns)")
  })
})
