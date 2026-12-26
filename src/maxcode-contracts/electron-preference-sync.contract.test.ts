// @vitest-environment node
import { runInNewContext } from "node:vm"
import { expect, it, vi } from "vitest"
import { source } from "./contract-source"

function preload(storage: Record<string, string>, failRestore = false) {
  const events = new Map<string, () => void>()
  const values = new Map<string, string>()
  const key = vi.fn((index: number) => [...values.keys()][index])
  const send = vi.fn()
  const sendSync = vi.fn().mockReturnValueOnce({
    storage,
    token: "launch-token",
    restoreStorage: true,
  })
  const stringify = vi.fn(JSON.stringify)
  runInNewContext(source("electron/preload.cjs"), {
    require: () => ({
      contextBridge: { exposeInMainWorld: vi.fn() },
      ipcRenderer: { send, sendSync },
    }),
    window: {
      addEventListener: (event: string, fn: () => void) =>
        events.set(event, fn),
    },
    localStorage: {
      clear: () => values.clear(),
      removeItem: (k: string) => values.delete(k),
      setItem(k: string, value: string) {
        if (failRestore) throw new Error("quota")
        values.set(k, value)
      },
      getItem: (k: string) => values.get(k) ?? null,
      get length() {
        return values.size
      },
      key,
    },
    setInterval: (fn: () => void) => events.set("interval", fn),
    JSON: { stringify },
  })
  sendSync.mockClear()
  return {
    poll: events.get("interval")!,
    hide: events.get("pagehide")!,
    values,
    send,
    sendSync,
    key,
    stringify,
  }
}

it("skips repeated profile serialization but detects same-length writes, replacement keys and deletion", () => {
  const { poll, hide, values, send, sendSync, key, stringify } = preload({
    theme: "blue",
    draft: "x".repeat(100000),
  })
  poll()
  key.mockClear()
  poll()
  hide()
  expect(key).not.toHaveBeenCalled()
  expect(stringify).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(sendSync).not.toHaveBeenCalled()
  values.set("theme", "pink")
  poll()
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "maxcode:save-preferences",
    Object.fromEntries(values)
  )
  values.delete("draft")
  values.set("__proto__", "ordinary preference")
  poll()
  expect(send).toHaveBeenLastCalledWith(
    "maxcode:save-preferences",
    Object.fromEntries(values)
  )
  values.delete("theme")
  hide()
  expect(sendSync).toHaveBeenCalledExactlyOnceWith(
    "maxcode:save-preferences-sync",
    Object.fromEntries(values)
  )
  poll()
  expect(send).toHaveBeenCalledTimes(2)
})

it("excludes credentials and removes a previously safe value that now contains the token", () => {
  const { poll, hide, values, send, sendSync } = preload({
    theme: "dark",
    draft: "safe",
  })
  poll()
  values.set("codeg_token", "old")
  values.set("maxcode_token", "current")
  values.set("other", "nested launch-token")
  poll()
  expect(send).not.toHaveBeenCalled()
  values.set("draft", "nested launch-token")
  hide()
  expect(sendSync).toHaveBeenCalledExactlyOnceWith(
    "maxcode:save-preferences-sync",
    { theme: "dark" }
  )
  poll()
  expect(send).not.toHaveBeenCalled()
})

it("never overwrites the profile after a failed restore and retries a failed save on pagehide", () => {
  const failed = preload({ draft: "preserve" }, true)
  failed.poll()
  failed.hide()
  expect(failed.send).toHaveBeenCalledExactlyOnceWith(
    "maxcode:preference-restore-failed"
  )
  expect(failed.sendSync).not.toHaveBeenCalled()

  const { values, send, sendSync, poll, hide } = preload({})
  values.set("draft", "changed")
  send.mockImplementationOnce(() => {
    throw new Error("disconnected")
  })
  poll()
  hide()
  expect(sendSync).toHaveBeenCalledExactlyOnceWith(
    "maxcode:save-preferences-sync",
    { draft: "changed" }
  )
})
