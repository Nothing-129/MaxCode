// Installed explicitly with --no-extensions. Do not load workspace plugins.
export default async function maxcodeApproval(pi) {
  const marker = "__MAXCODE_GATE__"
  const names = await attachMaxCode(pi, "__MAXCODE_COMPANION_PATH__")
  pi.on("tool_call", async (event, ctx) => {
    const denied = { block: true, reason: "Tool execution was not approved" }
    if (!ctx.hasUI) return denied
    try {
      const body = JSON.stringify({
        toolCallId: event.toolCallId,
        name: event.toolName,
        input: event.input,
      })
      return (await ctx.ui.confirm(marker, body)) === true ? undefined : denied
    } catch {
      return denied
    }
  })
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) return
    if (names.length) {
      pi.setActiveTools([...new Set([...pi.getActiveTools(), ...names])])
      if (!names.every((name) => pi.getActiveTools().includes(name))) return
    }
    ctx.ui.notify(marker, "info")
  })
}
