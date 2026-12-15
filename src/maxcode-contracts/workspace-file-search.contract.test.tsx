import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createRef } from "react"
import {
  RichComposer,
  type RichComposerHandle,
} from "@/components/chat/composer/rich-composer"
import { useFileTree } from "@/hooks/use-file-tree"
import { searchWorkspaceFiles } from "@/lib/api"
import type { WorkspaceFileEntry } from "@/lib/types"

const legacyList = vi.hoisted(() => vi.fn(async () => []))
vi.mock("@/lib/api", () => ({
  listWorkspaceFiles: legacyList,
  searchWorkspaceFiles: vi.fn(),
}))

const search = vi.mocked(searchWorkspaceFiles)
function file(name: string): WorkspaceFileEntry {
  return { name, path: "src/" + name, kind: "file" }
}
beforeEach(() => {
  search.mockReset().mockResolvedValue([file("App.ts")])
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  expect(legacyList).not.toHaveBeenCalled()
})

it("treats @ as text without installing a suggestion plugin or querying files", async () => {
  const ref = createRef<RichComposerHandle>()
  const view = render(<RichComposer ref={ref} />)
  await waitFor(() => expect(ref.current?.getEditor()).toBeTruthy())
  const editor = ref.current!.getEditor()!
  act(() => {
    editor.commands.insertContent("你好@app")
  })
  expect(editor.getText()).toBe("你好@app")
  expect(
    editor.extensionManager.extensions.some(
      (ext) => ext.name === "mentionSuggestion"
    )
  ).toBe(false)
  expect(view.queryByRole("listbox")).toBeNull()
  expect(search).not.toHaveBeenCalled()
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
