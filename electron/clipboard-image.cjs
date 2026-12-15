/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require("node:fs/promises")
const path = require("node:path")
const { randomUUID } = require("node:crypto")

const pngSignature = Buffer.from("89504e470d0a1a0a", "hex")

// Only the main process chooses the directory and filename. Match the Rust
// upload root, size limit and session bucket. A configured quota must use
// the server's shared reservation counter, even for a local paste.
async function saveClipboardPng(root, bytes, sessionId, env = process.env) {
  if (env.MAXCODE_UPLOAD_MAX_TOTAL_BYTES || env.CODEG_UPLOAD_MAX_TOTAL_BYTES)
    return null
  if (!(bytes instanceof Uint8Array) || bytes.length > 100 * 1024 * 1024)
    throw new Error("Invalid clipboard image size")
  if (!pngSignature.equals(bytes.subarray(0, pngSignature.length))) return null
  const bucket =
    (typeof sessionId === "string" ? sessionId : "")
      .replace(/[^a-zA-Z0-9_-]/gu, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 80) || "anon"
  const uploads = path.join(root, "uploads")
  const directory = path.join(uploads, bucket)
  for (const dir of [uploads, directory]) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    if (!(await fs.lstat(dir)).isDirectory())
      throw new Error("Invalid clipboard upload directory")
  }
  const file = path.join(directory, `image-${randomUUID()}.png`)
  const handle = await fs.open(file, "wx", 0o600)
  try {
    try {
      await handle.writeFile(bytes)
    } finally {
      await handle.close()
    }
    return file
  } catch (error) {
    await fs.unlink(file).catch(() => {})
    throw error
  }
}

module.exports = { saveClipboardPng }
