// Local-only by default. Never forward the host listener, only the encrypted mailbox.
import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath } from "node:url"

const template = readFileSync(
  new URL("p2p-probe.html", import.meta.url),
  "utf8"
)
const secret = randomBytes(32).toString("base64")
const route = "/" + randomBytes(24).toString("hex")
const folder = new URL("../../.next/", import.meta.url)
mkdirSync(folder, { recursive: true })
const filename = `p2p-${randomBytes(5).toString("hex")}.html`
const mobile = new URL(filename, folder)
let tunnel,
  created = false
let temporaryConfig
function removeConfig() {
  if (temporaryConfig) {
    try {
      unlinkSync(temporaryConfig)
    } catch {}
    temporaryConfig = undefined
  }
}
process.on("exit", removeConfig)
function close() {
  tunnel?.kill()
  if (created) {
    try {
      unlinkSync(mobile)
    } catch {}
  }
  process.exit()
}
process.on("SIGINT", close)
process.on("SIGTERM", close)
process.on("exit", () => tunnel?.kill())
setTimeout(close, 10 * 60_000)
const slots = new Map()
const mailbox = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store")
  res.setHeader("Access-Control-Allow-Origin", "*")
  if (req.method === "GET" && req.url === "/probe-health")
    return res.end("p2p-mailbox-ok")
  const slot = ["ready", "offer", "answer"].find(
    (x) => req.url === `${route}/${x}`
  )
  if (!slot) return res.writeHead(404).end()
  if (req.method === "GET") return res.end(slots.get(slot) || "")
  if (req.method !== "POST") return res.writeHead(405).end()
  let body = ""
  try {
    for await (const chunk of req) {
      body += chunk
      if (body.length > 32768) return res.writeHead(413).end()
    }
  } catch {
    return res.destroy()
  }
  if (slots.has(slot) || !body) return res.writeHead(409).end()
  slots.set(slot, body)
  console.log("received", slot)
  res.end("ok")
  if (slot === "answer") setTimeout(close, 90000)
})
async function start(server) {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return `http://127.0.0.1:${server.address().port}`
}
const local = await start(mailbox)
let endpoint = local
if (process.argv.includes("--frp")) {
  const source = readFileSync(process.env.PROBE_FRP_CONFIG, "utf8")
  const common = source.split(/^\s*\[\[proxies\]\]/m)[0]
  const token = common.match(/^auth\.token\s*=\s*"([^"\r\n]+)"\s*$/m)?.[1]
  const domain = process.env.PROBE_FRP_DOMAIN
  if (!token || common === source || !domain || !/^[a-z0-9.-]+$/.test(domain))
    throw Error("Expected FRP TOML with token and a base domain")
  const name = `p2p-${randomBytes(8).toString("hex")}`
  const config = new URL(`${name}.toml`, folder)
  const header = common.replace(
    /^auth\.token\s*=.*$/m,
    'auth.token = "{{ .Envs.PROBE_TOKEN }}"'
  )
  writeFileSync(
    config,
    `${header}\n[[proxies]]\nname = "${name}"\ntype = "http"\nlocalIP = "127.0.0.1"\nlocalPort = ${mailbox.address().port}\nsubdomain = "${name}"\n`,
    { mode: 0o600, flag: "wx" }
  )
  temporaryConfig = config
  tunnel = spawn("frpc", ["-c", fileURLToPath(config)], {
    env: { ...process.env, PROBE_TOKEN: token },
    stdio: "ignore",
  })
  tunnel.once("exit", () => {
    if (!created) {
      console.error("FRP exited before startup")
      process.exitCode = 1
    }
    close()
  })
  endpoint = `https://${name}.${domain}`
  console.log("mailbox", endpoint)
} else if (process.argv.includes("--tunnel")) {
  tunnel = spawn("cloudflared", ["tunnel", "--no-autoupdate", "--url", local], {
    stdio: ["ignore", "ignore", "pipe"],
  })
  tunnel.once("close", (code) => {
    if (!created) {
      console.error(`Temporary tunnel stopped before startup (exit ${code})`)
      process.exitCode = 1
    }
    close()
  })
  endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Temporary tunnel not ready")),
      30000
    )
    tunnel.stderr.on("data", (data) => {
      if (/429 Too Many Requests|error code: 1015/.test(data.toString())) {
        console.error("Cloudflare Quick Tunnel rate limited (429)")
      }
      const url = data
        .toString()
        .match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0]
      if (url) {
        clearTimeout(timer)
        resolve(url)
      }
    })
  })
}
// Runs inside each browser. The mailbox only sees ciphertext; bind each message to its slot.
async function pair(base, raw, host) {
  window.autoProbe = true
  const encode = (s) => new TextEncoder().encode(s)
  const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
  const key = await crypto.subtle.importKey(
    "raw",
    decode(raw),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"]
  )
  async function request(slot, body) {
    const abort = new AbortController()
    const timeout = setTimeout(() => abort.abort(), 10000)
    try {
      const res = await fetch(base + "/" + slot, {
        method: body ? "POST" : "GET",
        body,
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: abort.signal,
      })
      if (!res.ok) throw Error("HTTP " + res.status)
      return await res.text()
    } finally {
      clearTimeout(timeout)
    }
  }
  async function send(slot, text) {
    if (!text) throw Error("没有可用配对信息")
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encode(slot) },
      key,
      encode(text)
    )
    await request(
      slot,
      btoa(String.fromCharCode(...iv, ...new Uint8Array(data)))
    )
  }
  async function receive(slot, ms = 35000) {
    const end = Date.now() + ms
    do {
      const text = await request(slot)
      if (text) {
        const data = decode(text)
        return new TextDecoder().decode(
          await crypto.subtle.decrypt(
            {
              name: "AES-GCM",
              iv: data.slice(0, 12),
              additionalData: encode(slot),
            },
            key,
            data.slice(12)
          )
        )
      }
      await new Promise((r) => setTimeout(r, 600))
    } while (Date.now() < end)
    throw Error("信令等待超时")
  }
  if (host) {
    log("等待手机打开测试页")
    await receive("ready", 540000)
    await connect(false)
    await send("offer", el("outgoing").value)
    el("incoming").value = await receive("answer")
    await connect(true)
  } else {
    log("正在与 Mac 配对，请保持亮屏")
    await send("ready", "ready")
    el("incoming").value = await receive("offer")
    await connect(true)
    await send("answer", el("outgoing").value)
    log("应答已发送，等待直连")
  }
}
function page(host) {
  const args = JSON.stringify([(host ? local : endpoint) + route, secret, host])
  return template
    .replace(
      /<p>[\s\S]*?<\/p>/,
      "<p>一次性自动测试 · 请保持此页面打开，等待完成或超时。</p><style>button,label{display:none}</style>"
    )
    .replace(
      "</script>",
      `;(${pair.toString()})(...${args}).catch(e=>stop('自动配对失败：'+e.message))\n</script>`
    )
}
const hostPath = "/" + randomBytes(24).toString("hex")
const hostURL = await start(
  createServer((req, res) => {
    if (req.url !== hostPath) return res.writeHead(404).end()
    res
      .writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      })
      .end(page(true))
  })
)
writeFileSync(mobile, page(false), { mode: 0o600, flag: "wx" })
created = true
console.log("host", hostURL + hostPath, "mobile", filename)
