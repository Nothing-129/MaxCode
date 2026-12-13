import { createRequire } from "node:module"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runInNewContext } from "node:vm"
import { afterEach, describe, expect, it } from "vitest"
import legacy from "../../electron/legacy-preferences.json"
import { applyCustomCss, CUSTOM_CSS_ELEMENT_ID } from "@/lib/custom-style"
import { PREFERENCE_UPGRADE_SCRIPT } from "@/lib/preference-upgrade"
import { loadMessageInputDraftV2 } from "@/lib/message-input-draft"
import { loadUnreadConversationIds } from "@/lib/conversation-unread-storage"
import { buildMaxCodeWebSocketProtocols } from "@/lib/transport/ws-auth"
import { getMaxCodeToken } from "@/lib/transport/web-auth"
import {
  buildFilePathReferenceUri,
  parseFilePathReferenceUri,
  parseMaxCodeReferenceUri,
} from "@/components/chat/composer/reference-uri"
import {
  patchCodexConfigTomlText,
  patchCodexCatalogReference,
} from "@/components/settings/codex-config-toml"
import { source } from "./contract-source"

const require = createRequire(import.meta.url)
const { loadPreferences } = require("../../electron/preferences.cjs")
const { sanitizeStorage } = require("../../electron/runtime.cjs")
const folders: string[] = []
function profile() {
  const root = mkdtempSync(join(tmpdir(), "maxcode-profile-"))
  folders.push(root)
  return {
    file: join(root, "renderer-preferences.json"),
    backup: join(root, "renderer-preferences.before-maxcode.json"),
  }
}
function read(file: string) {
  return JSON.parse(readFileSync(file, "utf8"))
}
function migrate(store: Storage = localStorage) {
  runInNewContext(PREFERENCE_UPGRADE_SCRIPT, {
    localStorage: store,
    sessionStorage,
    document,
  })
}
afterEach(() => {
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true })
  localStorage.clear()
  sessionStorage.clear()
  for (const name of [
    "codeg.locale",
    "maxcode.locale",
    "codeg.language_mode",
    "maxcode.language_mode",
  ])
    document.cookie = name + "=; Path=/; Max-Age=0"
})

