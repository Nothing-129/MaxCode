// @vitest-environment node
import { createRequire } from "node:module"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { EventEmitter } from "node:events"
import { runInNewContext } from "node:vm"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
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
