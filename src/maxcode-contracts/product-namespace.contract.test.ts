// @vitest-environment node
import { createRequire } from "node:module"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { EventEmitter } from "node:events"
import { runInNewContext } from "node:vm"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { source } from "./contract-source"

const require = createRequire(import.meta.url)
const runtime = require("../../electron/runtime.cjs")
const directories: string[] = []
afterEach(() =>
  directories
    .splice(0)
    .forEach((dir) => rmSync(dir, { recursive: true, force: true }))
)

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "maxcode-namespace-"))
  directories.push(root)
  const app = {
    getPath: (name: string) => (name === "home" ? join(root, "home") : root),
  }
  return {
    root,
    app,
    source: join(root, "app.codeg"),
    target: join(root, "app.maxcode"),
  }
}

describe("MaxCode first-launch storage upgrade", () => {
  it("logs ordinary desktop startup in the profile without pre-creating the storage destination", () => {
    const { app, root, target } = fixture()
    const entry = join(process.cwd(), "electron/main.cjs")
    const entryRequire = createRequire(entry)
    let quit = false
    const desktopApp = Object.assign(new EventEmitter(), app, {
      setName() {},
      setAppUserModelId() {},
      enableSandbox() {},
      getVersion: () => "test",
      requestSingleInstanceLock: () => false,
      quit: () => {
        quit = true
      },
    })
    const desktopProcess = Object.assign(new EventEmitter(), {
      argv: ["maxcode"],
      env: {},
      platform: "darwin",
      pid: process.pid,
    })
    runInNewContext(readFileSync(entry, "utf8"), {
      require: (id: string) => {
        if (id === "electron") return { app: desktopApp, screen: {} }
        return entryRequire(id)
      },
      process: desktopProcess,
      AbortController,
    })
    expect(quit).toBe(true)
    expect(existsSync(target)).toBe(false)
    expect(
      JSON.parse(readFileSync(join(root, "logs/desktop.log"), "utf8"))
    ).toMatchObject({ event: "desktop-start", version: "test" })
  })

  it.each(["win32", "darwin"])(
    "selects the old sibling only for a default %s launch",
    (platform) => {
      const { app, root, target, source: legacy } = fixture()
      expect(runtime.desktopPaths(app, {}, platform)).toEqual({
        dataDir: target,
        legacyDataDir: legacy,
        maxcodeHome: undefined,
      })
      const data = join(root, "custom")
      const home = join(root, "settings")
      expect(
        runtime.desktopPaths(
          app,
          { CODEG_DATA_DIR: data, CODEG_HOME: home },
          platform
        )
      ).toEqual({
        dataDir: data,
        legacyDataDir: undefined,
        maxcodeHome: home,
      })
      expect(
        runtime.desktopPaths(
          app,
          {
            CODEG_DATA_DIR: legacy,
            CODEG_HOME: legacy,
            MAXCODE_DATA_DIR: data,
            MAXCODE_HOME: home,
          },
          platform
        )
      ).toEqual({
        dataDir: data,
        legacyDataDir: undefined,
        maxcodeHome: home,
      })
    }
  )

  it("exercises ordinary migration before packaging releases are accepted", () => {
    for (const job of ["test", "release"]) {
      expect(source(`.github/workflows/${job}.yml`)).toContain(
        "pnpm desktop:upgrade-smoke"
      )
    }
    expect(source("src-tauri/src/db/mod.rs")).toContain('"maxcode.db"')
    expect(source("src-tauri/src/keyring_store.rs")).toContain(
      'SERVICE_NAME: &str = "maxcode"'
    )
    expect(source("src-tauri/src/commands/backup/manifest.rs")).toContain(
      '"db/maxcode.db"'
    )
    expect(source("src-tauri/src/paths.rs")).toContain(
      'HOME_DIR_NAME: &str = ".maxcode"'
    )
  })

  it("keeps the existing signed application identity distinct from upstream Codeg", () => {
    const packaging = require("../../electron/electron-builder.cjs")
    expect(packaging.appId).toBe("app.codeg.electron")
    expect(packaging.appId).not.toBe("app.codeg")
    expect(packaging.productName).toBe("MaxCode")
    expect(source("electron/update-config.cjs")).toContain("Nothing-129")
    expect(source("src-tauri/src/web/mod.rs")).toContain(
      "DEFAULT_WEB_SERVICE_PORT: u16 = 3080"
    )
  })
})

