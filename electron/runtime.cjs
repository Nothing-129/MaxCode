/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require("node:fs")
const path = require("node:path")
const os = require("node:os")
const { spawn, execFile } = require("node:child_process")
const { randomBytes } = require("node:crypto")

const MAX_STORAGE_BYTES = 5 * 1024 * 1024
const wait = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

async function stopWindowsBackend(child, hasExited) {
  await new Promise((resolve) => {
    execFile(
      "taskkill.exe",
      ["/PID", String(child.pid), "/T", "/F"],
      { timeout: 3000, windowsHide: true },
      () => resolve()
    )
  })
  if (hasExited()) return

  // taskkill may fail or return before the owned backend has exited.
  child.kill("SIGKILL")
  const deadline = Date.now() + 2000
  while (!hasExited() && Date.now() < deadline) await wait(50)
  if (!hasExited()) throw new Error("MaxCode Windows backend did not exit")
}
const APP_PATHS = new Set([
  "/",
  "/workspace",
  "/settings",
  "/commit",
  "/merge",
  "/push",
  "/stash",
  "/project-boot",
  "/import-sessions",
  "/pet",
  "/pet-panel",
])
const SETTINGS_PAGES = new Set([
  "agents",
  "appearance",
  "chat-channels",
  "experts",
  "general",
  "logs",
  "mcp",
  "model-providers",
  "office-tools",
  "quick-messages",
  "science",
  "shortcuts",
  "skill-packs",
  "skills",
  "system",
  "version-control",
  "web-service",
])

function isTrustedUrl(value, backendUrl) {
  try {
    const url = new URL(value)
    return (
      url.origin === backendUrl &&
      url.protocol === "http:" &&
      url.hostname === "127.0.0.1" &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

function isTrustedAppUrl(value, backendUrl) {
  if (!isTrustedUrl(value, backendUrl)) return false
  const pathname = new URL(value).pathname.replace(/\/$/, "") || "/"
  return (
    APP_PATHS.has(pathname) ||
    (pathname.startsWith("/settings/") &&
      SETTINGS_PAGES.has(pathname.slice("/settings/".length)))
  )
}

function externalUrl(value) {
  if (typeof value !== "string" || value.length > 8192) {
    throw new Error("Invalid external URL")
  }
  const url = new URL(value)
  if (
    !["https:", "http:", "mailto:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error("Unsupported external URL")
  }
  return url.href
}

function localPath(value) {
  if (
    typeof value !== "string" ||
    value.length > 32768 ||
    value.includes("\0") ||
    !path.isAbsolute(value)
  ) {
    throw new Error("Expected an absolute local path")
  }
  return value
}

function dialogOptions(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid dialog options")
  }
  const options = {}
  for (const key of ["title", "defaultPath"]) {
    if (value[key] !== undefined) {
      if (
        typeof value[key] !== "string" ||
        value[key].length > 32768 ||
        value[key].includes("\0")
      ) {
        throw new Error(`Invalid dialog ${key}`)
      }
      options[key] = value[key]
    }
  }
  if (value.filters !== undefined) {
    if (!Array.isArray(value.filters) || value.filters.length > 32) {
      throw new Error("Invalid file filters")
    }
    options.filters = value.filters.map((filter) => {
      if (
        !filter ||
        typeof filter.name !== "string" ||
        filter.name.length > 256 ||
        !Array.isArray(filter.extensions) ||
        filter.extensions.length === 0 ||
        filter.extensions.length > 64 ||
        !filter.extensions.every(
          (extension) =>
            typeof extension === "string" &&
            /^(\*|[a-zA-Z0-9_-]{1,32})$/.test(extension)
        )
      ) {
        throw new Error("Invalid file filter")
      }
      return { name: filter.name, extensions: [...filter.extensions] }
    })
  }
  return options
}

function sanitizeStorage(value, token = "") {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid renderer preferences")
  }
  const entries = Object.entries(value).filter(
    ([key, item]) =>
      key !== "codeg_token" &&
      key !== "maxcode_token" &&
      typeof item === "string" &&
      (!token || !item.includes(token))
  )
  const result = Object.fromEntries(entries)
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_STORAGE_BYTES) {
    throw new Error("Renderer preferences exceed the size limit")
  }
  return result
}

function desktopPaths(app, env = process.env, platform = process.platform) {
  const custom = env.MAXCODE_DATA_DIR || env.CODEG_DATA_DIR
  const home = env.MAXCODE_HOME || env.CODEG_HOME
  const base =
    platform === "linux"
      ? env.XDG_DATA_HOME || path.join(app.getPath("home"), ".local", "share")
      : app.getPath("appData")
  return {
    dataDir: custom ? path.resolve(custom) : path.join(base, "app.maxcode"),
    legacyDataDir: custom ? undefined : path.join(base, "app.codeg"),
    // Setting HOME implicitly would also redirect uploads and ACP transcripts.
    maxcodeHome: home ? path.resolve(home) : undefined,
  }
}

// Finder/LaunchServices does not inherit the terminal's PATH. Import only PATH
// from the user's login shell, with a bounded probe and standard install dirs
// as a fallback (notably the official Node installer at /usr/local/bin).
async function desktopEnvironment(
  env = process.env,
  platform = process.platform
) {
  if (platform === "win32") return { ...env }
  const shell = env.SHELL || (platform === "darwin" ? "/bin/zsh" : "/bin/sh")
  const marker = "MAXCODE_DESKTOP_PATH="
  const shellPath = await new Promise((resolve) => {
    execFile(
      shell,
      ["-ilc", `printf '\n${marker}%s\n' "$PATH"`],
      { env, encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) return resolve("")
        const line = stdout
          .split("\n")
          .findLast((value) => value.startsWith(marker))
        resolve(line ? line.slice(marker.length) : "")
      }
    )
  })
  const directories = [
    ...shellPath.split(":"),
    ...(env.PATH || "").split(":"),
    ...(platform === "darwin"
      ? ["/opt/homebrew/bin", "/opt/homebrew/sbin"]
      : []),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].filter((directory) => path.isAbsolute(directory))
  return { ...env, PATH: [...new Set(directories)].join(":") }
}

