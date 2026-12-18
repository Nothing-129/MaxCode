import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { EventEmitter } from "node:events"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"
import zlib from "node:zlib"
import { startRealCodexFixture } from "./upgrade-codex.mjs"

const script = fileURLToPath(import.meta.url)
const root = resolve(dirname(script), "../..")
const require = createRequire(join(root, "electron/main.cjs"))
const runtime = require("./runtime.cjs")
const realCodex = process.env.MAXCODE_TEST_CODEX_BINARY

function isolatedEnvironment() {
  if (!realCodex) return process.env
  assert.ok(
    process.platform !== "win32" && isAbsolute(realCodex),
    "Provide an absolute Codex CLI path on macOS or Linux"
  )
  // Never inherit credentials or an agent configuration from the invoking shell.
  const env = {
    PATH: process.env.PATH,
    LANG: "en_US.UTF-8",
    NO_PROXY: "127.0.0.1,localhost",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    MAXCODE_TEST_CODEX_BINARY: realCodex,
    CODEX_PATH: realCodex,
  }
  for (const name of [
    "MAXCODE_PREVIOUS_BACKEND",
    "MAXCODE_UPGRADE_BACKEND",
    "MAXCODE_UPGRADE_WEB",
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return env
}

function makeTestHistory(project) {
  const codexId = randomUUID()
  const codexFile = join(
    process.env.CODEX_HOME,
    "sessions",
    "2026",
    "09",
    "20",
    `rollout-2026-09-20T10-00-00-${codexId}.jsonl`
  )
  mkdirSync(dirname(codexFile), { recursive: true })
  const codexHistory =
    [
      {
        type: "session_meta",
        payload: {
          id: codexId,
          session_id: codexId,
          cwd: project,
          model_provider: "codeg",
        },
      },
      {
        type: "event_msg",
        payload: { type: "user_message", message: "Codex prior question" },
      },
      {
        type: "event_msg",
        payload: { type: "agent_message", message: "Codex prior answer" },
      },
    ]
      .map((line, i) =>
        JSON.stringify({ timestamp: `2026-09-20T02:00:0${i}.000Z`, ...line })
      )
      .join("\n") + "\n"
  writeFileSync(codexFile, codexHistory)
  const codexConfigFile = join(process.env.CODEX_HOME, "config.toml")
  const codexConfig =
    'model_provider = "codeg"\n[model_providers.codeg]\nname = "Keep mine"\n'
  writeFileSync(codexConfigFile, codexConfig)
  const indexFile = join(process.env.CODEX_HOME, "state_5.sqlite")
  const index = new DatabaseSync(indexFile)
  index.exec(
    "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, model_provider TEXT, cwd TEXT)"
  )
  index
    .prepare("INSERT INTO threads VALUES (?, ?, ?, ?)")
    .run(codexId, codexFile, "codeg", project)
  index.close()
  const indexBytes = readFileSync(indexFile)
  return {
    id: codexId,
    path: codexFile,
    history: Buffer.from(codexHistory),
    check() {
      assert.equal(readFileSync(codexConfigFile, "utf8"), codexConfig)
      assert.equal(readFileSync(codexFile, "utf8"), codexHistory)
      assert.deepEqual(readFileSync(indexFile), indexBytes)
      assert.equal(existsSync(indexFile + "-wal"), false)
    },
  }
}

// Test the ordinary main-process initialization and real Rust migration, not
// --smoke-test (which intentionally skips legacy data). Packaged smoke tests
// separately verify Chromium, the workspace UI and native bridges.
if (process.argv[2] !== "--worker") {
  const fixture = mkdtempSync(join(tmpdir(), "maxcode-upgrade-"))
  try {
    const home = join(fixture, "home")
    mkdirSync(home)
    const env = {
      ...isolatedEnvironment(),
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      CODEX_HOME: join(home, ".codex"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      USERPROFILE: home,
      XDG_DATA_HOME: join(fixture, "data"),
      XDG_CACHE_HOME: join(fixture, "cache"),
      APPDATA: join(fixture, "data"),
      LOCALAPPDATA: join(fixture, "local"),
    }
    // Unix can run the deterministic peer directly. Keep the real Codex
    // CLI, credentials and network completely out of the resume check.
    if (!realCodex && process.platform !== "win32") {
      env.CODEX_PATH = join(fixture, "codex")
      const peer = join(
        root,
        "src/maxcode-contracts/fixtures/codex-app-server.cjs"
      )
      writeFileSync(
        env.CODEX_PATH,
        [
          "#!/usr/bin/env node",
          'process.env.MAXCODE_TEST_CODEX_PROVIDER = "codeg"',
          `process.chdir(${JSON.stringify(fixture)})`,
          `require(${JSON.stringify(peer)})`,
          "",
        ].join("\n"),
        { mode: 0o700 }
      )
    }
    for (const key of [
      "MAXCODE_DATA_DIR",
      "CODEG_DATA_DIR",
      "MAXCODE_HOME",
      "CODEG_HOME",
      "CODEG_PUBLIC_URL",
      "MAXCODE_PUBLIC_URL",
      "ELECTRON_RUN_AS_NODE",
    ])
      delete env[key]
    const result = spawnSync(process.execPath, [script, "--worker", fixture], {
      cwd: root,
      env,
      stdio: "inherit",
      timeout: 180_000,
    })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    rmSync(fixture, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    })
  }
} else {
  const fixture = process.argv[3]
  const executable =
    process.env.MAXCODE_UPGRADE_BACKEND ||
    join(
      root,
      "electron/.staging/backend",
      process.platform === "win32" ? "maxcode-server.exe" : "maxcode-server"
    )
  const staticDir = process.env.MAXCODE_UPGRADE_WEB || join(root, "out")
  const profile = join(fixture, "profile")
  const appData = join(fixture, "data")
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    getPath: (name) =>
      name === "home"
        ? join(fixture, "home")
        : name === "userData"
          ? profile
          : appData,
    setName() {},
    setAppUserModelId() {},
    enableSandbox() {},
    quit() {},
    getVersion: () => "upgrade-test",
    requestSingleInstanceLock: () => true,
    whenReady: () => new Promise(() => {}),
  })
  const { dataDir: target } = runtime.desktopPaths(app)
  const legacy = join(dirname(target), "app.codeg")
  const oldHome = join(fixture, "home", ".codeg")
  const newHome = join(fixture, "home", ".maxcode")
  const seed = join(fixture, "seed")
  const previous = process.env.MAXCODE_PREVIOUS_BACKEND
  const request = async (backend, route, body = {}) => {
    const response = await fetch(`${backend.backendUrl}/api/${route}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${backend.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok)
      throw new Error(
        `${route}: HTTP ${response.status} ${await response.text()}`
      )
    return response.json()
  }
  let backend
  let cli
  const startupAbort = new AbortController()
  process.once("SIGTERM", async () => {
    startupAbort.abort()
    if (backend) await backend.stop()
    process.exit(1)
  })
  try {
    backend = await runtime.startBackend({
      executable: previous || executable,
      legacyBackend: Boolean(previous),
      staticDir,
      dataDir: seed,
      maxcodeHome: oldHome,
      signal: startupAbort.signal,
      onExit() {},
    })
    const project = join(fixture, "project")
    mkdirSync(project)
    const folder = await request(backend, "add_folder_to_history", {
      path: project,
    })
    const conversationId = await request(backend, "create_conversation", {
      folderId: folder.id,
      agentType: "codex",
      title: "Retained upgrade conversation",
    })
    const acpId = await request(backend, "create_conversation", {
      folderId: folder.id,
      agentType: "zcode",
      title: "ACP conversation",
    })
    const socket = createServer()
    await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve))
    const port = socket.address().port
    await new Promise((resolve) => socket.close(resolve))
    const config = {
      port,
      token: randomUUID(),
      autoStart: true,
      publicShareUrl: "https://upgrade.example.test",
    }
    await request(backend, "update_web_service_config", { config })
    await backend.stop()
    backend = null
    // CI can build the fixture with this release. Local verification can
    // also supply an actual prior binary without downloading or installing it.
    mkdirSync(join(legacy, "uploads"), { recursive: true })
    const oldFile = join(legacy, "codeg.db")
    const seedPath = join(seed, previous ? "codeg.db" : "maxcode.db")
    assert.ok(
      existsSync(seedPath),
      previous
        ? "MAXCODE_PREVIOUS_BACKEND must create a legacy codeg.db"
        : "The backend did not create the expected maxcode.db"
    )
    for (const suffix of ["", "-wal", "-shm"]) {
      if (existsSync(seedPath + suffix))
        renameSync(seedPath + suffix, oldFile + suffix)
    }
    if (realCodex) cli = await startRealCodexFixture(project)
    const native = cli ?? makeTestHistory(project)
    const codexId = native.id
    // The app database is separate from the native CLI index and its rollout
    // copies. Even a same-length edit can change message bindings or offsets.
    const compressedFile = native.path + ".zst"
    // Earlier supported Node versions lack the zstd API. Use a precompressed
    // session_meta line with the legacy provider on those versions.
    const compressed =
      zlib.zstdCompressSync?.(native.history) ??
      Buffer.from(
        "KLUv/SBKDQIAokQPFaClLQbW/G3xLZ/38/Zd/+hz7B/cV0JRHDhLwPWe4SBXiTnL83gTV68NJ2oraYaij0u6QwSJCB26Ph3SRAA=",
        "base64"
      )
    writeFileSync(compressedFile, compressed)
    const checkNativeHistory = () => {
      native.check()
      assert.deepEqual(readFileSync(compressedFile), compressed)
    }
    const store = new DatabaseSync(oldFile)
    store
      .prepare("UPDATE conversation SET external_id=? WHERE id=?")
      .run("kept-session", acpId)
    store
      .prepare("UPDATE conversation SET external_id=? WHERE id=?")
      .run(codexId, conversationId)
    assert.equal(
      store.prepare("SELECT COUNT(*) AS n FROM conversation").get().n,
      2
    )
    store.close()
    const transcript = join(
      "acp-transcripts",
      "codeg-zcode-acp",
      "kept-session.jsonl"
    )
    mkdirSync(dirname(join(legacy, transcript)), { recursive: true })
    const lines =
      [
        {
          v: 1,
          kind: "header",
          agent: "zcode",
          session_id: "kept-session",
          cwd: project,
          started_at_ms: 1000,
        },
        { t: 1100, k: "prompt", p: [{ type: "text", text: "Prior question" }] },
        {
          t: 1200,
          k: "update",
          p: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Prior answer" },
          },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n") + "\n"
    writeFileSync(join(legacy, transcript), lines)
    mkdirSync(oldHome, { recursive: true })
    writeFileSync(join(oldHome, "preferences.json"), '{"theme":"dark"}')
    mkdirSync(join(target, "logs"), { recursive: true })
    writeFileSync(join(target, ".maxcode-layout-complete"), "1")
    writeFileSync(join(target, "codeg.db"), "obsolete first migration")
    writeFileSync(join(target, ".maxcode-imported-from-codeg.json"), "{}")
    writeFileSync(join(legacy, "uploads/retained.txt"), "retained attachment")
    const before = readFileSync(join(legacy, "codeg.db"))

    // Reproduce a profile with many immutable updater prefixes. The chosen
    // install predates all other copies and must win even across a restart.
    const cache = join("agent-updates", "Codex CLI")
    const installs = Array.from({ length: 24 }, () => randomUUID())
    for (const id of installs) {
      const dir = join(legacy, cache, id)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, "test-cli"), id)
    }
    writeFileSync(
      join(legacy, cache, "active.json"),
      JSON.stringify({
        directory: installs[0],
        version: "1.0.0",
        entry: "test-cli",
      })
    )
    const phases = []
    async function ordinaryStart() {
      let resolveReady, rejectReady
      const ready = new Promise((resolve, reject) => {
        resolveReady = resolve
        rejectReady = reject
      })
      const desktopProcess = Object.assign(new EventEmitter(), {
        argv: ["maxcode"],
        platform: process.platform,
        pid: process.pid,
        env: {
          ...process.env,
          MAXCODE_ELECTRON_BACKEND_PATH: executable,
          MAXCODE_ELECTRON_STATIC_DIR: staticDir,
        },
      })
      const entry = join(root, "electron/main.cjs")
      runInNewContext(readFileSync(entry, "utf8"), {
        __dirname: dirname(entry),
        process: desktopProcess,
        AbortController,
        require: (id) => {
          if (id === "electron")
            return {
              app,
              screen: {},
              dialog: {
                showErrorBox: (_title, error) => rejectReady(new Error(error)),
              },
            }
          if (id === "./runtime.cjs")
            return {
              ...runtime,
              startBackend: async (options) => {
                try {
                  assert.equal(options.legacyDataDir, legacy)
                  assert.equal(options.dataDir, target)
                  backend = await runtime.startBackend({
                    ...options,
                    onProgress(phase, entries) {
                      phases.push(phase)
                      options.onProgress(phase, entries)
                    },
                    // Windows resolves Known Folders outside HOME. Keep this
                    // process isolated even on a non-disposable development PC.
                    ...(process.platform === "win32"
                      ? { maxcodeHome: target }
                      : {}),
                    signal: AbortSignal.any([
                      options.signal,
                      startupAbort.signal,
                    ]),
                  })
                  resolveReady(backend)
                } catch (error) {
                  rejectReady(error)
                }
                // Stop at the backend-ready boundary; window rendering is covered
                // by desktop:smoke. The real ordinary startup path above is intact.
                return new Promise(() => {})
              },
            }
          return require(id)
        },
      })
      return ready
    }

    mkdirSync(profile, { recursive: true })
    const profileFile = join(profile, "renderer-preferences.json")
    const originalProfile = {
      "codeg-theme-color": "blue",
      "codeg:message-input-draft:v2:42": "draft with codeg://session/42",
      "codeg:message-queue:v1:42": "[1,2]",
      "codeg.conversationUnread": "[42]",
      "codeg:last-active-context:v1": JSON.stringify({ conversationId }),
      "codeg:enabled-acp-agents:v1": '["codex"]',
      "maxcode-theme-color": "neutral",
      unrelated: "unchanged",
    }
    writeFileSync(profileFile, JSON.stringify(originalProfile))
    await ordinaryStart()
    assert.equal(phases[0], "database")
    assert.ok(phases.includes("files"))
    assert.ok(phases.includes("agents"))
    assert.equal(
      installs.filter((id) => existsSync(join(target, cache, id))).length,
      2
    )
    assert.ok(
      installs.every((id) => existsSync(join(legacy, cache, id, "test-cli")))
    )
    assert.equal(phases.at(-1), "ready")
    phases.length = 0
    const saved = JSON.parse(readFileSync(profileFile, "utf8"))
    assert.deepEqual(saved, {
      "maxcode-theme-color": "neutral",
      "maxcode:message-input-draft:v2:42": "draft with codeg://session/42",
      "maxcode:message-queue:v1:42": "[1,2]",
      "maxcode.conversationUnread": "[42]",
      "maxcode:last-active-context:v1": JSON.stringify({ conversationId }),
      "maxcode:enabled-acp-agents:v1": '["codex"]',
      unrelated: "unchanged",
    })
    const backupFile = join(profile, "renderer-preferences.before-maxcode.json")
    assert.deepEqual(
      JSON.parse(readFileSync(backupFile, "utf8")),
      originalProfile
    )
    assert.ok(existsSync(join(target, ".maxcode-storage-v2")))
    assert.equal(readFileSync(join(target, transcript), "utf8"), lines)
    if (process.platform !== "win32")
      assert.equal(
        readFileSync(join(newHome, "preferences.json"), "utf8"),
        '{"theme":"dark"}'
      )
    const history = await request(backend, "get_folder_conversation", {
      conversationId: acpId,
    })
    assert.ok(
      JSON.stringify(history).includes("Prior answer"),
      "ACP message history was not readable"
    )
    assert.ok(JSON.stringify(history).includes("Prior question"))
    assert.equal(
      readFileSync(join(target, "uploads/retained.txt"), "utf8"),
      "retained attachment"
    )
    assert.deepEqual(readFileSync(join(legacy, "codeg.db")), before)
    // A legacy config has no P2P port; the new API must report it as disabled.
    const migratedConfig = { ...config, p2pPort: null }
    assert.deepEqual(
      await request(backend, "get_web_service_config"),
      migratedConfig
    )
    const folders = await request(backend, "load_folder_history")
    assert.ok(folders.some((entry) => entry.id === folder.id))
    const database = new DatabaseSync(join(target, "maxcode.db"), {
      readOnly: true,
    })
    assert.equal(
      database
        .prepare("SELECT title FROM conversation WHERE id=?")
        .get(conversationId).title,
      "Retained upgrade conversation"
    )
    assert.equal(
      database
        .prepare("SELECT external_id FROM conversation WHERE id=?")
        .get(conversationId).external_id,
      codexId
    )
    assert.equal(
      database.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok"
    )
    database.close()
    const nativeHistory = await request(backend, "get_folder_conversation", {
      conversationId,
    })
    assert.ok(
      JSON.stringify(nativeHistory).includes("Codex prior answer"),
      "native Codex history must reopen"
    )
    checkNativeHistory()
    if (process.platform !== "win32") {
      const connectionId = await request(backend, "acp_connect", {
        agentType: "codex",
        sessionId: codexId,
        workingDir: project,
        conversationId,
      })
      try {
        let snapshot
        for (let attempt = 0; attempt < 200; attempt++) {
          snapshot = await request(backend, "acp_get_session_snapshot", {
            connectionId,
          })
          if (
            snapshot?.externalId === codexId ||
            snapshot?.external_id === codexId
          )
            break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.equal(snapshot?.externalId ?? snapshot?.external_id, codexId)
        if (cli) {
          await cli.continueThread(
            (text) =>
              request(backend, "acp_prompt", {
                connectionId,
                folderId: folder.id,
                conversationId,
                prediction: cli.prediction,
                blocks: [{ type: "text", text }],
              }),
            () => request(backend, "acp_get_session_snapshot", { connectionId })
          )
          checkNativeHistory()
        } else {
          const frames = readFileSync(join(fixture, "wire.jsonl"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
          assert.ok(
            frames.some(
              (msg) =>
                msg.method === "thread/read" && msg.params.threadId === codexId
            )
          )
          assert.ok(
            frames.some(
              (msg) =>
                msg.method === "thread/resume" &&
                msg.params.threadId === codexId &&
                msg.params.modelProvider === "codeg"
            )
          )
          assert.ok(!frames.some((msg) => msg.method === "thread/start"))
          console.log(
            "[upgrade smoke] PASS resumed original Codex session and provider using the test peer"
          )
        }
      } finally {
        await request(backend, "acp_disconnect", { connectionId })
      }
    }
    const web = await fetch(`http://127.0.0.1:${port}/api/health`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}` },
      signal: AbortSignal.timeout(15_000),
    })
    assert.ok(
      web.ok,
      "Original Web token must authenticate the restored listener"
    )
    const edited = {
      ...migratedConfig,
      publicShareUrl: "https://edited.example.test",
    }
    await request(backend, "update_web_service_config", { config: edited })
    await backend.stop()
    backend = null
    delete saved["maxcode:message-input-draft:v2:42"]
    saved["maxcode-theme-color"] = "teal"
    writeFileSync(profileFile, JSON.stringify(saved))
    await ordinaryStart()
    assert.deepEqual(phases, [], "completed upgrades must not run again")
    assert.equal(
      readFileSync(join(target, cache, installs[0], "test-cli"), "utf8"),
      installs[0]
    )
    assert.deepEqual(JSON.parse(readFileSync(profileFile, "utf8")), saved)
    assert.deepEqual(
      JSON.parse(readFileSync(backupFile, "utf8")),
      originalProfile
    )
    assert.deepEqual(await request(backend, "get_web_service_config"), edited)
    assert.deepEqual(readFileSync(join(legacy, "codeg.db")), before)
    assert.equal(readFileSync(join(legacy, transcript), "utf8"), lines)
    checkNativeHistory()
    assert.ok(
      JSON.stringify(
        await request(backend, "get_folder_conversation", {
          conversationId: acpId,
        })
      ).includes("Prior answer")
    )
    const reopened = JSON.stringify(
      await request(backend, "get_folder_conversation", { conversationId })
    )
    assert.ok(reopened.includes("Codex prior answer"))
    cli?.checkReopened(reopened)
    const restarted = new DatabaseSync(join(target, "maxcode.db"), {
      readOnly: true,
    })
    try {
      assert.equal(
        restarted
          .prepare("SELECT external_id FROM conversation WHERE id=?")
          .get(conversationId).external_id,
        codexId
      )
    } finally {
      restarted.close()
    }
    checkNativeHistory()
    console.log(
      "[upgrade smoke] PASS: ordinary startup, project, Codex and ZCode history, native index and compressed copy, attachment, Web auth, source integrity and repeat launch"
    )
  } finally {
    cli?.close()
    if (backend) await backend.stop()
  }
}
