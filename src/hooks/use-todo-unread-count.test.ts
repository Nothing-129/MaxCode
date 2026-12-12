import { act, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { todoUnreadCount } from "@/lib/todos"
import { useTodoUnreadCount } from "./use-todo-unread-count"

vi.mock("@/lib/todos", () => ({ todoUnreadCount: vi.fn() }))

function pendingCount() {
  let resolve!: (value: number) => void
  const promise = new Promise<number>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

it("skips an overlapping poll but preserves explicit changes during a slow request", async () => {
  const teams = [{ id: "remote", name: "Team", url: null, is_local: false }]
  const pending = pendingCount()
  vi.mocked(todoUnreadCount).mockImplementation(async (id) =>
    id === "remote" ? pending.promise : 0
  )
  const { result } = renderHook(() => useTodoUnreadCount(teams))
  await act(async () => {
    result.current.poll("remote")
    pending.resolve(3)
  })
  expect(result.current.count).toBe(3)
  expect(todoUnreadCount).toHaveBeenCalledTimes(2)
  const next = pendingCount()
  vi.mocked(todoUnreadCount)
    .mockReturnValueOnce(next.promise)
    .mockResolvedValueOnce(7)
  await act(async () => {
    result.current.poll("remote")
    result.current.refresh("remote")
    next.resolve(4)
  })
  expect(result.current.count).toBe(7)
  expect(todoUnreadCount).toHaveBeenCalledTimes(4)
})
