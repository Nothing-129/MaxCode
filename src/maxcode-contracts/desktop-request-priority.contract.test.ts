import { act, renderHook } from "@testing-library/react"
import { useEnabledSkillIds } from "@/hooks/use-enabled-skill-ids"
import { useAgentSkills } from "@/hooks/use-agent-skills"
import * as api from "@/lib/api"
import { afterEach, expect, it, vi } from "vitest"
import { WebTransport } from "@/lib/transport/web-transport"

vi.mock("@/hooks/use-acp-agents", () => ({
  useAcpAgents: () => ({ agents: [], fresh: true }),
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const scans = [
  "experts_list_all_install_statuses",
  "officecli_skill_list_all_install_statuses",
  "science_list_all_install_statuses",
  "acp_list_agent_skills",
  "get_git_head",
  "get_git_head",
]

it("lets desktop uploads and agent startup run before background scans finish", async () => {
  vi.stubGlobal("maxcodeElectron", { token: "test" })
  const transport = new WebTransport(location.origin)
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const started: string[] = []
  const fetchMock = vi.fn(async (url: string, options: RequestInit) => {
    const command = url.slice(url.lastIndexOf("/") + 1)
    started.push(command)
    if (scans.includes(command)) await pending
    else expect(options.priority).toBe("high")
    return Response.json(
      command === "upload_attachment" ? { path: "/image.png" } : "ok"
    )
  })
  vi.stubGlobal("fetch", fetchMock)
  const background = scans.map((command) => transport.call(command))
  try {
    await Promise.resolve()
    await Promise.all([
      transport.call("acp_get_agent_status"),
      transport.call("acp_connect"),
      api.uploadAttachment(
        new File(["png"], "image.png", { type: "image/png" })
      ),
    ])
    expect(started).toEqual([
      ...scans.slice(0, 3),
      "acp_get_agent_status",
      "acp_connect",
      "upload_attachment",
    ])
  } finally {
    finish()
    await Promise.all(background)
    transport.destroy()
  }
  expect(started.slice(-3)).toEqual(scans.slice(3))
})

it("drops expired desktop reads from the queue without issuing them later", async () => {
  vi.useFakeTimers()
  vi.stubGlobal("maxcodeElectron", { token: "test" })
  const transport = new WebTransport(location.origin)
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    text: async () => {
      await pending
      return "null"
    },
  }))
  vi.stubGlobal("fetch", fetchMock)
  const reads = scans.slice(0, 3).map((command) => transport.call(command))
  const expired = expect(
    transport.call("get_git_head", {}, { timeoutMs: 10 })
  ).rejects.toThrow("Request timed out")
  await vi.advanceTimersByTimeAsync(10)
  finish()
  await Promise.all([...reads, expired])
  expect(fetchMock).toHaveBeenCalledTimes(3)
  transport.destroy()
})

it("leaves browser requests unrestricted", async () => {
  const transport = new WebTransport(location.origin)
  const fetchMock = vi.fn(async () => Response.json(null))
  vi.stubGlobal("fetch", fetchMock)
  const reads = scans.map((command) => transport.call(command))
  expect(fetchMock).toHaveBeenCalledTimes(scans.length)
  await Promise.all(reads)
  transport.destroy()
})

it("coalesces focus scans after picker return and cancels them on unmount", async () => {
  vi.useFakeTimers()
  vi.stubGlobal("maxcodeElectron", { token: "test" })
  const reads = [
    vi.spyOn(api, "expertsListAllInstallStatuses"),
    vi.spyOn(api, "officecliSkillListAllInstallStatuses"),
    vi.spyOn(api, "scienceListAllInstallStatuses"),
  ]
  for (const read of reads) read.mockResolvedValue([])
  const skills = vi.spyOn(api, "acpListAgentSkills").mockResolvedValue({
    supported: true,
    skills: [],
    message: null,
    locations: [],
  })
  const hook = renderHook(() => {
    useEnabledSkillIds("codex")
    useAgentSkills("codex", "/project")
    useAgentSkills("codex", "/project")
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
    window.dispatchEvent(new Event("focus"))
    await vi.advanceTimersByTimeAsync(500)
    window.dispatchEvent(new Event("focus"))
    await vi.advanceTimersByTimeAsync(749)
  })
  for (const read of reads) expect(read).toHaveBeenCalledOnce()
  expect(skills).toHaveBeenCalledOnce()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
  for (const read of reads) expect(read).toHaveBeenCalledTimes(2)
  expect(skills).toHaveBeenCalledTimes(2)
  window.dispatchEvent(new Event("focus"))
  hook.unmount()
  await vi.advanceTimersByTimeAsync(750)
  for (const read of reads) expect(read).toHaveBeenCalledTimes(2)
  expect(skills).toHaveBeenCalledTimes(2)
})

it("cancels waiting reads when the desktop transport closes", async () => {
  vi.stubGlobal("maxcodeElectron", { token: "test" })
  const transport = new WebTransport(location.origin)
  const fetchMock = vi.fn(async () => Response.json(null))
  vi.stubGlobal("fetch", fetchMock)
  const reads = scans.map((command) => transport.call(command))
  transport.destroy()
  await Promise.all(reads.slice(0, 3))
  for (const read of reads.slice(3)) {
    await expect(read).rejects.toThrow("Transport destroyed")
  }
  expect(fetchMock).toHaveBeenCalledTimes(3)
})
