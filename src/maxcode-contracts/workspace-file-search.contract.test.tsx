import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { useReferenceSearch } from "@/components/chat/composer/use-reference-search"
import { useFileTree } from "@/hooks/use-file-tree"
import { searchWorkspaceFiles } from "@/lib/api"
import type { WorkspaceFileEntry } from "@/lib/types"

const legacyList = vi.hoisted(() => vi.fn(async () => []))
vi.mock("@/lib/api", () => ({
  listWorkspaceFiles: legacyList,
  searchWorkspaceFiles: vi.fn(),
  listAllConversations: async () => [],
  gitLog: async () => ({ entries: [] }),
}))
vi.mock("@/hooks/use-acp-agents", () => ({
  useAcpAgents: () => ({ agents: [] }),
}))

const search = vi.mocked(searchWorkspaceFiles)
function file(name: string): WorkspaceFileEntry {
  return { name, path: "src/" + name, kind: "file" }
}
function composer(path = "/repo") {
  return renderHook((props) => useReferenceSearch(props), {
    initialProps: { defaultPath: path, enabled: true },
  })
}

beforeEach(() => {
  search.mockReset().mockResolvedValue([file("App.ts")])
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  expect(legacyList).not.toHaveBeenCalled()
})

it("activating and switching composers never lists or searches a workspace", async () => {
  const view = composer()
  view.rerender({ defaultPath: "/other", enabled: true })
  view.rerender({ defaultPath: "/other", enabled: false })
  expect(await view.result.current("app")).toEqual([])
  expect(search).not.toHaveBeenCalled()
})

it("shares matching in-flight searches, without keeping results after a search", async () => {
  const one = composer()
  const two = composer()
  const first = one.result.current(" APP ")
  const second = two.result.current("app")
  expect(search).toHaveBeenCalledTimes(1)
  expect(search).toHaveBeenCalledWith(
    "/repo",
    "app",
    "mention",
    expect.any(AbortSignal)
  )
  one.unmount()
  expect(search.mock.calls[0][3].aborted).toBe(false)
  expect(await first).toEqual([])
  expect((await second)[0].items[0].reference.id).toBe("src/App.ts")
  await two.result.current("app")
  expect(search).toHaveBeenCalledTimes(2)
})

it("aborts the last consumer and never reuses a destroyed editor's search", async () => {
  const view = composer()
  const stale = view.result.current
  const pending = stale("app")
  view.unmount()
  expect(search.mock.calls[0][3].aborted).toBe(true)
  expect(await pending).toEqual([])
  expect(await stale("app")).toEqual([])
  expect(search).toHaveBeenCalledTimes(1)
})

it("cancels superseded requests and discards late results after switching back", async () => {
  const view = composer()
  const controller = new AbortController()
  const first = view.result.current("app", controller.signal)
  controller.abort()
  expect(search.mock.calls[0][3].aborted).toBe(true)
  const second = view.result.current("app")
  view.rerender({ defaultPath: "/other", enabled: true })
  view.rerender({ defaultPath: "/repo", enabled: true })
  expect(await first).toEqual([])
  expect(await second).toEqual([])
  expect(search.mock.calls[1][3].aborted).toBe(true)
  expect((await view.result.current("app"))[0].items).toHaveLength(1)
})

it("shows at most 50 mentions, marks overflow and retries failures", async () => {
  const view = composer()
  search.mockRejectedValueOnce(new Error("unavailable"))
  expect((await view.result.current(""))[0].items).toEqual([])
  search.mockResolvedValueOnce(
    Array.from({ length: 51 }, (_, i) => file(String(i)))
  )
  const files = (await view.result.current(""))[0]
  expect(files.items).toHaveLength(50)
  expect(files.truncated).toBe(true)
})

it("only the open file dialog issues a debounced ranked search and hides stale rows", async () => {
  vi.useFakeTimers()
  const opts = { enabled: false, folderPath: "/repo", query: "" }
  const view = renderHook(useFileTree, { initialProps: opts })
  await act(() => vi.advanceTimersByTimeAsync(300))
  expect(search).not.toHaveBeenCalled()
  view.rerender({ ...opts, enabled: true, query: "a" })
  view.rerender({ ...opts, enabled: true, query: "app" })
  await act(() => vi.advanceTimersByTimeAsync(300))
  expect(search).toHaveBeenCalledTimes(1)
  expect(search).toHaveBeenCalledWith(
    "/repo",
    "app",
    "ranked",
    expect.any(AbortSignal)
  )
  expect(view.result.current.allFiles[0].relativePath).toBe("src/App.ts")
  view.rerender({ ...opts, enabled: true, query: "app", folderPath: "/other" })
  expect(view.result.current.allFiles).toEqual([])
  view.rerender(opts)
  await act(() => vi.advanceTimersByTimeAsync(300))
  expect(search).toHaveBeenCalledTimes(1)
})
