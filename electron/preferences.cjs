/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require("node:fs")
const path = require("node:path")
const { randomUUID } = require("node:crypto")
const { sanitizeStorage } = require("./runtime.cjs")
const { keys, prefixes } = require("./legacy-preferences.json")

// The profile follows Electron's existing userData directory, independently
// of the SQLite layout. Never reinterpret paths, user CSS, draft text or IDs.
function upgradePreferences(storage) {
  const result = { ...storage }
  for (const [key, value] of Object.entries(storage)) {
    if (!keys.includes(key) && !prefixes.some((part) => key.startsWith(part)))
      continue
    const next = key.replace(/^codeg/, "maxcode")
    if (!Object.hasOwn(result, next)) result[next] = value
    delete result[key]
  }
  return result
}

function writeProfile(file, value) {
  const data = JSON.stringify(value)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, data, { flag: "wx", mode: 0o600, flush: true })
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

function loadPreferences(file) {
  let raw
  try {
    raw = fs.readFileSync(file, "utf8")
  } catch (error) {
    if (error.code === "ENOENT") return {}
    throw error
  }

  try {
    const original = JSON.parse(raw)
    if (Object.values(original).some((value) => typeof value !== "string"))
      throw new Error("Invalid preference")
    const safe = sanitizeStorage(original)
    const upgraded = sanitizeStorage(upgradePreferences(safe))
    if (JSON.stringify(original) !== JSON.stringify(upgraded)) {
      const backup = path.join(
        path.dirname(file),
        "renderer-preferences.before-maxcode.json"
      )
      // Never overwrite the first backup on retry, even following a crash
      // between the two atomic renames. No browser or launch token on disk.
      if (!fs.existsSync(backup)) writeProfile(backup, safe)
      writeProfile(file, upgraded)
    }
    return upgraded
  } catch (error) {
    // JSON errors can include a fragment of a private message. Only name the file.
    throw new Error(
      `MaxCode could not upgrade preferences. The original was preserved. Check ${file} (${error.code || error.name}).`
    )
  }
}

module.exports = { loadPreferences, writeProfile }
