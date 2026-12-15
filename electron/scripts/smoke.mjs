import { spawn } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fs,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

// Launch the packaged application, including its bundled backend and frontend.
const directory = {
  darwin: process.arch === "x64" ? "mac" : `mac-${process.arch}`,
  win32:
    process.arch === "x64" ? "win-unpacked" : `win-${process.arch}-unpacked`,
  linux:
    process.arch === "x64"
      ? "linux-unpacked"
      : `linux-${process.arch}-unpacked`,
}[process.platform]
const executable = {
  darwin: "maxcode.app/Contents/MacOS/maxcode",
  win32: "maxcode.exe",
  linux: "maxcode",
}[process.platform]
if (!directory || !executable)
  throw new Error("Unsupported smoke test platform")
const path = resolve("electron/dist", directory, executable)
if (!existsSync(path)) throw new Error(`Packaged application missing: ${path}`)
const smokeDir = mkdtempSync(join(tmpdir(), "maxcode-electron-smoke-"))
const profile = join(smokeDir, "profile")
mkdirSync(profile)
writeFileSync(
  join(profile, "renderer-preferences.json"),
  JSON.stringify({
    "codeg:message-input-draft:v1:smoke": JSON.stringify({
      text: "draft codeg://session/17",
    }),
    codeg_token: "stale-browser-token",
    maxcode_token: "desktop-never-persists-web-logins",
  }),
  { mode: 0o600 }
)
// The settings page also probes native CLI configuration. Give the child
// an isolated home in addition to its private database and Electron profile.
const home = join(smokeDir, "home")
mkdirSync(home)
// Codex exits before initialize when an explicit CODEX_HOME is missing.
mkdirSync(join(home, ".codex"))
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  CODEX_HOME: join(home, ".codex"),
  CLAUDE_CONFIG_DIR: join(home, ".claude"),
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_DATA_HOME: join(home, "data"),
  XDG_CACHE_HOME: join(home, ".cache"),
  MAXCODE_ELECTRON_SMOKE_DIR: smokeDir,
  MAXCODE_ELECTRON_SMOKE_PROFILE: "1",
}
// Exercise the PATH supplied by Finder, not the developer terminal.
if (process.platform === "darwin") env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
delete env.ELECTRON_RUN_AS_NODE
// A development override must never hide a missing resource in the package.
delete env.MAXCODE_ELECTRON_BACKEND_PATH
delete env.MAXCODE_ELECTRON_STATIC_DIR
delete env.CODEG_ELECTRON_STATIC_DIR
delete env.CODEG_ELECTRON_BACKEND_PATH
const child = spawn(path, ["--smoke-test"], {
  env,
  stdio: ["ignore", "pipe", "pipe"],
})
let passed = false
let output = ""
child.stdout.on("data", (data) => {
  process.stdout.write(data)
  output = (output + data.toString()).slice(-8192)
  passed ||= output.includes("[electron smoke] PASS ")
})
child.stderr.pipe(process.stderr)
const timer = setTimeout(() => {
  console.error("Packaged Electron smoke test timed out")
  if (process.platform === "win32") {
    spawn(
      join(process.env.SystemRoot || "C:\\Windows", "System32/taskkill.exe"),
      ["/pid", String(child.pid), "/T", "/F"]
    )
  } else {
    child.kill("SIGKILL")
  }
  process.exitCode = 1
}, 120000)
child.on("error", (error) => {
  clearTimeout(timer)
  console.error(error.message)
  process.exitCode = 1
})
child.on("close", async (code) => {
  clearTimeout(timer)
  if (code !== 0 || !passed) process.exitCode = 1
  try {
    await fs.rm(smokeDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    })
  } catch (error) {
    console.error(`Smoke profile cleanup failed: ${error.message}`)
    process.exitCode = 1
  }
})
