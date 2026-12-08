import { afterEach, beforeEach, expect, it, vi } from "vitest"

beforeEach(() => {
  sessionStorage.clear()
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android")
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  history.replaceState(null, "", "/")
})

async function loadDocument(type: string, path = "/workspace") {
  vi.resetModules()
  history.replaceState(null, "", path)
  vi.stubGlobal("performance", { getEntriesByType: () => [{ type }] })
  return (await import("@/lib/mobile-workspace-entry"))
    .isFreshMobileWorkspaceEntry
}

it("selects a draft once per mobile session, including after closing and restarting", async () => {
  const entry = await loadDocument(
    "navigate",
    "/workspace?_frontend_reload=launch-uuid"
  )
  expect(entry()).toBe(true)
  window.dispatchEvent(new Event("focus"))
  expect((await loadDocument("reload"))()).toBe(false)
  expect(
    (await loadDocument("navigate", "/workspace?_frontend_reload=123"))()
  ).toBe(false)
  sessionStorage.clear()
  expect((await loadDocument("navigate"))()).toBe(true)
})

it.each([
  ["reload", "/workspace"],
  ["back_forward", "/workspace"],
  ["navigate", "/workspace?folderId=1&conversationId=42&agent=codex"],
  ["navigate", "/workspace?_frontend_reload=123"],
])("preserves the destination for %s %s", async (type, path) => {
  expect((await loadDocument(type, path))()).toBe(false)
})

it("restores the desktop workspace even in a narrow browser window", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Desktop")
  expect((await loadDocument("navigate"))()).toBe(false)
})
