/* eslint-disable @typescript-eslint/no-require-imports */
const { contextBridge, ipcRenderer } = require("electron")

// Obtain credentials over a checked IPC channel: never put them in a URL,
// command-line argument, cookie, or renderer localStorage.
const bootstrap = ipcRenderer.sendSync("maxcode:bootstrap")
if (bootstrap) {
  window.addEventListener(
    "DOMContentLoaded",
    () => {
      document.documentElement.dataset.nativeShell = "electron"
    },
    { once: true }
  )
  const { storage, restoreStorage, ...config } = bootstrap
  // Chromium localStorage is keyed by origin, including the backend's ephemeral
  // port. Restore before the app's first script reads preferences and mirror
  // later writes to the main process's private profile directory.
  let writable = true
  try {
    if (restoreStorage) {
      localStorage.clear()
      for (const [key, value] of Object.entries(storage)) {
        localStorage.setItem(key, value)
      }
    }
    localStorage.removeItem("maxcode_token")
    localStorage.removeItem("codeg_token")
  } catch {
    // An empty or partial Chromium snapshot must never replace the profile.
    writable = false
    ipcRenderer.send("maxcode:preference-restore-failed")
  }
  let lastSnapshot = storage
  let savedKeys = null
  const savePreferences = (synchronous = false) => {
    if (!writable) return
    try {
      // A storage event misses writes in this window. Keep polling, but
      // skip enumeration, token scans and serialization on unchanged ticks.
      const size = localStorage.length
      if (
        savedKeys?.length === size &&
        savedKeys.every(
          (key) => localStorage.getItem(key) === lastSnapshot[key]
        )
      )
        return

      const snapshot = Object.create(null)
      const keys = []
      let changed = false
      for (let index = 0; index < size; index++) {
        const key = localStorage.key(index)
        if (key == null || key === "maxcode_token" || key === "codeg_token")
          continue
        const value = localStorage.getItem(key)
        if (value == null || value.includes(config.token)) continue
        keys.push(key)
        snapshot[key] = value
        if (value !== lastSnapshot[key]) changed = true
      }
      if (
        !changed &&
        keys.length === (savedKeys?.length ?? Object.keys(lastSnapshot).length)
      ) {
        savedKeys = keys
        return
      }
      if (synchronous) {
        ipcRenderer.sendSync("maxcode:save-preferences-sync", snapshot)
      } else {
        ipcRenderer.send("maxcode:save-preferences", snapshot)
      }
      lastSnapshot = snapshot
      savedKeys = keys
    } catch {
      // Preferences are best effort; main validates size and credential exclusion.
    }
  }
  setInterval(savePreferences, 1000)
  window.addEventListener("pagehide", () => savePreferences(true))

  contextBridge.exposeInMainWorld("maxcodeElectron", {
    ...config,
    readClipboardImage: () =>
      ipcRenderer.invoke("maxcode:read-clipboard-image"),
    saveClipboardPng: (bytes, sessionId) =>
      ipcRenderer.invoke("maxcode:save-clipboard-png", bytes, sessionId),
    openExternal: (url) => ipcRenderer.invoke("maxcode:open-external", url),
    openPath: (filePath) => ipcRenderer.invoke("maxcode:open-path", filePath),
    revealItemInDir: (filePath) =>
      ipcRenderer.invoke("maxcode:reveal-item", filePath),
    openFileDialog: (options) =>
      ipcRenderer.invoke("maxcode:open-file-dialog", options),
    saveFile: (options, bytes) =>
      ipcRenderer.invoke("maxcode:save-file", options, bytes),
    closeWindow: () => ipcRenderer.invoke("maxcode:close-window"),
    getLoginItem: () => ipcRenderer.invoke("maxcode:login-item-get"),
    setLoginItem: (enabled) =>
      ipcRenderer.invoke("maxcode:login-item-set", enabled),
    relaunchApp: () => ipcRenderer.invoke("maxcode:relaunch-app"),
    checkForUpdate: () => ipcRenderer.invoke("maxcode:update-check"),
    getUpdateStatus: () => ipcRenderer.invoke("maxcode:update-status"),
    getUpdateState: () => ipcRenderer.invoke("maxcode:update-state"),
    startUpdate: () => ipcRenderer.invoke("maxcode:update-start"),
    installUpdate: () => ipcRenderer.invoke("maxcode:update-install"),
    onUpdateState: (handler) => {
      const listener = (_event, state) => handler(state)
      ipcRenderer.on("maxcode:update-state", listener)
      return () => ipcRenderer.removeListener("maxcode:update-state", listener)
    },
    minimizeWindow: () => ipcRenderer.invoke("maxcode:minimize-window"),
    toggleMaximizeWindow: () => ipcRenderer.invoke("maxcode:toggle-maximize"),
    isMaximized: () => ipcRenderer.invoke("maxcode:is-maximized"),
    setBadgeCount: (count) =>
      ipcRenderer.invoke("maxcode:set-badge-count", count),
    notify: (title, body) => ipcRenderer.invoke("maxcode:notify", title, body),
    openNotificationSettings: () =>
      ipcRenderer.invoke("maxcode:notification-settings"),
  })
}
