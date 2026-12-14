// Only complete, known backend messages may extend the startup deadline.
// A pipe can split a single line, or deliver several phases at once.
function startupWatch(onProgress) {
  let pending = ""
  let deadline = Date.now() + 45000
  return {
    waiting: () => Date.now() < deadline,
    feed(chunk) {
      const lines = (pending + chunk).split(/\r?\n/)
      pending = lines.pop().slice(-256)
      for (const line of lines) {
        const match =
          /^\[maxcode-upgrade\] (begin SQLite snapshot|begin file copy|progress (\d+)|ready)$/.exec(
            line
          )
        if (!match) continue
        const phase =
          match[1] === "ready"
            ? "ready"
            : match[1] === "begin SQLite snapshot"
              ? "database"
              : "files"
        deadline = Date.now() + (phase === "ready" ? 45000 : 30 * 60_000)
        onProgress?.(phase, Number(match[2] || 0))
      }
    },
  }
}

// This window has no preload, IPC capabilities, remote content or user data.
function upgradeNotice(BrowserWindow, chinese, log) {
  let window
  let timer
  let done = false
  let count = 0
  function focus() {
    if (!window || window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  function finish() {
    done = true
    clearTimeout(timer)
    if (window && !window.isDestroyed()) window.destroy()
    window = undefined
  }
  function updateTitle() {
    if (!window || window.isDestroyed()) return
    const label = chinese ? "正在迁移数据" : "Migrating data"
    window.setTitle(
      "MaxCode · " + label + (count ? " · " + count.toLocaleString() : "")
    )
  }
  function show() {
    if (done) return
    try {
      window = new BrowserWindow({
        width: 460,
        height: 196,
        resizable: false,
        maximizable: false,
        closable: false,
        autoHideMenuBar: true,
        show: false,
        backgroundColor: "#202123",
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      })
      window.on("page-title-updated", (event) => event.preventDefault())
      window.setMenu(null)
      window.setProgressBar(2)
      updateTitle()
      const message = chinese
        ? "正在迁移项目、会话和设置。请保持应用打开，完成后会自动进入工作区。"
        : "Moving projects, conversations and settings. Keep MaxCode open. Your workspace will open automatically."
      const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{margin:28px;background:#202123;color:#eee;font:15px/1.65 system-ui}progress{width:100%;margin-top:18px;accent-color:#7fbaff}</style>${message}<progress></progress>`
      window
        .loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
        .then(focus)
        .catch(failed)
    } catch (error) {
      failed(error)
    }
  }
  function failed(error) {
    if (done) return
    log("upgrade-notice-error", { message: error.message })
    finish()
  }
  return {
    focus,
    finish,
    progress(phase, entries) {
      if (done) return
      if (phase === "ready") return finish()
      count = entries
      if (!timer) timer = setTimeout(show, 1200)
      updateTitle()
    },
  }
}
module.exports = { startupWatch, upgradeNotice }