// Keep the one-shot probe local. No redirect handling or general-purpose
// fetch stack is needed while bringing up this process's private server.
function backendHealthy(backendUrl, token) {
  return new Promise((resolve) => {
    const request = require("node:http").request(
      backendUrl + "/api/health",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(2000),
      },
      (response) => {
        response.resume()
        resolve(response.statusCode >= 200 && response.statusCode < 300)
      }
    )
    request.on("error", () => resolve(false))
    request.end()
  })
}

async function startBackend({
  executable,
  staticDir,
  dataDir,
  legacyDataDir,
  legacyBackend = /^codeg-server(?:\.exe)?$/i.test(path.basename(executable)),
  maxcodeHome,
  onSpawn,
  onProgress,
  onExit,
  signal,
}) {
  const [environment] = await Promise.all([
    desktopEnvironment(),
    fs.promises.access(executable, fs.constants.X_OK),
    fs.promises.access(path.join(staticDir, "index.html")),
  ])
  if (signal?.aborted) throw new Error("Backend startup canceled")
  const readyDir = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), "maxcode-electron-")
  )
  await fs.promises.chmod(readyDir, 0o700)
  const readyFile = path.join(readyDir, "ready.json")
  const token = randomBytes(32).toString("hex")
  let stopping = false
  let exited = false
  let failure = null
  let output = ""
  // An explicitly launched previous backend still expects the old names.
  // The desktop owns all connection details, including intentionally empty
  // paths. Do not let inherited server variables point it at a different user.
  const env = { ...environment, MAXCODE_LEGACY_DATA_DIR: legacyDataDir || "" }
  for (const [suffix, value] of Object.entries({
    RUNTIME: "electron",
    ELECTRON_READY_FILE: readyFile,
    HOST: "127.0.0.1",
    PORT: "0",
    TOKEN: token,
    DATA_DIR: dataDir,
    HOME: maxcodeHome || "",
    STATIC_DIR: staticDir,
  })) {
    env[`MAXCODE_${suffix}`] = value
    if (legacyBackend) env[`CODEG_${suffix}`] = value
    else delete env[`CODEG_${suffix}`]
  }
  const child = spawn(executable, [], {
    cwd: path.dirname(executable),
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env,
  })
  const startup = require("./startup.cjs").startupWatch(onProgress)
  let started = false
  const record = (chunk) => {
    const safe = chunk.toString().replaceAll(token, "[redacted]")
    output = (output + safe).slice(-12000)
    process.stderr.write(safe)
  }
  child.stdout.on("data", record)
  child.stderr.on("data", (chunk) => {
    record(chunk)
    if (!started) startup.feed(chunk.toString())
  })
  child.stdin.on("error", () => {})
  child.on("error", (error) => {
    failure = error
    exited = true
  })
  child.once("exit", (code, signal) => {
    exited = true
    failure = new Error(
      `Backend exited (${signal || code}).\n${output.replaceAll(token, "[redacted]")}`
    )
    if (!stopping) onExit?.(failure)
  })

  let stopPromise
  const stop = () => {
    if (stopPromise) return stopPromise
    stopping = true
    stopPromise = (async () => {
      if (!exited && child.pid) {
        // EOF is portable, and also lets the backend stop if Electron crashes.
        child.stdin.end()
        const deadline = Date.now() + 8000
        while (!exited && Date.now() < deadline) await wait(50)
      }
      // The server drains its agents on SIGTERM. Kill the owned process group
      // as a backstop for stuck descendants, including after the parent exits.
      if (child.pid) {
        if (process.platform === "win32") {
          if (!exited) await stopWindowsBackend(child, () => exited)
        } else {
          try {
            process.kill(-child.pid, "SIGKILL")
          } catch (error) {
            if (error.code !== "ESRCH") throw error
          }
        }
      }
      await fs.promises.rm(readyDir, { recursive: true, force: true })
    })()
    return stopPromise
  }

  // The server publishes ready.json by atomic rename. A notification is
  // only a hint to read it. Keep the deadline, port and health checks even
  // on platforms that miss events or cannot watch the temporary directory.
  let watcher
  let changed = Promise.withResolvers()
  function closeWatcher() {
    watcher?.close()
    watcher = undefined
  }
  try {
    onSpawn?.()
    try {
      watcher = fs.watch(readyDir, { persistent: false }, () =>
        changed.resolve()
      )
      watcher.on("error", closeWatcher)
    } catch {
      // Timed reads below still work when the directory cannot be watched.
    }
    while (startup.waiting()) {
      if (signal?.aborted) throw new Error("Backend startup canceled")
      if (failure) throw failure
      try {
        const ready = JSON.parse(await fs.promises.readFile(readyFile, "utf8"))
        if (
          !Number.isInteger(ready.port) ||
          ready.port < 1 ||
          ready.port > 65535
        ) {
          throw new Error("Backend published an invalid port")
        }
        const backendUrl = `http://127.0.0.1:${ready.port}`
        if (await backendHealthy(backendUrl, token)) {
          started = true
          return { backendUrl, token, stop }
        }
      } catch (error) {
        // A scanner can briefly deny access after Windows publishes ready.json.
        if (
          error.code !== "ENOENT" &&
          !(
            process.platform === "win32" &&
            ["EBUSY", "EPERM", "EACCES"].includes(error.code)
          )
        )
          throw error
      }
      await Promise.race([changed.promise, wait(100)])
      changed = Promise.withResolvers()
    }
    throw new Error(`Backend startup timed out.\n${output}`)
  } catch (error) {
    closeWatcher()
    await stop()
    throw error
  } finally {
    closeWatcher()
  }
}

module.exports = {
  desktopEnvironment,
  dialogOptions,
  externalUrl,
  isTrustedAppUrl,
  isTrustedUrl,
  desktopPaths,
  localPath,
  sanitizeStorage,
  startBackend,
}
