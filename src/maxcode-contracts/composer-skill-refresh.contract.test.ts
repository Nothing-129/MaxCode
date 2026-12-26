import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

import {
  useAgentSkills,
  invalidateAgentSkillsCache,
} from "@/hooks/use-agent-skills"
import { acpListAgentSkills } from "@/lib/api"
import type { AgentSkillsListResult } from "@/lib/types"

vi.mock("@/lib/api", () => ({ acpListAgentSkills: vi.fn() }))
const scan = vi.mocked(acpListAgentSkills)

afterEach(() => {
  cleanup()
  invalidateAgentSkillsCache()
  scan.mockReset()
  vi.restoreAllMocks()
})

function result(id: string): AgentSkillsListResult {
  return {
    supported: true,
    locations: [],
    message: null,
    skills: [
      {
        id,
        name: id,
        path: "/skills/" + id,
        description: null,
        layout: "skill_directory",
        scope: "project",
        read_only: false,
      },
    ],
  }
}

async function focus() {
  await act(async () => {
    window.dispatchEvent(new Event("focus"))
  })
}

it("scans once per workspace on focus and updates every composer, including warm mounts", async () => {
  scan.mockImplementation(async ({ workspacePath }) => result(workspacePath!))
  const first = renderHook(() => useAgentSkills("codex", "/a"))
  const other = renderHook(() => useAgentSkills("codex", "/b"))
  await act(async () => {})
  const more = Array.from({ length: 10 }, () =>
    renderHook(() => useAgentSkills("codex", "/a"))
  )
  expect(scan).toHaveBeenCalledTimes(2)
  const unchanged = other.result.current
  scan.mockImplementation(async ({ workspacePath }) =>
    result(workspacePath === "/a" ? "updated" : "/b")
  )
  await focus()
  expect(scan).toHaveBeenCalledTimes(4)
  expect(first.result.current[0].id).toBe("updated")
  for (const pane of more) {
    expect(pane.result.current).toBe(first.result.current)
    pane.unmount()
  }
  expect(other.result.current).toBe(unchanged)
  first.unmount()
  scan.mockClear()
  await focus()
  expect(scan).toHaveBeenCalledTimes(1)
  expect(scan).toHaveBeenCalledWith({ agentType: "codex", workspacePath: "/b" })
})

it("ignores an older scan after focus and keeps the last good list on a transient failure", async () => {
  let finish!: (v: AgentSkillsListResult) => void
  scan.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  scan.mockResolvedValueOnce(result("new"))
  const current = renderHook(() => useAgentSkills("codex", "/a"))
  await focus()
  await act(async () => finish(result("obsolete")))
  expect(current.result.current[0].id).toBe("new")
  vi.spyOn(console, "warn").mockImplementation(() => {})
  scan.mockRejectedValueOnce(new Error("offline"))
  await focus()
  expect(current.result.current[0].id).toBe("new")
  scan.mockResolvedValueOnce(result("back"))
  await focus()
  expect(current.result.current[0].id).toBe("back")
})

it("separates agents and paths, skips disabled lookups and respects invalidation", async () => {
  scan.mockImplementation(async ({ agentType, workspacePath }) =>
    result(agentType + workspacePath)
  )
  const { result: current, rerender } = renderHook(
    (path: string | null) => useAgentSkills(path ? "codex" : null, path),
    { initialProps: null as string | null }
  )
  await focus()
  expect(scan).not.toHaveBeenCalled()
  rerender("/a")
  await act(async () => {})
  expect(current.current[0].id).toBe("codex/a")
  const other = renderHook(() => useAgentSkills("pi", "/a"))
  await act(async () => {})
  expect(other.result.current[0].id).toBe("pi/a")
  other.unmount()
  rerender(null)
  expect(current.current).toEqual([])
  invalidateAgentSkillsCache("codex")
  rerender("/a")
  expect(current.current).toEqual([])
  renderHook(() => useAgentSkills("pi", "/a"))
  await act(async () => {})
  expect(scan).toHaveBeenCalledTimes(3)
})

it("does not resurrect an in-flight scan after settings invalidate an active project", async () => {
  let finish!: (v: AgentSkillsListResult) => void
  scan.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  const prior = renderHook(() => useAgentSkills("codex", "/a"))
  invalidateAgentSkillsCache("codex")
  scan.mockResolvedValueOnce(result("current"))
  const next = renderHook(() => useAgentSkills("codex", "/a"))
  await act(async () => finish(result("removed")))
  expect(next.result.current[0].id).toBe("current")
  expect(prior.result.current).toBe(next.result.current)
  expect(scan).toHaveBeenCalledTimes(2)
})

it("bounds unused project lists without evicting a mounted composer", async () => {
  scan.mockImplementation(async ({ workspacePath }) => result(workspacePath!))
  const pinned = renderHook(() => useAgentSkills("codex", "/pinned"))
  for (let i = 0; i < 40; i++) {
    const hook = renderHook(() => useAgentSkills("codex", "/" + i))
    await act(async () => {})
    hook.unmount()
  }
  scan.mockClear()
  const warm = renderHook(() => useAgentSkills("codex", "/pinned"))
  expect(warm.result.current).toBe(pinned.result.current)
  renderHook(() => useAgentSkills("codex", "/39"))
  expect(scan).not.toHaveBeenCalled()
  renderHook(() => useAgentSkills("codex", "/0"))
  await act(async () => {})
  expect(scan).toHaveBeenCalledTimes(1)
})