describe("MaxCode upgrades before rendering", () => {
  it("moves every known preference once, without rewriting its value or importing a login into Electron", () => {
    const { file, backup } = profile()
    const original = Object.fromEntries(
      [
        ...legacy.keys,
        ...legacy.prefixes.map((name) => name + "中文:codeg:7"),
      ].map((key) => [key, "stored: " + key + " codeg://session/7"])
    )
    delete original.codeg_token
    const persisted = {
      ...original,
      "another-app": "untouched",
      "codeg:unrelated": "other",
    }
    writeFileSync(
      file,
      JSON.stringify({
        ...persisted,
        codeg_token: "web",
        maxcode_token: "web-2",
      })
    )
    const result = loadPreferences(file)
    expect(read(backup)).toEqual(persisted)
    expect(read(file)).toEqual(result)
    for (const [key, value] of Object.entries(original)) {
      expect(result[key]).toBeUndefined()
      expect(result[key.replace(/^codeg/, "maxcode")]).toBe(value)
    }
    expect(result["another-app"]).toBe("untouched")
    expect(result["codeg:unrelated"]).toBe("other")
    expect(result.codeg_token).toBeUndefined()
    expect(result.maxcode_token).toBeUndefined()
    expect(
      sanitizeStorage(
        { maxcode_token: "web-2", codeg_token: "web", secret: "private-token" },
        "private-token"
      )
    ).toEqual({})
    delete result["maxcode-theme-color"]
    writeFileSync(file, JSON.stringify(result))
    expect(loadPreferences(file)).toEqual(result)
    expect(read(backup)).toEqual(persisted)
  })

  it("preserves bad profiles, retries an interrupted import and prefers the current key", () => {
    const { file, backup } = profile()
    expect(loadPreferences(file)).toEqual({})
    for (const raw of ['{"incomplete":', "[]", '{"draft": 42}']) {
      writeFileSync(file, raw)
      expect(() => loadPreferences(file)).toThrow()
      expect(readFileSync(file, "utf8")).toBe(raw)
    }
    const old = { "codeg-zoom-level": "110" }
    writeFileSync(backup, JSON.stringify(old))
    writeFileSync(file, JSON.stringify({ ...old, "maxcode-zoom-level": "125" }))
    expect(loadPreferences(file)).toEqual({ "maxcode-zoom-level": "125" })
    expect(read(backup)).toEqual(old)
  })

  it("keeps the original model catalog when changing a provider or the model list", () => {
    for (const path of [
      "codeg-model-catalog.json",
      "./codeg-model-catalog.json",
      "/home/test/.codex/codeg-model-catalog.json",
      "C:\\Users\\test\\.codex\\codeg-model-catalog.json",
      "maxcode-model-catalog.json",
    ]) {
      const base =
        "model_provider = 'codeg'\nmodel_catalog_json = '" + path + "' # keep\n"
      expect(patchCodexCatalogReference(base, true)).toBe(base)
      expect(patchCodexCatalogReference(base, false)).toBe(
        /^(?:\/|[A-Za-z]:)/.test(path) ? base : "model_provider = 'codeg'"
      )
    }
    expect(patchCodexCatalogReference("", true)).toBe(
      'model_catalog_json = "maxcode-model-catalog.json"'
    )
    const own = 'model_catalog_json = "team.json"'
    expect(patchCodexCatalogReference(own, false)).toBe(own)
    const foreign = 'model_catalog_json = "team/codeg-model-catalog.json"'
    expect(patchCodexCatalogReference(foreign, false)).toBe(foreign)
    const panel = source("src/components/settings/acp-agent-settings.tsx")
    expect(panel.match(/patchCodexCatalogReference\(/g)).toHaveLength(2)
    expect(panel).not.toContain("removeTomlSection(")
  })

  it("restores custom styles without changing saved CSS, URLs or literal text", () => {
    const css = [
      '.codeg-composer [title=".codeg-reference"] { content: ".codeg-composer"; }',
      '@media screen { .os-theme-codeg, .codeg-dirty-diff-added, .codeg-custom { background: url("/codeg-composer.png"); } }',
    ].join("\n")
    localStorage.setItem("codeg-custom-css", css)
    migrate()
    try {
      applyCustomCss(localStorage.getItem("maxcode-custom-css")!)
      const style = document.getElementById(
        CUSTOM_CSS_ELEMENT_ID
      ) as HTMLStyleElement
      expect(style.textContent).toBe(css)
      const rules = style.sheet!.cssRules
      expect(rules[0].cssText).toContain(
        '.maxcode-composer [title=".codeg-reference"]'
      )
      expect(rules[0].cssText).toContain('".codeg-composer"')
      expect(rules[1].cssText).toContain(
        ".os-theme-maxcode, .maxcode-dirty-diff-added, .codeg-custom"
      )
      expect(rules[1].cssText).toContain("/codeg-composer.png")
      expect(localStorage.getItem("maxcode-custom-css")).toBe(css)
    } finally {
      document.getElementById(CUSTOM_CSS_ELEMENT_ID)?.remove()
    }
  })

  it("runs before the first appearance read and keeps real Web draft, unread, login and locale readers working", () => {
    const layout = source("src/app/layout.tsx")
    expect(layout).toContain("__html: PREFERENCE_UPGRADE_SCRIPT")
    expect(layout.indexOf("__html: PREFERENCE_UPGRADE_SCRIPT")).toBeLessThan(
      layout.indexOf("__html: APPEARANCE_INIT_SCRIPT")
    )
    localStorage.setItem(
      "codeg:message-input-draft:v1:old",
      JSON.stringify({ text: "[file](codeg://file/a)" })
    )
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "未发出的消息" }],
        },
      ],
    }
    localStorage.setItem(
      "codeg:message-input-draft:v2:new",
      JSON.stringify({ doc })
    )
    localStorage.setItem("codeg.conversationUnread", "[7,12]")
    localStorage.setItem("codeg_token", "prior-secret")
    sessionStorage.setItem("codeg:gitlog:selection:/repo", "42")
    document.cookie = "codeg.locale=zh-CN; Path=/"
    document.cookie = "codeg.language_mode=manual; Path=/"
    migrate()
    expect(loadMessageInputDraftV2("old")).toMatchObject({
      kind: "legacyMarkdown",
      markdown: "[file](codeg://file/a)",
    })
    expect(loadMessageInputDraftV2("new")).toMatchObject({ doc })
    expect(loadUnreadConversationIds()).toEqual([7, 12])
    expect(getMaxCodeToken()).toBe("prior-secret")
    expect(localStorage.getItem("codeg_token")).toBeNull()
    expect(sessionStorage.getItem("maxcode:gitlog:selection:/repo")).toBe("42")
    expect(document.cookie).toContain("maxcode.locale=zh-CN")
    expect(document.cookie).toContain("maxcode.language_mode=manual")
    localStorage.removeItem("maxcode_token")
    migrate()
    expect(getMaxCodeToken()).toBe("")
  })

  it("never drops a source after a failed browser write or revives a deleted setting", () => {
    const values = new Map([["codeg-theme-color", "green"]])
    const full = {
      length: 1,
      key: () => "codeg-theme-color",
      getItem: (k: string) => values.get(k) ?? null,
      setItem: () => {
        throw new Error("QuotaExceededError")
      },
      removeItem: (k: string) => values.delete(k),
    }
    migrate(full as unknown as Storage)
    expect(values.get("codeg-theme-color")).toBe("green")
    localStorage.setItem("codeg-theme-color", "green")
    localStorage.setItem("maxcode-theme-color", "neutral")
    migrate()
    expect(localStorage.getItem("maxcode-theme-color")).toBe("neutral")
    expect(
      localStorage.getItem("maxcode:before-upgrade:maxcode-theme-color")
    ).toBe("green")
    localStorage.removeItem("maxcode-theme-color")
    migrate()
    expect(localStorage.getItem("maxcode-theme-color")).toBeNull()
  })

  it("uses new names on the wire while reopening original links and Codex provider IDs", () => {
    expect(buildMaxCodeWebSocketProtocols("a")).toEqual([
      "maxcode-events",
      "maxcode-token.YQ",
    ])
    expect(buildFilePathReferenceUri("/a")).toBe("maxcode://file/%2Fa")
    for (const scheme of ["maxcode", "codeg"]) {
      expect(parseFilePathReferenceUri(scheme + "://file/%2Ffile")).toBe(
        "/file"
      )
      expect(
        parseMaxCodeReferenceUri(scheme + "://session/42", "prior")
      ).toMatchObject({ id: "42" })
      expect(
        parseMaxCodeReferenceUri(scheme + "://agent/codex", "Codex")
      ).toMatchObject({ id: "codex" })
    }
    const patch = { apiBaseUrl: "https://example.test/v1" }
    const prior = [
      'model_provider = "codeg"',
      "[model_providers.codeg]",
      'name = "团队网关"',
      "requires_openai_auth = false",
    ].join("\n")
    const updated = patchCodexConfigTomlText(prior, patch)
    expect(updated).toContain('name = "团队网关"')
    expect(updated).toContain("requires_openai_auth = false")
    expect(updated).not.toContain("[model_providers.maxcode]")

    for (const provider of ["codeg", "maxcode", "custom"]) {
      const base = 'model_provider = "' + provider + '"\n'
      expect(patchCodexConfigTomlText(base, patch)).toContain(base.trim())
    }
    expect(
      patchCodexConfigTomlText("[model_providers.codeg]\n", patch)
    ).toContain('model_provider = "codeg"')
    expect(patchCodexConfigTomlText("", patch)).toContain(
      'model_provider = "maxcode"'
    )
  })
})

