import { describe, expect, it } from "vitest"
import { source } from "./contract-source"

const endpoint = source("src-tauri/src/web/external_mcp.rs")

describe("External MaxCode MCP", () => {
  it("shares the Web service port without mounting on private Electron transport", () => {
    const router = source("src-tauri/src/web/router.rs")
    expect(router).toContain(".merge(if direct {")
    expect(router).toContain("super::external_mcp::router()")
    expect(endpoint).toContain('.route("/mcp", post(rpc))')
    expect(endpoint).toContain("middleware::from_fn(authorize)")
    expect(endpoint).not.toContain("TcpListener::bind")
  })

  it("keeps direct permission approval and arbitrary paths out of the tool catalog", () => {
    const catalog = endpoint.slice(
      endpoint.indexOf("fn tools()"),
      endpoint.indexOf("fn error(")
    )
    expect(
      [...catalog.matchAll(/tool\(\s*"([^"]+)"/g)].map((m) => m[1])
    ).toEqual([
      "list_projects",
      "list_agents",
      "list_chats",
      "start_chat",
      "send_message",
      "get_status",
      "get_result",
      "stop_chat",
    ])
    expect(catalog).not.toMatch(/"(path|working_dir|mode|approval)"/)
    expect(endpoint).toContain("send_prompt_linked(")
    expect(endpoint).not.toContain("respond_permission(")
  })
})
