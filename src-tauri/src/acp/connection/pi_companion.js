// Private MaxCode stdio companion only. The host chooses the executable and
// tool groups; no workspace MCP settings or command strings are evaluated.
import { spawn } from "node:child_process"
import { readFileSync, unlinkSync } from "node:fs"
import { createInterface } from "node:readline"

export async function attachMaxCode(pi, file) {
  const { mcpServers } = JSON.parse(readFileSync(file, "utf8"))
  unlinkSync(file)
  const server = mcpServers["maxcode-mcp"]
  if (!server) return []
  const child = spawn(server.command, server.args, {
    shell: false,
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  })
  let seq = 0
  const waiting = new Map()
  let closed = false
  function close() {
    if (closed) return
    closed = true
    for (const pending of waiting.values())
      pending.reject(new Error("MaxCode companion closed"))
    waiting.clear()
    child.stdin.destroy()
    if (child.exitCode === null) child.kill()
  }
  child.once("error", close)
  child.once("exit", close)
  child.stdin.on("error", close)
  const lines = createInterface({ input: child.stdout })
  lines.on("close", close)
  lines.on("line", (line) => {
    try {
      const reply = JSON.parse(line)
      const pending = waiting.get(reply.id)
      if (!pending) return
      waiting.delete(reply.id)
      if (reply.error)
        pending.reject(new Error(reply.error.message || "MCP error"))
      else pending.resolve(reply.result)
    } catch {
      close()
    }
  })
  const send = (message) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  async function call(method, params, signal) {
    if (closed || signal?.aborted) throw new Error("MCP call unavailable")
    const id = ++seq
    const cancel = () => {
      if (!waiting.has(id)) return
      send({ method: "notifications/cancelled", params: { requestId: id } })
      waiting.get(id).reject(new Error("Cancelled"))
    }
    try {
      return await new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject })
        signal?.addEventListener("abort", cancel, { once: true })
        send({ id, method, params })
      })
    } finally {
      waiting.delete(id)
      signal?.removeEventListener("abort", cancel)
    }
  }
  pi.on("session_shutdown", close)
  const timer = setTimeout(close, 12000)
  try {
    await call("initialize", {
      protocolVersion: "2024-11-05",
      clientInfo: { name: "maxcode-pi", version: "1" },
      capabilities: {},
    })
    send({ method: "notifications/initialized" })
    const { tools } = await call("tools/list", {})
    const names = []
    for (const tool of tools) {
      if (!/^[a-zA-Z0-9_-]+$/.test(tool.name))
        throw new Error("Invalid MCP tool name")
      const name = `mcp__maxcode-mcp__${tool.name}`
      pi.registerTool({
        name,
        label: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
        async execute(_id, args, signal) {
          const result = await call(
            "tools/call",
            { name: tool.name, arguments: args },
            signal
          )
          const content = result.content.filter((part) => part.type === "text")
          if (result.isError)
            throw new Error(
              content.map((part) => part.text).join("\n") || "MCP tool failed"
            )
          return { content, details: {} }
        },
      })
      names.push(name)
    }
    return names
  } catch {
    close()
    throw new Error("Could not initialize MaxCode companion")
  } finally {
    clearTimeout(timer)
  }
}