describe("MaxCode installer and update compatibility", () => {
  it("ships new desktop binaries and keeps regular copies for the older server updater", () => {
    const cli = source("electron/scripts/cli.mjs")
    expect(cli).toContain('["maxcode-server", "maxcode-mcp"]')
    expect(cli).not.toContain('"codeg-server"')
    const release = source(".github/workflows/release.yml")
    for (const tool of ["server", "mcp"]) {
      const oldName = "codeg-" + tool
      const newName = "maxcode-" + tool
      expect(release).toContain(
        "cp dist/${{ matrix.artifact }}/" +
          newName +
          " dist/${{ matrix.artifact }}/" +
          oldName
      )
      expect(release).toContain(
        "Copy-Item dist/${{ matrix.artifact }}/" +
          newName +
          ".exe dist/${{ matrix.artifact }}/" +
          oldName +
          ".exe"
      )
    }
    for (const workflow of [release, source(".github/workflows/test.yml")]) {
      expect(workflow).toContain("pnpm desktop:upgrade-smoke")
    }
  })

  it("exercises native resume without using the developer's Codex home or a remote model", () => {
    const smoke = source("electron/scripts/upgrade-smoke.mjs")
    expect(smoke).toContain("MAXCODE_TEST_CODEX_BINARY")
    expect(smoke).toContain('CODEX_HOME: join(home, ".codex")')
    expect(smoke).toContain("cli.continueThread(")
    expect(smoke).toContain("cli?.checkReopened(reopened)")
    const fixture = source("electron/scripts/upgrade-codex.mjs")
    expect(fixture).toContain('server.listen(0, "127.0.0.1")')
    expect(fixture).toContain('model_provider = "codeg"')
    expect(fixture).toContain('assert.equal(rows[0].model_provider, "codeg")')
    expect(fixture).toContain("assert.equal(rows.length, 1")
  })

  it("keeps the existing Compose volume and accepts a previous Windows server archive", () => {
    const compose = source("docker-compose.yml")
    expect(compose).toMatch(/services:\s+codeg:/)
    expect(compose).toContain("codeg-data:/data")
    expect(compose).toContain("aliases: [maxcode]")
    const windows = source("install.ps1")
    expect(windows).toContain(
      '$ManagedBins = @("maxcode-server", "maxcode-mcp")'
    )
    expect(windows).toContain("-replace '^maxcode-', 'codeg-'")
    expect(windows).toContain("Copy-Item $legacy $src")
    expect(windows).not.toMatch(/Join-Path \$TmpDir \$Artifact \S/)
  })
})