describe("desktop migration while the workspace is hidden", () => {
  const { startupWatch, upgradeNotice } = require("../../electron/startup.cjs")
  afterEach(() => vi.useRealTimers())

  it("survives split Windows pipe output and renews only on progress", () => {
    vi.useFakeTimers()
    const report = vi.fn()
    const watch = startupWatch(report)
    watch.feed("[maxcode-up")
    watch.feed("grade] begin SQLite snapshot\r\n")
    vi.advanceTimersByTime(29 * 60000)
    expect(watch.waiting()).toBe(true)
    watch.feed("[maxcode-upgrade] progress 100\r\n")
    vi.advanceTimersByTime(29 * 60000)
    expect(watch.waiting()).toBe(true)
    watch.feed("random log [maxcode-upgrade] progress 200\n")
    vi.advanceTimersByTime(60000)
    expect(watch.waiting()).toBe(false)
    expect(report.mock.calls).toEqual([
      ["database", 0],
      ["files", 100],
    ])
    const cache = startupWatch(report)
    cache.feed(
      "[maxcode-upgrade] begin agent cache\r\n[maxcode-upgrade] progress 24\n"
    )
    expect(report).toHaveBeenLastCalledWith("agents", 24)
    cache.feed("[maxcode-upgrade] begin file copy\n")
    expect(report).toHaveBeenLastCalledWith("files", 0)
    const fresh = startupWatch()
    fresh.feed("[maxcode-upgrade] begin file copy\n[maxcode-upgrade] ready\n")
    vi.advanceTimersByTime(45001)
    expect(fresh.waiting()).toBe(false)
  })

  it("shows one sandboxed progress window only during slow imports", async () => {
    vi.useFakeTimers()
    const shown = vi.fn()
    const destroyed = vi.fn()
    const title = vi.fn()
    const options = vi.fn()
    class Notice {
      constructor(opts: unknown) {
        options(opts)
      }
      on = vi.fn()
      setMenu = vi.fn()
      setProgressBar = vi.fn()
      setTitle = title
      loadURL = vi.fn().mockResolvedValue(undefined)
      isMinimized = () => false
      isDestroyed = () => false
      show = shown
      focus = vi.fn()
      destroy = destroyed
    }
    const quick = upgradeNotice(Notice, true, vi.fn())
    quick.progress("database", 0)
    quick.finish()
    await vi.advanceTimersByTimeAsync(1500)
    expect(options).not.toHaveBeenCalled()
    const slow = upgradeNotice(Notice, true, vi.fn())
    slow.progress("database", 0)
    await vi.advanceTimersByTimeAsync(1500)
    slow.progress("agents", 24)
    expect(title).toHaveBeenLastCalledWith(
      expect.stringContaining("正在迁移智能体程序")
    )
    slow.progress("files", 128)
    expect(title).toHaveBeenLastCalledWith(expect.stringContaining("128"))
    expect(options.mock.calls[0][0].webPreferences).toEqual({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    })
    expect(shown).toHaveBeenCalledTimes(1)
    slow.focus()
    expect(shown).toHaveBeenCalledTimes(2)
    slow.progress("ready", 0)
    slow.finish()
    expect(destroyed).toHaveBeenCalledTimes(1)
  })
})

it("waits out Windows sharing errors on ready.json before the authenticated health probe", async () => {
  const file = join(process.cwd(), "electron/runtime.cjs")
  const localRequire = createRequire(file)
  const ready = vi
    .fn()
    .mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }))
    .mockRejectedValueOnce(
      Object.assign(new Error("scanner"), { code: "EPERM" })
    )
    .mockResolvedValue(JSON.stringify({ port: 54321 }))
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    stdin: new EventEmitter(),
  })
  const onProgress = vi.fn()
  const health = vi.fn((_url, _options, callback) =>
    Object.assign(new EventEmitter(), {
      end: () => callback({ statusCode: 200, resume() {} }),
    })
  )
  const runtime = runInNewContext(
    readFileSync(file, "utf8") + "\nmodule.exports",
    {
      module: { exports: {} },
      setTimeout,
      AbortSignal,
      process: { platform: "win32", env: {}, stderr: { write() {} } },
      require: (id: string) => {
        if (id === "node:child_process") return { spawn: () => child }
        if (id === "node:http") return { request: health }
        if (id === "node:fs")
          return {
            constants: localRequire("node:fs").constants,
            promises: {
              access: async () => {},
              mkdtemp: async () => "temp",
              chmod: async () => {},
              readFile: ready,
              rm: async () => {},
            },
          }
        return localRequire(id)
      },
    }
  )
  const result = await runtime.startBackend({
    executable: "maxcode-server.exe",
    dataDir: "app.maxcode",
    staticDir: "web",
    onProgress,
    onSpawn() {
      child.stderr.emit("data", "[maxcode-up")
      child.stderr.emit("data", "grade] begin file copy\r\n")
    },
  })
  try {
    expect(ready).toHaveBeenCalledTimes(3)
    expect(onProgress).toHaveBeenCalledWith("files", 0)
    expect(health).toHaveBeenCalledTimes(1)
    expect(result.backendUrl).toBe("http://127.0.0.1:54321")
  } finally {
    await result.stop()
  }
})
