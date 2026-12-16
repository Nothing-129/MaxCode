"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useActiveFolder } from "@/contexts/active-folder-context"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { buildFileTabId } from "@/lib/file-tab-id"
import {
  gitDiff,
  gitDiffWithBranch,
  gitIsTracked,
  gitShowDiff,
  gitShowFile,
  readFileBase64,
  readFileForEdit,
  readFilePreview,
} from "@/lib/api"
import type { FileEditContent } from "@/lib/types"
import {
  expandHomePath,
  findOwningFolder,
  isHomeRelativePath,
  isPathUnderRoot,
  joinRootRel,
  normalizeAbsPath,
  splitAbsPath,
} from "@/lib/file-open-target"
import { isAbsoluteFilePath } from "@/lib/file-path-display"
import { pushClosedTab, snapshotFileTab } from "@/lib/closed-tab-stack"
import {
  isBinaryImageFile,
  isHiddenPath,
  isHtmlPreviewable,
  isImageFile,
  isOfficeOwnerFile,
  isOfficePreviewable,
  isPdfFile,
  languageFromPath,
} from "@/lib/language-detect"
import {
  loadImageDiffSides,
  type ImageDiffSides,
  type ImageDiffSource,
} from "@/lib/image-diff"
import { toErrorMessage } from "@/lib/app-error"
import { isLocalDesktop, openPath } from "@/lib/platform"
import { shouldOpenWithSystemApp } from "@/lib/language-detect"
import {
  HIDDEN_TAB_CONTENT_BUDGET_CHARS,
  selectTabsToUnload,
} from "@/lib/file-tab-memory"
import { useOpenFileTabsWatch } from "@/hooks/use-open-file-tabs-watch"
import {
  AGENT_TURN_FILES_EVENT,
  type AgentTurnFilesEvent,
  useOfficeAutoPreview,
} from "@/lib/office-preview-prefs"
import { subscribe } from "@/lib/platform"
import { useTabStore } from "@/stores/tab-store"

export type WorkspaceMode = "conversation" | "fusion"
export type WorkspacePane = "conversation" | "files"

type FileWorkspaceTabKind = "file" | "diff" | "rich-diff"
type FileSaveState = "idle" | "saving" | "error"
type LineEnding = "lf" | "crlf" | "mixed" | "none"

export interface FileWorkspaceTab {
  id: string
  kind: FileWorkspaceTabKind
  // Repo context for git-scoped diff tabs (working/branch/commit/session
  // diffs are repository operations and need the repo root). Plain file
  // tabs are folder-free: folderId is ALWAYS null and `path` holds the
  // file's absolute normalized path — reads/writes derive (dirname,
  // basename), and folder association (watching, git gutter, preview
  // roots) is derived from the path on demand, never stored.
  folderId: number | null
  title: string
  description: string | null
  path: string | null
  language: string
  content: string
  loading: boolean
  originalContent?: string
  modifiedContent?: string
  gitBaseContent?: string
  savedContent?: string
  /** Both sides of an image diff, on a `rich-diff` tab whose file is a binary
   *  image. Set INSTEAD of originalContent/modifiedContent, which are
   *  text-shaped; `language === "image"` is what tells the panel which of the
   *  two the tab carries. */
  imageDiff?: ImageDiffSides
  isDirty?: boolean
  etag?: string | null
  mtimeMs?: number | null
  readonly?: boolean
  lineEnding?: LineEnding
  saveState?: FileSaveState
  saveError?: string | null
  // True iff an external change to this tab's path was observed by the
  // workspace watcher while the tab was inactive or otherwise not yet
  // resolved against disk. Cleared by any successful content reload.
  stale?: boolean
}

// The provider value is split across three contexts so high-frequency
// fileTabs churn (watcher-driven reloads)
// only re-renders components that actually read tab data. Action-only
// consumers on the conversation render path (message nav, artifacts,
// links, search) subscribe to WorkspaceActionsContext, whose value is
// stable for the provider's lifetime; layout chrome subscribes to
// WorkspaceViewContext, which only changes on mode/pane/maximize flips.
interface WorkspaceActionsValue {
  setActivePane: (pane: WorkspacePane) => void
  activateConversationPane: () => void
  activateFilePane: () => void
  switchFileTab: (tabId: string) => void
  closeFileTab: (tabId: string) => void
  closeOtherFileTabs: (tabId: string) => void
  closeAllFileTabs: () => void
  reorderFileTabs: (tabs: FileWorkspaceTab[]) => void
  // Open a file tab. Accepts absolute paths, `~/` paths (expanded via the
  // backend home dir), and paths relative to a folder root. `folderId` is
  // ONLY a resolution base for relative paths (defaults to the active
  // folder); once the path is absolute it plays no further role — the tab
  // is identified by the absolute path alone.
  //
  // Resolves with that absolute normalized path — i.e. the tab's identity —
  // or null when the input could not be resolved (a bare relative path with
  // no folder to resolve against). Callers that only want the side effect
  // ignore it; a caller that must then FIND the tab (the file viewer drawer)
  // has no other way to reproduce this resolution.
  openFilePreview: (
    path: string,
    options?: { line?: number; reload?: boolean; folderId?: number }
  ) => Promise<string | null>
  // Refetch the open tab matching the absolute `path` without changing
  // activeFileTabId. No-op when no tab matches.
  reloadOpenFileBackground: (path: string) => Promise<void>
  // Write prefetched file content into the open tab matching the absolute
  // `path` without issuing a second readFileForEdit. Used by the
  // change-detection watcher whose resolver has already paid for the read —
  // avoids the I/O double when many tabs are affected by a single workspace
  // event. Skips tabs that aren't open.
  applyExternalReload: (path: string, fetched: FileEditContent) => Promise<void>
  // Refresh this preview on its next activation.
  markTabsStale: (path: string) => void
  // Replace the preview with an error when the file can no longer be read.
  rejectFileTab: (path: string, errorMessage: string) => void
  consumePendingFileReveal: (requestId: number) => void
  openWorkingTreeDiff: (
    path?: string,
    options?: {
      mode?: "auto" | "unified" | "overview"
      folderId?: number
    }
  ) => Promise<void>
  openBranchDiff: (
    branch: string,
    path?: string,
    options?: { mode?: "default" | "overview"; folderId?: number }
  ) => Promise<void>
  openCommitDiff: (
    commit: string,
    path?: string,
    message?: string,
    options?: { folderId?: number }
  ) => Promise<void>
  openSessionFileDiff: (
    filePath: string,
    diffContent: string,
    groupLabel: string,
    options?: { folderId?: number }
  ) => void
  reloadActiveFile: () => Promise<void>
  toggleFileTabPreview: (tabId: string) => void
  toggleFilesMaximized: () => void
}

interface WorkspaceViewValue {
  mode: WorkspaceMode
  activePane: WorkspacePane
  filesMaximized: boolean
}

interface WorkspaceFileTabsValue {
  // The active conversation tab's open files, in strip order. Buffers for
  // other conversations stay in the provider but are not listed here.
  fileTabs: FileWorkspaceTab[]
  activeFileTabId: string | null
  activeFileTab: FileWorkspaceTab | null
  activeFilePath: string | null
  previewFileTabIds: Set<string>
  pendingFileReveal: {
    requestId: number
    // Absolute normalized path — compared against the active tab's path.
    path: string
    line: number
  } | null
}

type WorkspaceContextValue = WorkspaceActionsValue &
  WorkspaceViewValue &
  WorkspaceFileTabsValue

const WorkspaceActionsContext = createContext<WorkspaceActionsValue | null>(
  null
)
const WorkspaceViewContext = createContext<WorkspaceViewValue | null>(null)
const WorkspaceFileTabsContext = createContext<WorkspaceFileTabsValue | null>(
  null
)
function normalizePath(path: string): string {
  return path.replace(/\\/g, "/")
}

// Most callers pass an already-normalized path, but the working-diff overview
// titles the tab after the FOLDER path, which is native — on Windows a
// "/"-only split handed back `C:\work\repo` as the file name.
function fileName(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
  return (index >= 0 ? path.slice(index + 1) : path) || path
}

// File-column membership is per conversation tab: opening a path from a
// transcript (or the tree, while that conversation is focused) attaches the
// tab to THAT conversation, and switching conversations shows that
// conversation's files — or none. Buffers stay unique by path so two
// conversations that both have foo.ts open share the preview.
// When no conversation tab is active (empty workspace, unit tests) membership
// lives on this sentinel so existing window-level callers keep working.
const WINDOW_FILE_SCOPE = "__window__"

type ConversationFileScope = {
  tabIds: string[]
  activeFileTabId: string | null
  filesMaximized: boolean
}

type FileScopes = Record<string, ConversationFileScope>

const EMPTY_FILE_SCOPE: ConversationFileScope = {
  tabIds: [],
  activeFileTabId: null,
  filesMaximized: false,
}

const EMPTY_FILE_TABS: FileWorkspaceTab[] = []

function currentFileScopeKey(): string {
  return useTabStore.getState().activeTabId ?? WINDOW_FILE_SCOPE
}

function referencedFileTabIds(scopes: FileScopes): Set<string> {
  const ids = new Set<string>()
  for (const scope of Object.values(scopes)) {
    for (const id of scope.tabIds) ids.add(id)
  }
  return ids
}

function attachFileTabToScope(
  scopes: FileScopes,
  scopeKey: string,
  tabId: string
): FileScopes {
  const scope = scopes[scopeKey] ?? EMPTY_FILE_SCOPE
  const tabIds = scope.tabIds.includes(tabId)
    ? scope.tabIds
    : [...scope.tabIds, tabId]
  if (tabIds === scope.tabIds && scope.activeFileTabId === tabId) {
    return scopes
  }
  return {
    ...scopes,
    [scopeKey]: {
      ...scope,
      tabIds,
      activeFileTabId: tabId,
    },
  }
}

function detachFileTabFromScope(
  scopes: FileScopes,
  scopeKey: string,
  tabId: string
): FileScopes {
  const scope = scopes[scopeKey]
  if (!scope?.tabIds.includes(tabId)) return scopes
  const index = scope.tabIds.indexOf(tabId)
  const tabIds = scope.tabIds.filter((id) => id !== tabId)
  if (tabIds.length === 0) {
    const next = { ...scopes }
    delete next[scopeKey]
    return next
  }
  const activeFileTabId =
    scope.activeFileTabId === tabId
      ? (tabIds[Math.min(index, tabIds.length - 1)] ?? null)
      : scope.activeFileTabId
  return {
    ...scopes,
    [scopeKey]: {
      ...scope,
      tabIds,
      activeFileTabId,
    },
  }
}

function fileTabReferencedOutsideScope(
  scopes: FileScopes,
  scopeKey: string,
  tabId: string
): boolean {
  for (const [key, scope] of Object.entries(scopes)) {
    if (key === scopeKey) continue
    if (scope.tabIds.includes(tabId)) return true
  }
  return false
}

// Share one string instance when the git base equals the working copy —
// the common case for files without uncommitted changes. Halves the
// retained text per clean tracked file.
function dedupeGitBase(
  content: string,
  gitBaseContent: string | undefined
): string | undefined {
  return gitBaseContent === content ? content : gitBaseContent
}

// Re-exported for existing consumers; the implementation lives in
// lib/language-detect so the tab watcher can use it without a runtime
// import cycle back into this module.
export { isImageFile } from "@/lib/language-detect"

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
}

// Byte ceiling for reading a PDF. Documents (scans especially) routinely run
// past the 20 MB that `read_file_base64` defaults to, a default sized for
// images, so a PDF asks for the backend's own ceiling instead (it clamps).
const PDF_READ_MAX_BYTES = 100_000_000

type BinaryPreviewKind = "image" | "pdf"

/**
 * Images and PDFs: the files a tab holds as a base64 `data:` URL rather than
 * as text. The kind doubles as the tab's synthetic `language`, which is what
 * every renderer branches on. Null for every other file.
 */
function binaryPreviewKind(absPath: string): BinaryPreviewKind | null {
  if (isImageFile(absPath)) return "image"
  if (isPdfFile(absPath)) return "pdf"
  return null
}

async function readBinaryPreview(
  absPath: string,
  kind: BinaryPreviewKind
): Promise<string> {
  if (kind === "pdf") {
    const b64 = await readFileBase64(absPath, PDF_READ_MAX_BYTES)
    return `data:application/pdf;base64,${b64}`
  }
  const ext = absPath.split(".").pop()?.toLowerCase() ?? ""
  const mime = IMAGE_MIME[ext] ?? "image/png"
  const b64 = await readFileBase64(absPath)
  return `data:${mime};base64,${b64}`
}

function loadingTab(
  id: string,
  folderId: number | null,
  kind: FileWorkspaceTabKind,
  title: string,
  description: string | null,
  path: string | null,
  language: string
): FileWorkspaceTab {
  return {
    id,
    kind,
    folderId,
    title,
    description,
    path,
    language,
    content: "",
    loading: true,
    savedContent: "",
    isDirty: false,
    etag: null,
    mtimeMs: null,
    readonly: true,
    lineEnding: "none",
    saveState: "idle",
    saveError: null,
  }
}

type LoadDecision = { kind: "skip" } | { kind: "fetch"; gen: number }

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(timeoutMessage))
    }, timeoutMs)
  })

  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

interface WorkspaceProviderProps {
  children: ReactNode
}

export function WorkspaceProvider({ children }: WorkspaceProviderProps) {
  const t = useTranslations("Folder.workspaceContext")
  const { activeFolder } = useActiveFolder()
  // Reactive: `useOpenFileTabsWatch` re-derives its per-root FS subscriptions
  // when the registered-folder set changes. Low-frequency (open/close folder).
  const allFolders = useAppWorkspaceStore((s) => s.allFolders)
  const folderPath = activeFolder?.path
  const [activePane, setActivePaneState] =
    useState<WorkspacePane>("conversation")
  const [fileTabs, setFileTabs] = useState<FileWorkspaceTab[]>([])
  const [fileScopes, setFileScopes] = useState<FileScopes>({})
  const [pendingFileReveal, setPendingFileReveal] = useState<{
    requestId: number
    path: string
    line: number
  } | null>(null)
  const [previewFileTabIds, setPreviewFileTabIds] = useState<Set<string>>(
    new Set()
  )
  // Which conversation tab the file column currently belongs to. `null` is
  // the window sentinel (no conversation tab focused).
  const activeConversationTabId = useTabStore((s) => s.activeTabId)
  const fileTabsRef = useRef<FileWorkspaceTab[]>([])
  const fileScopesRef = useRef<FileScopes>({})
  // Office auto-preview's window-lifetime memory: a path shown once (and
  // possibly closed since) is never auto-opened again in this window, across
  // folder changes, effect re-subscriptions and later agent turns.
  const autoOpenedOfficePathsRef = useRef(new Set<string>())
  // Latest-state mirrors for the stable action callbacks. Actions live in a
  // context value that must NOT change identity when tabs/folder change, so
  // they read these refs instead of capturing render-scoped state. The refs
  // are synced in effects (post-commit), giving the same staleness window a
  // recreated closure would have had — never fresher, never older.
  const activeFileTabIdRef = useRef<string | null>(null)
  const activeFolderRef = useRef<{ id: number; path: string } | null>(null)
  const fileRevealRequestIdRef = useRef(0)
  // tabId -> generation of its current in-flight fetch. Serves two roles:
  //   (a) Dedup: `has(tabId)` collapses rapid re-clicks within one event
  //       loop turn (where fileTabsRef.current is still pre-render-stale).
  //   (b) Staleness check: each fetch captures the generation it was
  //       started with and only commits state on resolve if it still
  //       matches — preventing an orphaned fetch (after close+reopen, or
  //       a superseding refresh) from clobbering the tab.
  const inFlightLoadsRef = useRef<Map<string, number>>(new Map())
  const nextLoadGenRef = useRef(0)
  // Most-recently-active tab ids, most recent first. Drives the memory
  // guardrail's least-recently-active eviction order.
  const tabRecencyRef = useRef<string[]>([])
  useEffect(() => {
    fileTabsRef.current = fileTabs
    // Office auto-preview: a document that has been open in this window —
    // however it was opened — counts as seen, so once the user closes it an
    // agent writing it again never brings it back.
    for (const tab of fileTabs) {
      if (tab.kind === "file" && tab.path && isOfficePreviewable(tab.path)) {
        autoOpenedOfficePathsRef.current.add(normalizeAbsPath(tab.path))
      }
    }
  }, [fileTabs])

  useEffect(() => {
    fileScopesRef.current = fileScopes
  }, [fileScopes])

  useEffect(() => {
    activeFolderRef.current = activeFolder
      ? { id: activeFolder.id, path: activeFolder.path }
      : null
  }, [activeFolder])

  // Resolve the folder an opener should target: an explicitly requested
  // folder wins; otherwise the active folder. Returns null when neither
  // resolves (no folder open, or the requested folder was removed).
  const resolveTargetFolder = useCallback(
    (explicitFolderId?: number): { id: number; path: string } | null => {
      if (explicitFolderId != null) {
        const folder = useAppWorkspaceStore
          .getState()
          .getFolder(explicitFolderId)
        return folder ? { id: folder.id, path: folder.path } : null
      }
      return activeFolderRef.current
    },
    []
  )

  // Resolve an opener input into the canonical absolute path that is the
  // tab's identity. Absolute and `~/` inputs need no folder at all;
  // relative inputs are joined onto `folderId` (or the active folder) —
  // that is the ONLY role a folder plays in opening a file.
  const resolveOpenAbsolutePath = useCallback(
    async (rawPath: string, baseFolderId?: number): Promise<string | null> => {
      const input = isHomeRelativePath(rawPath)
        ? await expandHomePath(rawPath)
        : rawPath
      if (isAbsoluteFilePath(input)) {
        const abs = normalizeAbsPath(input)
        // Re-root through the owning registered folder when there is one:
        // on case-insensitive filesystems an agent may echo the root with
        // different casing (c:/repo vs C:/Repo), and watch events join the
        // FOLDER's stored casing — canonicalizing here collapses those
        // aliases into the one identity the watcher reproduces.
        const owning = findOwningFolder(
          abs,
          useAppWorkspaceStore.getState().allFolders
        )
        return owning ? joinRootRel(owning.rootPath, owning.relPath) : abs
      }
      const base = resolveTargetFolder(baseFolderId)
      if (!base) return null
      return joinRootRel(base.path, normalizePath(input))
    },
    [resolveTargetFolder]
  )

  // Git gutter base for the file at absPath, derived from its owning
  // registered folder at fetch time. Files outside every registered folder
  // get no git context — the parent directory may sit inside some unrelated
  // repo (a dotfiles repo in $HOME), and spawning git there would paint
  // misleading gutters.
  const fetchGitBase = useCallback(
    async (absPath: string): Promise<string | undefined> => {
      const owning = findOwningFolder(
        absPath,
        useAppWorkspaceStore.getState().allFolders
      )
      if (!owning) return undefined
      const tracked = await gitIsTracked(owning.rootPath, owning.relPath).catch(
        () => false
      )
      if (!tracked) return undefined
      return gitShowFile(owning.rootPath, owning.relPath).catch(() => "")
    },
    []
  )

  const patchFileScopes = useCallback(
    (updater: (prev: FileScopes) => FileScopes): FileScopes => {
      const prev = fileScopesRef.current
      const next = updater(prev)
      if (next === prev) return prev
      fileScopesRef.current = next
      setFileScopes(next)
      return next
    },
    []
  )

  const fileScopeKey = activeConversationTabId ?? WINDOW_FILE_SCOPE
  const currentFileScope = fileScopes[fileScopeKey] ?? EMPTY_FILE_SCOPE
  const visibleFileTabs = useMemo(() => {
    if (currentFileScope.tabIds.length === 0) return EMPTY_FILE_TABS
    const byId = new Map(fileTabs.map((tab) => [tab.id, tab]))
    const next: FileWorkspaceTab[] = []
    for (const id of currentFileScope.tabIds) {
      const tab = byId.get(id)
      if (tab) next.push(tab)
    }
    return next.length === 0 ? EMPTY_FILE_TABS : next
  }, [fileTabs, currentFileScope.tabIds])
  const activeFileTabId =
    currentFileScope.activeFileTabId != null &&
    visibleFileTabs.some((tab) => tab.id === currentFileScope.activeFileTabId)
      ? currentFileScope.activeFileTabId
      : (visibleFileTabs[0]?.id ?? null)

  useEffect(() => {
    activeFileTabIdRef.current = activeFileTabId
  }, [activeFileTabId])

  const mode: WorkspaceMode =
    visibleFileTabs.length > 0 ? "fusion" : "conversation"
  const effectiveFilesMaximized =
    mode === "fusion" && currentFileScope.filesMaximized

  // Drop membership for conversation tabs that no longer exist.
  useEffect(() => {
    return useTabStore.subscribe((state, prevState) => {
      if (state.rawTabs === prevState.rawTabs) return
      const openIds = new Set(state.rawTabs.map((tab) => tab.id))
      const scopes = fileScopesRef.current
      let nextScopes: FileScopes | null = null
      for (const key of Object.keys(scopes)) {
        if (key === WINDOW_FILE_SCOPE) continue
        if (openIds.has(key)) continue
        if (!nextScopes) nextScopes = { ...scopes }
        delete nextScopes[key]
      }
      if (!nextScopes) return

      const referenced = referencedFileTabIds(nextScopes)
      const cleanOrphans: string[] = []
      for (const tab of fileTabsRef.current) {
        if (referenced.has(tab.id)) continue
        cleanOrphans.push(tab.id)
      }

      fileScopesRef.current = nextScopes
      setFileScopes(nextScopes)

      if (cleanOrphans.length === 0) return
      const drop = new Set(cleanOrphans)
      setFileTabs((prev) => {
        const next = prev.filter((tab) => {
          if (!drop.has(tab.id)) return true
          const closed = snapshotFileTab(tab)
          if (closed) pushClosedTab(closed)
          inFlightLoadsRef.current.delete(tab.id)
          return false
        })
        return next.length === prev.length ? prev : next
      })
      setPreviewFileTabIds((prev) => {
        let changed = false
        const updated = new Set(prev)
        for (const id of drop) {
          if (updated.delete(id)) changed = true
        }
        return changed ? updated : prev
      })
    })
  }, [])

  const toggleFilesMaximized = useCallback(() => {
    patchFileScopes((prev) => {
      const key = currentFileScopeKey()
      const scope = prev[key]
      if (!scope || scope.tabIds.length === 0) return prev
      return {
        ...prev,
        [key]: { ...scope, filesMaximized: !scope.filesMaximized },
      }
    })
  }, [patchFileScopes])

  const setActivePane = useCallback((nextPane: WorkspacePane) => {
    setActivePaneState((prev) => (prev === nextPane ? prev : nextPane))
  }, [])

  const activateConversationPane = useCallback(() => {
    setActivePaneState((prev) =>
      prev === "conversation" ? prev : "conversation"
    )
    // Releasing the files overlay so a session opened from the sidebar (or any
    // other path that activates the conversation pane) becomes visible instead
    // of staying hidden behind a maximized files pane.
    patchFileScopes((prev) => {
      const key = currentFileScopeKey()
      const scope = prev[key]
      if (!scope?.filesMaximized) return prev
      return { ...prev, [key]: { ...scope, filesMaximized: false } }
    })
  }, [patchFileScopes])

  const activateFilePane = useCallback(() => {
    setActivePaneState((prev) => (prev === "files" ? prev : "files"))
  }, [])

  // NOTE: there is deliberately NO folder-removal cleanup for file tabs.
  // A file tab is identified by its absolute path — removing a workspace
  // folder does not delete the files, so its tabs stay open and simply
  // degrade to unwatched (activation-time freshness + save pre-verify).
  // Git-scoped diff tabs keep their folderId but are snapshots; a gone
  // folder surfaces as a load error on the next refresh, not a wipe.

  // Attach (or focus) a buffer on the active conversation's file column.
  const activateTab = useCallback(
    (tabId: string) => {
      patchFileScopes((prev) =>
        attachFileTabToScope(prev, currentFileScopeKey(), tabId)
      )
      activateFilePane()
    },
    [activateFilePane, patchFileScopes]
  )

  // Insert a freshly created (loading, empty) tab. Caller has verified no tab
  // with this id exists. If a race introduced one, leave it alone.
  const seedLoadingTab = useCallback(
    (nextTab: FileWorkspaceTab) => {
      setFileTabs((prev) => {
        if (prev.some((tab) => tab.id === nextTab.id)) return prev
        return [...prev, nextTab]
      })
      patchFileScopes((prev) =>
        attachFileTabToScope(prev, currentFileScopeKey(), nextTab.id)
      )
      activateFilePane()
      // Open HTML/Markdown file tabs in the rendered preview by default rather
      // than the source editor. Only runs on first seed: reloads go through
      // markTabRefreshing (never here), so if the user later switches to the
      // source view it survives an external change. Restricted to real file
      // tabs — diffs never enter preview, and .vue/.svelte (language "html"
      // but not isHtmlPreviewable) stay on source.
      if (
        nextTab.kind === "file" &&
        (nextTab.language === "markdown" || isHtmlPreviewable(nextTab.path))
      ) {
        setPreviewFileTabIds((prev) => {
          if (prev.has(nextTab.id)) return prev
          const next = new Set(prev)
          next.add(nextTab.id)
          return next
        })
      }
    },
    [activateFilePane, patchFileScopes]
  )

  // Mark an existing tab as refreshing. Preserves content / originalContent /
  // modifiedContent / gitBaseContent / savedContent / etag / mtimeMs /
  // isDirty / readonly / lineEnding. Clears any prior error state.
  const markTabRefreshing = useCallback((tabId: string) => {
    setFileTabs((prev) =>
      prev.map((tab) =>
        tab.id === tabId
          ? {
              ...tab,
              loading: true,
              saveState: "idle",
              saveError: null,
            }
          : tab
      )
    )
  }, [])

  // Reset an errored tab to a clean cold-load state. The previous error
  // message is currently stored in `content`; clear it so the next load
  // re-enters the placeholder branch instead of flashing the error string.
  const markErrorRetry = useCallback(
    (tabId: string, kind: FileWorkspaceTabKind) => {
      setFileTabs((prev) =>
        prev.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                loading: true,
                content: "",
                originalContent:
                  kind === "rich-diff" ? undefined : tab.originalContent,
                modifiedContent:
                  kind === "rich-diff" ? undefined : tab.modifiedContent,
                saveState: "idle",
                saveError: null,
              }
            : tab
        )
      )
    },
    []
  )

  // Replace an entire tab atomically. Used for synchronous content sources
  // (session diffs) where the caller already holds
  // the final content.
  const replaceTabContent = useCallback(
    (nextTab: FileWorkspaceTab) => {
      setFileTabs((prev) => {
        const idx = prev.findIndex((tab) => tab.id === nextTab.id)
        if (idx < 0) return [...prev, nextTab]
        const updated = [...prev]
        updated[idx] = nextTab
        return updated
      })
      patchFileScopes((prev) =>
        attachFileTabToScope(prev, currentFileScopeKey(), nextTab.id)
      )
      activateFilePane()
    },
    [activateFilePane, patchFileScopes]
  )

  // Orchestrates the "I want to start (or restart) a load for this tab" flow.
  // Encapsulates: cache short-circuit, in-flight dedup, error retry, forced
  // refresh, and cold-load creation. Returns whether the caller should
  // proceed with its fetch.
  const beginFetchGeneration = useCallback((tabId: string): number => {
    nextLoadGenRef.current += 1
    const gen = nextLoadGenRef.current
    inFlightLoadsRef.current.set(tabId, gen)
    return gen
  }, [])

  const decideLoad = useCallback(
    (seed: FileWorkspaceTab, reload: boolean): LoadDecision => {
      // Dedup synchronously. inFlightLoadsRef is updated immediately on
      // generation start, so rapid re-clicks within a single event loop
      // turn collapse here — unlike fileTabsRef.current, which only
      // reflects state after React flushes a render.
      if (inFlightLoadsRef.current.has(seed.id)) {
        activateTab(seed.id)
        return { kind: "skip" }
      }

      const existing = fileTabsRef.current.find((t) => t.id === seed.id)
      if (!existing) {
        // "reload" means "refresh an existing tab". If the tab is gone —
        // e.g. the user closed it while a watcher-driven reload was in
        // flight — do not resurrect it as a phantom tab.
        if (reload) return { kind: "skip" }
        seedLoadingTab(seed)
        return { kind: "fetch", gen: beginFetchGeneration(seed.id) }
      }

      activateTab(existing.id)

      if (existing.saveState === "error") {
        markErrorRetry(existing.id, existing.kind)
        return { kind: "fetch", gen: beginFetchGeneration(seed.id) }
      }

      // Stale clean tab — the watcher saw an external change while we were
      // inactive. Promote to reload now so the user never sees stale bytes.
      const stalePromotesReload =
        existing.kind === "file" && existing.stale === true

      if (!reload && !stalePromotesReload) {
        // Cache hit — nothing to do.
        return { kind: "skip" }
      }

      markTabRefreshing(existing.id)
      return { kind: "fetch", gen: beginFetchGeneration(seed.id) }
    },
    [
      activateTab,
      beginFetchGeneration,
      markErrorRetry,
      markTabRefreshing,
      seedLoadingTab,
    ]
  )

  // Variant of decideLoad for diff tabs: content is inherently volatile
  // (git state changes), so we always refetch — but non-destructively.
  const beginDiffLoad = useCallback(
    (seed: FileWorkspaceTab): { skip: true } | { skip: false; gen: number } => {
      if (inFlightLoadsRef.current.has(seed.id)) {
        activateTab(seed.id)
        return { skip: true }
      }

      const existing = fileTabsRef.current.find((t) => t.id === seed.id)
      if (!existing) {
        seedLoadingTab(seed)
        return { skip: false, gen: beginFetchGeneration(seed.id) }
      }

      activateTab(seed.id)
      if (existing.saveState === "error") {
        markErrorRetry(seed.id, seed.kind)
      } else {
        markTabRefreshing(seed.id)
      }
      return { skip: false, gen: beginFetchGeneration(seed.id) }
    },
    [
      activateTab,
      beginFetchGeneration,
      markErrorRetry,
      markTabRefreshing,
      seedLoadingTab,
    ]
  )

  // Called from every fetch's resolve/error path. Returns true iff this
  // particular fetch is still the canonical in-flight load for the tab —
  // i.e. the user hasn't closed the tab, switched folders, or started a
  // newer fetch in the meantime. Also performs the cleanup atomically.
  const settleFetch = useCallback((tabId: string, gen: number): boolean => {
    if (inFlightLoadsRef.current.get(tabId) !== gen) return false
    inFlightLoadsRef.current.delete(tabId)
    return true
  }, [])

  const resolveTab = useCallback(
    (tabId: string, content: string, loading = false) => {
      setFileTabs((prev) =>
        prev.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                content,
                loading,
              }
            : tab
        )
      )
    },
    []
  )

  const rejectTab = useCallback(
    (tabId: string, errorMessage: string) => {
      resolveTab(
        tabId,
        t("unableLoadContent", { message: errorMessage }),
        false
      )
      setFileTabs((prev) =>
        prev.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                saveState: "error",
                saveError: errorMessage,
              }
            : tab
        )
      )
    },
    [resolveTab, t]
  )

  const resolveRichDiffTab = useCallback(
    (
      tabId: string,
      originalContent: string,
      modifiedContent: string,
      loading = false
    ) => {
      setFileTabs((prev) =>
        prev.map((tab) =>
          tab.id === tabId
            ? { ...tab, originalContent, modifiedContent, content: "", loading }
            : tab
        )
      )
    },
    []
  )

  const resolveImageDiffTab = useCallback(
    (tabId: string, imageDiff: ImageDiffSides) => {
      setFileTabs((prev) =>
        prev.map((tab) =>
          tab.id === tabId
            ? { ...tab, imageDiff, content: "", loading: false }
            : tab
        )
      )
    },
    []
  )

  const consumePendingFileReveal = useCallback((requestId: number) => {
    setPendingFileReveal((prev) =>
      prev && prev.requestId === requestId ? null : prev
    )
  }, [])

  // Background reload: refresh an open tab's content without changing
  // activeFileTabId or activating the file pane. Used by the workspace
  // watcher when an external change touches a clean tab the user isn't
  // currently looking at — VS Code / IntelliJ silently absorb such changes
  // so the next activation sees the latest bytes.
  const reloadOpenFileBackground = useCallback(
    async (rawPath: string) => {
      const absPath = normalizeAbsPath(rawPath)
      const io = splitAbsPath(absPath)
      if (!io) return
      const tabId = buildFileTabId({ kind: "file", path: absPath })
      const existing = fileTabsRef.current.find((t) => t.id === tabId)
      if (!existing || existing.kind !== "file") return
      if (existing.language === "artifact") return
      if (inFlightLoadsRef.current.has(tabId)) return

      const binary = binaryPreviewKind(absPath)

      markTabRefreshing(tabId)
      const gen = beginFetchGeneration(tabId)

      try {
        if (binary) {
          const dataUrl = await withTimeout(
            readBinaryPreview(absPath, binary),
            15_000,
            t("previewRequestTimedOut")
          )
          if (!settleFetch(tabId, gen)) return
          setFileTabs((prev) =>
            prev.map((tab) =>
              tab.id === tabId
                ? {
                    ...tab,
                    content: dataUrl,
                    readonly: true,
                    loading: false,
                    saveState: "idle",
                    saveError: null,
                    stale: false,
                  }
                : tab
            )
          )
          return
        }

        const [result, gitBaseContent] = await withTimeout(
          Promise.all([
            readFileForEdit(io.rootPath, io.ioPath),
            fetchGitBase(absPath),
          ]),
          15_000,
          t("previewRequestTimedOut")
        )
        if (!settleFetch(tabId, gen)) return
        setFileTabs((prev) =>
          prev.map((tab) =>
            tab.id === tabId
              ? {
                  ...tab,
                  content: result.content,
                  gitBaseContent: dedupeGitBase(result.content, gitBaseContent),
                  savedContent: result.content,
                  isDirty: false,
                  etag: result.etag,
                  mtimeMs: result.mtime_ms,
                  readonly: true,
                  lineEnding: result.line_ending,
                  saveState: "idle",
                  saveError: null,
                  loading: false,
                  stale: false,
                }
              : tab
          )
        )
      } catch (error) {
        if (!settleFetch(tabId, gen)) return
        rejectTab(tabId, toErrorMessage(error))
      }
    },
    [
      beginFetchGeneration,
      fetchGitBase,
      markTabRefreshing,
      rejectTab,
      settleFetch,
      t,
    ]
  )

  // Invalidate the preview until its next activation.
  const markTabsStale = useCallback((rawPath: string) => {
    const tabId = buildFileTabId({
      kind: "file",
      path: normalizeAbsPath(rawPath),
    })
    setFileTabs((prev) => {
      const idx = prev.findIndex((tab) => tab.id === tabId)
      if (idx < 0) return prev
      const tab = prev[idx]
      if (tab.stale === true) return prev
      const updated = [...prev]
      updated[idx] = { ...tab, stale: true }
      return updated
    })
  }, [])

  // Batch variant for the watcher's lazy background pass: N affected
  // background tabs cost ONE setState and zero disk reads. Patches ONLY
  // the `stale` flag.
  const markTabsStaleBatch = useCallback((rawPaths: string[]) => {
    if (rawPaths.length === 0) return
    const tabIds = new Set(
      rawPaths.map((rawPath) =>
        buildFileTabId({ kind: "file", path: normalizeAbsPath(rawPath) })
      )
    )
    setFileTabs((prev) => {
      let changed = false
      const next = prev.map((tab) => {
        if (!tabIds.has(tab.id) || tab.kind !== "file") return tab
        if (tab.stale === true) return tab
        changed = true
        return { ...tab, stale: true }
      })
      return changed ? next : prev
    })
  }, [])

  // Write a prefetched FileEditContent into the matching tab. The change-
  // detection watcher uses this after its resolver has already read the
  // latest disk content — without this we would re-read every file twice
  // per workspace event (resolver + reload).
  //
  // Concurrency contract: the in-flight marker is bumped to invalidate any
  // concurrent openFilePreview's pending settle (so an older read cannot
  // overwrite our newer payload) and is then settled IMMEDIATELY after the
  // synchronous content write. The slow, cosmetic git-base refresh runs
  // out-of-band — it does NOT extend the in-flight marker's lifetime —
  // so a stuck git invocation cannot block a subsequent user-initiated
  // reload via the openFilePreview dedup path.
  const applyExternalReload = useCallback(
    async (rawPath: string, fetched: FileEditContent) => {
      const absPath = normalizeAbsPath(rawPath)
      const tabId = buildFileTabId({ kind: "file", path: absPath })
      const existing = fileTabsRef.current.find((t) => t.id === tabId)
      if (!existing || existing.kind !== "file") return

      const gen = beginFetchGeneration(tabId)
      const fetchedEtag = fetched.etag

      setFileTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== tabId || tab.kind !== "file") return tab
          return {
            ...tab,
            content: fetched.content,
            savedContent: fetched.content,
            isDirty: false,
            etag: fetched.etag,
            mtimeMs: fetched.mtime_ms,
            readonly: true,
            lineEnding: fetched.line_ending,
            loading: false,
            stale: false,
            saveState: "idle",
            saveError: null,
          }
        })
      )

      // Release the in-flight marker NOW. Two-stage invalidation: the
      // beginFetchGeneration above already poisoned any concurrent
      // openFilePreview fetch (its settleFetch will fail), so clearing
      // here cannot resurrect an in-flight overwrite. The cosmetic git
      // base refresh below is decoupled — slow git must not block user
      // reload dedup. (Each call's settle is mutually exclusive: the
      // last applyExternalReload's gen wins, prior gens are stale.)
      settleFetch(tabId, gen)

      // Fire-and-forget git base refresh, etag-gated.
      //
      // The captured fetchedEtag doubles as a staleness token: if our
      // atomic write above succeeded, the tab now carries fetchedEtag;
      // if a later applyExternalReload /
      // openFilePreview reload / close+reopen changed the tab, the tab
      // carries a different etag. The final write checks tab.etag ===
      // fetchedEtag inside the updater so a stale fetch can never paint
      // gitter decorations onto a tab whose content has moved on. No
      // separate generation token needed — etag is the natural fingerprint.
      void (async () => {
        try {
          const gitBaseContent = await withTimeout(
            fetchGitBase(absPath),
            15_000,
            t("previewRequestTimedOut")
          )
          setFileTabs((prev) =>
            prev.map((tab) => {
              if (tab.id !== tabId || tab.kind !== "file") return tab
              if (tab.etag !== fetchedEtag) return tab
              return {
                ...tab,
                gitBaseContent: dedupeGitBase(tab.content, gitBaseContent),
              }
            })
          )
        } catch {
          // Timeout or unexpected failure: leave existing gitBaseContent.
        }
      })()
    },
    [beginFetchGeneration, fetchGitBase, settleFetch, t]
  )

  // Mark a clean open tab as load-failed. Used by the change-detection
  // watcher when a readFileForEdit on a changed path fails (most commonly
  // external delete).
  const rejectFileTab = useCallback(
    (rawPath: string, errorMessage: string) => {
      const tabId = buildFileTabId({
        kind: "file",
        path: normalizeAbsPath(rawPath),
      })
      const existing = fileTabsRef.current.find((t) => t.id === tabId)
      if (!existing || existing.kind !== "file") return

      // Bump generation so any concurrent fetch's settle is invalidated
      // and cannot overwrite the error message we are about to write.
      const gen = beginFetchGeneration(tabId)
      setFileTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== tabId || tab.kind !== "file") return tab
          return {
            ...tab,
            content: t("unableLoadContent", { message: errorMessage }),
            loading: false,
            stale: false,
            saveState: "error",
            saveError: errorMessage,
          }
        })
      )
      settleFetch(tabId, gen)
    },
    [beginFetchGeneration, settleFetch, t]
  )

  const openFilePreview = useCallback(
    async (
      rawPath: string,
      options?: { line?: number; reload?: boolean; folderId?: number }
    ) => {
      const absPath = await resolveOpenAbsolutePath(rawPath, options?.folderId)
      if (!absPath) return null
      // A binary artifact — an installer, app bundle, archive, or media file
      // the in-app preview cannot render — is handed to the OS default
      // application instead (the "double-click it in the file manager"
      // outcome: a .dmg mounts, an .app launches). This is the choke point
      // every open entry shares (file tree, git panels, search results,
      // breadcrumbs, transcript badges), so each of them routes artifacts
      // uniformly. Web/remote mode uses the media player or download fallback.
      if (shouldOpenWithSystemApp(absPath) && isLocalDesktop()) {
        try {
          await openPath(absPath)
        } catch (error) {
          toast.error(t("openArtifactFailed"), {
            description: toErrorMessage(error),
          })
        }
        return absPath
      }
      const io = splitAbsPath(absPath)
      if (!io) return null
      // The load runs in an inner closure purely so every early `return`
      // below stays a plain "stop here" — the resolved absolute path is the
      // caller's answer either way, and surfaces that mirror the tab
      // elsewhere (the transcript's file viewer drawer) need it to find the
      // tab this call created.
      await (async () => {
        const requestedLine =
          typeof options?.line === "number" && Number.isFinite(options.line)
            ? Math.max(1, Math.floor(options.line))
            : null
        if (requestedLine) {
          fileRevealRequestIdRef.current += 1
          setPendingFileReveal({
            requestId: fileRevealRequestIdRef.current,
            path: absPath,
            line: requestedLine,
          })
        } else {
          setPendingFileReveal(null)
        }
        const tabId = buildFileTabId({ kind: "file", path: absPath })
        const binary = binaryPreviewKind(absPath)
        const artifact = shouldOpenWithSystemApp(absPath)
        const office = !binary && isOfficePreviewable(absPath)
        const seed = loadingTab(
          tabId,
          null,
          "file",
          fileName(absPath),
          absPath,
          absPath,
          binary ??
            (artifact
              ? "artifact"
              : office
                ? "office"
                : languageFromPath(absPath))
        )

        const decision = decideLoad(seed, options?.reload ?? false)
        if (decision.kind === "skip") return
        const { gen } = decision

        try {
          // Office files (.docx/.xlsx/.pptx) are binary OpenXML — never read as
          // text. The OfficePreview component renders them via the OfficeCLI
          // backend on its own, so just settle the tab as a ready preview shell.
          if (office || artifact) {
            if (!settleFetch(tabId, gen)) return
            setFileTabs((prev) =>
              prev.map((tab) =>
                tab.id === tabId
                  ? {
                      ...tab,
                      content: "",
                      readonly: true,
                      loading: false,
                      saveState: "idle",
                      saveError: null,
                      stale: false,
                    }
                  : tab
              )
            )
            return
          }

          if (binary) {
            const dataUrl = await withTimeout(
              readBinaryPreview(absPath, binary),
              15_000,
              t("previewRequestTimedOut")
            )
            if (!settleFetch(tabId, gen)) return
            setFileTabs((prev) =>
              prev.map((tab) =>
                tab.id === tabId
                  ? {
                      ...tab,
                      content: dataUrl,
                      readonly: true,
                      loading: false,
                      saveState: "idle",
                      saveError: null,
                      stale: false,
                    }
                  : tab
              )
            )
            return
          }

          const [result, gitBaseContent] = await withTimeout(
            Promise.all([
              readFileForEdit(io.rootPath, io.ioPath),
              fetchGitBase(absPath),
            ]),
            15_000,
            t("previewRequestTimedOut")
          )
          if (!settleFetch(tabId, gen)) return
          setFileTabs((prev) =>
            prev.map((tab) =>
              tab.id === tabId
                ? {
                    ...tab,
                    content: result.content,
                    gitBaseContent: dedupeGitBase(
                      result.content,
                      gitBaseContent
                    ),
                    savedContent: result.content,
                    isDirty: false,
                    etag: result.etag,
                    mtimeMs: result.mtime_ms,
                    readonly: true,
                    lineEnding: result.line_ending,
                    saveState: "idle",
                    saveError: null,
                    loading: false,
                    stale: false,
                  }
                : tab
            )
          )
        } catch (error) {
          if (!settleFetch(tabId, gen)) return
          if (requestedLine) {
            setPendingFileReveal((prev) =>
              prev && prev.path === absPath ? null : prev
            )
          }
          rejectTab(tabId, toErrorMessage(error))
        }
      })()
      return absPath
    },
    [
      decideLoad,
      fetchGitBase,
      rejectTab,
      resolveOpenAbsolutePath,
      settleFetch,
      t,
    ]
  )

  // Auto-surface the Office documents (.docx/.xlsx/.pptx) an agent writes
  // through its tools. The backend keeps, per running turn, the paths that
  // turn's tool calls name and confirms them by file time once a call settles
  // (`src-tauri/src/agent_turn_files`); confirmed paths arrive here on
  // `folder://agent-turn-files`. Nothing else opens a preview: workspace
  // watcher events — sync clients, antivirus, a branch switch, another program
  // touching documents — never reach this path.
  //
  // `autoOpenedOfficePathsRef` lives as long as this window: once a document
  // has been shown here (auto-opened, or already open by hand), closing it
  // keeps it closed for the rest of the window's life — across folder
  // switches and later turns that write it again.
  const officeAutoPreview = useOfficeAutoPreview()
  useEffect(() => {
    if (!folderPath || !officeAutoPreview) return
    const autoOpened = autoOpenedOfficePathsRef.current
    const root = normalizeAbsPath(folderPath)
    const rootPrefix = root.endsWith("/") ? root : `${root}/`
    let cancelled = false
    let unlisten: (() => void) | null = null
    void subscribe<AgentTurnFilesEvent>(AGENT_TURN_FILES_EVENT, (event) => {
      if (cancelled) return
      for (const raw of event?.paths ?? []) {
        const abs = normalizeAbsPath(raw)
        // Another folder's document: that window's business.
        if (!isPathUnderRoot(abs, root)) continue
        const rel = abs.slice(rootPrefix.length)
        if (!isOfficePreviewable(rel)) continue
        // Dot-prefixed paths are hidden/machine-owned (editor lock files,
        // anything under `.git`/`.tmp`), and Office/WPS owner files
        // (`~$report.docx`) carry a real office extension — neither is a
        // document the agent meant to show. Hidden-ness is judged inside the
        // folder only, so a workspace that itself lives under a dot-directory
        // still previews.
        if (isHiddenPath(rel) || isOfficeOwnerFile(rel)) continue
        if (autoOpened.has(abs)) continue
        // Counts as a sighting even when the tab is already open (say the
        // user opened it by hand): this feature surfaces documents the user
        // has not seen, so closing it must not make it a fresh auto-open.
        autoOpened.add(abs)
        if (
          fileTabsRef.current.some(
            (tab) => tab.kind === "file" && tab.path === abs
          )
        ) {
          continue
        }
        void openFilePreview(abs)
      }
    })
      .then((stop) => {
        if (cancelled) stop()
        else unlisten = stop
      })
      .catch(() => {
        // No event channel (transport down): nothing to auto-open.
      })
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [folderPath, officeAutoPreview, openFilePreview])

  // The image counterpart of the three rich-diff loaders below: a binary image
  // has no text sides to fetch (`git show` refuses it outright), so both sides
  // come back as bytes and land on the tab as an `imageDiff` instead.
  const loadImageRichDiff = useCallback(
    async (args: {
      tabId: string
      gen: number
      folderPath: string
      file: string
      original: ImageDiffSource
      modified: ImageDiffSource
      timeoutMessage: string
    }) => {
      try {
        const sides = await withTimeout(
          loadImageDiffSides(
            args.folderPath,
            args.file,
            args.original,
            args.modified
          ),
          20_000,
          args.timeoutMessage
        )
        if (settleFetch(args.tabId, args.gen)) {
          resolveImageDiffTab(args.tabId, sides)
        }
      } catch (error) {
        if (settleFetch(args.tabId, args.gen)) {
          rejectTab(args.tabId, toErrorMessage(error))
        }
      }
    },
    [rejectTab, resolveImageDiffTab, settleFetch]
  )

  const openWorkingTreeDiff = useCallback(
    async (
      rawPath?: string,
      options?: {
        mode?: "auto" | "unified" | "overview"
        folderId?: number
      }
    ) => {
      const target = resolveTargetFolder(options?.folderId)
      if (!target) return
      const folderPath = target.path

      if (!rawPath) {
        const tabId = buildFileTabId({
          kind: "diff-working-all",
          folderId: target.id,
        })
        const title = t("diffTitleWorkspace")
        const description = t("diffDescriptionWorkingTree")
        const seed = loadingTab(
          tabId,
          target.id,
          "diff",
          title,
          description,
          null,
          "diff"
        )
        const decision = beginDiffLoad(seed)
        if (decision.skip) return
        const { gen } = decision
        try {
          const result = await withTimeout(
            gitDiff(folderPath),
            20_000,
            t("diffRequestTimedOut")
          )
          if (settleFetch(tabId, gen))
            resolveTab(tabId, result || t("noChanges"), false)
        } catch (error) {
          if (settleFetch(tabId, gen)) rejectTab(tabId, toErrorMessage(error))
        }
        return
      }

      const path = normalizePath(rawPath)
      const mode = options?.mode ?? "auto"

      if (mode === "overview") {
        const isRoot = path === "."
        const displayPath = isRoot ? folderPath : path
        const tabId = buildFileTabId({
          kind: "diff-working-overview",
          folderId: target.id,
          path,
        })
        const title = t("diffTitleFile", {
          name: fileName(displayPath ?? path),
        })
        const description = displayPath ?? path
        const seed = loadingTab(
          tabId,
          target.id,
          "diff",
          title,
          description,
          path,
          "diff"
        )
        const decision = beginDiffLoad(seed)
        if (decision.skip) return
        const { gen } = decision
        try {
          const result = await withTimeout(
            gitDiff(folderPath, path),
            20_000,
            t("diffRequestTimedOut")
          )
          if (settleFetch(tabId, gen))
            resolveTab(tabId, result || t("noChanges"), false)
        } catch (error) {
          if (settleFetch(tabId, gen)) rejectTab(tabId, toErrorMessage(error))
        }
        return
      }

      if (mode === "unified") {
        const tabId = buildFileTabId({
          kind: "diff-working-unified",
          folderId: target.id,
          path,
        })
        const title = t("diffTitleFile", { name: fileName(path) })
        const description = path
        const seed = loadingTab(
          tabId,
          target.id,
          "diff",
          title,
          description,
          path,
          "diff"
        )
        const decision = beginDiffLoad(seed)
        if (decision.skip) return
        const { gen } = decision
        try {
          const result = await withTimeout(
            gitDiff(folderPath, path),
            20_000,
            t("diffRequestTimedOut")
          )
          if (settleFetch(tabId, gen))
            resolveTab(tabId, result || t("noChanges"), false)
        } catch (error) {
          if (settleFetch(tabId, gen)) rejectTab(tabId, toErrorMessage(error))
        }
        return
      }

      const tabId = buildFileTabId({
        kind: "diff-working",
        folderId: target.id,
        path,
      })
      const title = t("diffTitleFile", { name: fileName(path) })
      const description = path
      const isImageDiff = isBinaryImageFile(path)
      const lang = isImageDiff ? "image" : languageFromPath(path)

      const seed = loadingTab(
        tabId,
        target.id,
        "rich-diff",
        title,
        description,
        path,
        lang
      )
      const decision = beginDiffLoad(seed)
      if (decision.skip) return
      const { gen } = decision
      if (isImageDiff) {
        await loadImageRichDiff({
          tabId,
          gen,
          folderPath,
          file: path,
          // A fresh repo has an unborn HEAD: nothing came before, which is
          // an absent side rather than a failed read.
          original: { kind: "ref", ref: "HEAD", missingRefIsAbsent: true },
          modified: { kind: "worktree" },
          timeoutMessage: t("diffRequestTimedOut"),
        })
        return
      }
      try {
        const [originalContent, modifiedResult] = await withTimeout(
          Promise.all([
            gitShowFile(folderPath, path).catch(() => ""),
            readFilePreview(folderPath, path).catch(() => ({
              content: "",
              path: "",
            })),
          ]),
          20_000,
          t("diffRequestTimedOut")
        )
        if (settleFetch(tabId, gen))
          resolveRichDiffTab(tabId, originalContent, modifiedResult.content)
      } catch (error) {
        if (settleFetch(tabId, gen)) rejectTab(tabId, toErrorMessage(error))
      }
    },
    [
      beginDiffLoad,
      loadImageRichDiff,
      rejectTab,
      resolveTab,
      resolveRichDiffTab,
      resolveTargetFolder,
      settleFetch,
      t,
    ]
  )

  const openBranchDiff = useCallback(
    async (
      branch: string,
      rawPath?: string,
      options?: { mode?: "default" | "overview"; folderId?: number }
    ) => {
      const target = resolveTargetFolder(options?.folderId)
      if (!target) return
      const folderPath = target.path
      const targetBranch = branch.trim()
      if (!targetBranch) return

      const path = rawPath ? normalizePath(rawPath) : null
      const mode = options?.mode ?? "default"
      const tabId =
        mode === "overview"
          ? buildFileTabId({
              kind: "diff-branch-overview",
              folderId: target.id,
              branch: targetBranch,
              path,
            })
          : buildFileTabId({
              kind: "diff-branch",
              folderId: target.id,
              branch: targetBranch,
              path,
            })
      const title = path
        ? t("compareTitleFile", { name: fileName(path) })
        : t("compareTitleBranch", { branch: targetBranch })
      const description = path
        ? t("compareDescriptionPath", { path, branch: targetBranch })
        : t("compareDescriptionBranch", { branch: targetBranch })

      if (mode !== "overview" && path) {
        const isImageDiff = isBinaryImageFile(path)
        const lang = isImageDiff ? "image" : languageFromPath(path)
        const seed = loadingTab(
          tabId,
          target.id,
          "rich-diff",
          title,
          description,
          path,
          lang
        )
        const decision = beginDiffLoad(seed)
        if (decision.skip) return
        const { gen } = decision
        if (isImageDiff) {
          await loadImageRichDiff({
            tabId,
            gen,
            folderPath,
            file: path,
            original: { kind: "ref", ref: targetBranch },
            modified: { kind: "worktree" },
            timeoutMessage: t("branchCompareRequestTimedOut"),
          })
          return
        }
        try {
          const [originalContent, modifiedResult] = await withTimeout(
            Promise.all([
              gitShowFile(folderPath, path, targetBranch).catch(() => ""),
              readFilePreview(folderPath, path).catch(() => ({
                content: "",
                path: "",
              })),
            ]),
            20_000,
            t("branchCompareRequestTimedOut")
          )
          if (settleFetch(tabId, gen))
            resolveRichDiffTab(tabId, originalContent, modifiedResult.content)
        } catch (error) {
          if (settleFetch(tabId, gen)) rejectTab(tabId, toErrorMessage(error))
        }
        return
      }

      const seed = loadingTab(
        tabId,
        target.id,
        "diff",
        title,
        description,
        path,
        "diff"
      )
      const decision = beginDiffLoad(seed)
      if (decision.skip) return
      const { gen } = decision
      try {
        const result = await withTimeout(
          gitDiffWithBranch(folderPath, targetBranch, path ?? undefined),
          20_000,
          t("branchCompareRequestTimedOut")
        )
        if (settleFetch(tabId, gen))
          resolveTab(tabId, result || t("noChanges"), false)
      } catch (error) {
        if (settleFetch(tabId, gen)) rejectTab(tabId, toErrorMessage(error))
      }
    },
    [
      beginDiffLoad,
      loadImageRichDiff,
      rejectTab,
      resolveRichDiffTab,
      resolveTab,
      resolveTargetFolder,
      settleFetch,
      t,
    ]
  )

  const openCommitDiff = useCallback(
    async (
      commit: string,
      rawPath?: string,
      message?: string,
      options?: { folderId?: number }
    ) => {
      const target = resolveTargetFolder(options?.folderId)
      if (!target) return
      const folderPath = target.path
      const path = rawPath ? normalizePath(rawPath) : null
      const tabId = buildFileTabId({
        kind: "diff-commit",
        folderId: target.id,
        commit,
        path,
      })
      const title = path
        ? t("diffTitleCommitFile", {
            name: fileName(path),
            hash: commit.slice(0, 7),
          })
        : t("diffTitleCommit", { hash: commit.slice(0, 7) })
      const description = path
        ? t("diffDescriptionCommitPath", { path, commit })
        : message || t("diffDescriptionCommit", { commit })

      if (path) {
        const isImageDiff = isBinaryImageFile(path)
        const lang = isImageDiff ? "image" : languageFromPath(path)
        const seed = loadingTab(
          tabId,
          target.id,
          "rich-diff",
          title,
          description,
          path,
          lang
        )
        const decision = beginDiffLoad(seed)
        if (decision.skip) return
        const { gen } = decision
        if (isImageDiff) {
          await loadImageRichDiff({
            tabId,
            gen,
            folderPath,
            file: path,
            // A commit's parent fails to resolve for two reasons: it is a
            // root commit, or this is a shallow clone's boundary. Both read
            // as "nothing came before" — which is what git itself reports
            // (`git show` at a shallow boundary lists every file as added),
            // and what the text diff beside this one already assumes.
            original: {
              kind: "ref",
              ref: `${commit}~1`,
              missingRefIsAbsent: true,
            },
            modified: { kind: "ref", ref: commit },
            timeoutMessage: t("commitDiffRequestTimedOut"),
          })
          return
        }
        try {
          const [originalContent, modifiedContent] = await withTimeout(
            Promise.all([
              gitShowFile(folderPath, path, `${commit}~1`).catch(() => ""),
              gitShowFile(folderPath, path, commit).catch(() => ""),
            ]),
            20_000,
            t("commitDiffRequestTimedOut")
          )
          if (settleFetch(tabId, gen))
            resolveRichDiffTab(tabId, originalContent, modifiedContent)
        } catch (error) {
          if (settleFetch(tabId, gen)) rejectTab(tabId, toErrorMessage(error))
        }
      } else {
        const seed = loadingTab(
          tabId,
          target.id,
          "diff",
          title,
          description,
          path,
          "diff"
        )
        const decision = beginDiffLoad(seed)
        if (decision.skip) return
        const { gen } = decision
        try {
          const result = await withTimeout(
            gitShowDiff(folderPath, commit, undefined),
            20_000,
            t("commitDiffRequestTimedOut")
          )
          if (settleFetch(tabId, gen))
            resolveTab(tabId, result || t("noDiffOutput"), false)
        } catch (error) {
          if (settleFetch(tabId, gen)) rejectTab(tabId, toErrorMessage(error))
        }
      }
    },
    [
      beginDiffLoad,
      loadImageRichDiff,
      rejectTab,
      resolveTab,
      resolveRichDiffTab,
      resolveTargetFolder,
      settleFetch,
      t,
    ]
  )

  const openSessionFileDiff = useCallback(
    (
      filePath: string,
      diffContent: string,
      groupLabel: string,
      options?: { folderId?: number }
    ) => {
      const target = resolveTargetFolder(options?.folderId)
      if (!target) return
      const path = normalizePath(filePath)
      const tabId = buildFileTabId({
        kind: "diff-session",
        folderId: target.id,
        groupLabel,
        path,
      })
      const title = t("diffTitleFile", { name: fileName(path) })
      const description = `${path} · ${groupLabel}`

      const tab: FileWorkspaceTab = {
        id: tabId,
        kind: "diff",
        folderId: target.id,
        title,
        description,
        path: null,
        language: "diff",
        content: diffContent,
        loading: false,
      }

      replaceTabContent(tab)
    },
    [replaceTabContent, resolveTargetFolder, t]
  )

  const reloadFileTab = useCallback(
    async (tabId: string) => {
      const tab = fileTabsRef.current.find(
        (candidate) => candidate.id === tabId
      )
      if (!tab || tab.kind !== "file" || !tab.path) return
      const tabPath = tab.path
      const io = splitAbsPath(tabPath)
      if (!io) return

      setFileTabs((prev) =>
        prev.map((candidate) =>
          candidate.id === tabId
            ? {
                ...candidate,
                loading: true,
                saveError: null,
                saveState: "idle",
              }
            : candidate
        )
      )

      try {
        const [result, gitBaseContent] = await withTimeout(
          Promise.all([
            readFileForEdit(io.rootPath, io.ioPath),
            fetchGitBase(tabPath),
          ]),
          15_000,
          t("reloadRequestTimedOut")
        )
        setFileTabs((prev) =>
          prev.map((candidate) =>
            candidate.id === tabId
              ? {
                  ...candidate,
                  content: result.content,
                  gitBaseContent: dedupeGitBase(result.content, gitBaseContent),
                  savedContent: result.content,
                  isDirty: false,
                  etag: result.etag,
                  mtimeMs: result.mtime_ms,
                  readonly: true,
                  lineEnding: result.line_ending,
                  saveState: "idle",
                  saveError: null,
                  loading: false,
                  // A successful reload IS the reconciliation a stale flag
                  // asks for — clearing it here keeps the activation pass
                  // from immediately re-reloading the same tab.
                  stale: false,
                }
              : candidate
          )
        )
      } catch (error) {
        const message = toErrorMessage(error)
        setFileTabs((prev) =>
          prev.map((candidate) =>
            candidate.id === tabId
              ? {
                  ...candidate,
                  loading: false,
                  saveState: "error",
                  saveError: message,
                }
              : candidate
          )
        )
      }
    },
    [fetchGitBase, t]
  )

  const reloadActiveFile = useCallback(async () => {
    const activeId = activeFileTabIdRef.current
    if (!activeId) return
    await reloadFileTab(activeId)
  }, [reloadFileTab])

  const switchFileTab = useCallback(
    (tabId: string) => {
      patchFileScopes((prev) => {
        const key = currentFileScopeKey()
        const scope = prev[key]
        if (!scope || !scope.tabIds.includes(tabId)) return prev
        if (scope.activeFileTabId === tabId) return prev
        return { ...prev, [key]: { ...scope, activeFileTabId: tabId } }
      })
      activateFilePane()
    },
    [activateFilePane, patchFileScopes]
  )

  const destroyUnreferencedFileTabs = useCallback((tabIds: string[]) => {
    if (tabIds.length === 0) return
    const destroy = new Set(tabIds)
    setFileTabs((prev) => {
      const next = prev.filter((tab) => {
        if (!destroy.has(tab.id)) return true
        const closed = snapshotFileTab(tab)
        if (closed) pushClosedTab(closed)
        inFlightLoadsRef.current.delete(tab.id)
        return false
      })
      return next.length === prev.length ? prev : next
    })
    setPreviewFileTabIds((prev) => {
      let changed = false
      const updated = new Set(prev)
      for (const id of destroy) {
        if (updated.delete(id)) changed = true
      }
      return changed ? updated : prev
    })
  }, [])

  const requestFileTabClose = useCallback(
    (mode: "one" | "others" | "all", tabId?: string) => {
      const key = currentFileScopeKey()
      const scope = fileScopesRef.current[key]
      if (!scope || (tabId !== undefined && !scope.tabIds.includes(tabId)))
        return
      const targets = new Set(
        scope.tabIds.filter(
          (id) =>
            mode === "all" || (mode === "one" ? id === tabId : id !== tabId)
        )
      )
      if (!targets.size) return
      const scopes = fileScopesRef.current
      const current = scopes[key]
      if (!current || currentFileScopeKey() !== key) return
      const closing = current.tabIds.filter((id) => targets.has(id))
      if (!closing.length) return
      const destroy = new Set(
        closing.filter((id) => !fileTabReferencedOutsideScope(scopes, key, id))
      )
      const next = patchFileScopes((prev) => {
        if (mode === "one" && tabId)
          return detachFileTabFromScope(prev, key, tabId)
        const tabIds = current.tabIds.filter((id) => !targets.has(id))
        if (tabIds.length) {
          const activeFileTabId =
            tabId && tabIds.includes(tabId)
              ? tabId
              : tabIds.includes(current.activeFileTabId ?? "")
                ? current.activeFileTabId
                : tabIds[0]
          return { ...prev, [key]: { ...current, tabIds, activeFileTabId } }
        }
        const remaining = { ...prev }
        delete remaining[key]
        return remaining
      })
      destroyUnreferencedFileTabs([...destroy])
      if (!next[key]) activateConversationPane()
      else if (mode !== "one" || current.activeFileTabId === tabId)
        activateFilePane()
    },
    [
      activateConversationPane,
      activateFilePane,
      destroyUnreferencedFileTabs,
      patchFileScopes,
    ]
  )
  const closeFileTab = useCallback(
    (id: string) => requestFileTabClose("one", id),
    [requestFileTabClose]
  )
  const closeOtherFileTabs = useCallback(
    (id: string) => requestFileTabClose("others", id),
    [requestFileTabClose]
  )
  const closeAllFileTabs = useCallback(
    () => requestFileTabClose("all"),
    [requestFileTabClose]
  )

  const reorderFileTabs = useCallback(
    (tabs: FileWorkspaceTab[]) => {
      patchFileScopes((prev) => {
        const key = currentFileScopeKey()
        const scope = prev[key]
        if (!scope) return prev
        const allowed = new Set(scope.tabIds)
        const tabIds = tabs.map((tab) => tab.id).filter((id) => allowed.has(id))
        for (const id of scope.tabIds) {
          if (!tabIds.includes(id)) tabIds.push(id)
        }
        if (
          tabIds.length === scope.tabIds.length &&
          tabIds.every((id, index) => id === scope.tabIds[index])
        ) {
          return prev
        }
        return { ...prev, [key]: { ...scope, tabIds } }
      })
    },
    [patchFileScopes]
  )

  const activeFileTab = useMemo(
    () => fileTabs.find((tab) => tab.id === activeFileTabId) ?? null,
    [fileTabs, activeFileTabId]
  )

  const activeFilePath = activeFileTab?.path ?? null

  useEffect(() => {
    if (!activeFileTabId) return
    const recency = tabRecencyRef.current
    const existingIdx = recency.indexOf(activeFileTabId)
    if (existingIdx >= 0) recency.splice(existingIdx, 1)
    recency.unshift(activeFileTabId)
    // Bounded bookkeeping; anything beyond this is "long unused" anyway.
    if (recency.length > 512) recency.length = 512
  }, [activeFileTabId])

  // Memory guardrail: once hidden clean tabs retain more text than the
  // budget, drop the least-recently-active buffers (content + git base;
  // metadata/etag survive) and flag them stale — activation refetches
  // through the existing stale machinery. Loading tabs are
  // never touched. Converges in one pass: unloaded tabs hold no content,
  // so they stop being candidates.
  useEffect(() => {
    const candidates = fileTabs
      .filter(
        (tab) =>
          tab.kind === "file" &&
          tab.id !== activeFileTabId &&
          !tab.loading &&
          tab.content.length > 0
      )
      .map((tab) => ({
        id: tab.id,
        charCount:
          tab.content.length +
          (tab.gitBaseContent && tab.gitBaseContent !== tab.content
            ? tab.gitBaseContent.length
            : 0),
      }))
    if (candidates.length === 0) return
    const recencyRank = new Map(
      tabRecencyRef.current.map((id, index) => [id, index])
    )
    const toUnload = selectTabsToUnload(
      candidates,
      recencyRank,
      HIDDEN_TAB_CONTENT_BUDGET_CHARS
    )
    if (toUnload.size === 0) return

    setFileTabs((prev) =>
      prev.map((tab) => {
        if (!toUnload.has(tab.id) || tab.kind !== "file") return tab
        if (tab.loading) {
          return tab
        }
        return {
          ...tab,
          content: "",
          savedContent: "",
          gitBaseContent: undefined,
          stale: true,
        }
      })
    )
  }, [fileTabs, activeFileTabId])

  // The watcher: per-root FS stream subscriptions derived from the open
  // file tabs' absolute paths (owning registered folders only), lazy
  // background staleness, eager active-tab reconciliation, and
  // stale-on-activation. Owned here (always mounted) so detection works
  // with the aux panel closed and across all folders. Tabs outside every
  // registered folder are not live-watched; they get activation-time
  // freshness checks instead.
  useOpenFileTabsWatch({
    fileTabs,
    fileTabsRef,
    activeFileTabIdRef,
    activeFileTab,
    allFolders,
    openFilePreview,
    reloadOpenFileBackground,
    applyExternalReload,
    markTabsStaleBatch,
    rejectFileTab,
  })

  const toggleFileTabPreview = useCallback((tabId: string) => {
    setPreviewFileTabIds((prev) => {
      const next = new Set(prev)
      if (next.has(tabId)) {
        next.delete(tabId)
      } else {
        next.add(tabId)
      }
      return next
    })
  }, [])

  // Stable for the provider's lifetime: every callback reads mutable state
  // through refs or functional updaters, never through render-scoped
  // closures, so this memo's inputs only change if a callback identity
  // changes (which none do after mount).
  const actions = useMemo<WorkspaceActionsValue>(
    () => ({
      setActivePane,
      activateConversationPane,
      activateFilePane,
      switchFileTab,
      closeFileTab,
      closeOtherFileTabs,
      closeAllFileTabs,
      reorderFileTabs,
      openFilePreview,
      reloadOpenFileBackground,
      applyExternalReload,
      markTabsStale,
      rejectFileTab,
      consumePendingFileReveal,
      openWorkingTreeDiff,
      openBranchDiff,
      openCommitDiff,
      openSessionFileDiff,
      reloadActiveFile,
      toggleFileTabPreview,
      toggleFilesMaximized,
    }),
    [
      setActivePane,
      activateConversationPane,
      activateFilePane,
      switchFileTab,
      closeFileTab,
      closeOtherFileTabs,
      closeAllFileTabs,
      reorderFileTabs,
      openFilePreview,
      reloadOpenFileBackground,
      applyExternalReload,
      markTabsStale,
      rejectFileTab,
      consumePendingFileReveal,
      openWorkingTreeDiff,
      openBranchDiff,
      openCommitDiff,
      openSessionFileDiff,
      reloadActiveFile,
      toggleFileTabPreview,
      toggleFilesMaximized,
    ]
  )

  const view = useMemo<WorkspaceViewValue>(
    () => ({
      mode,
      activePane,
      filesMaximized: effectiveFilesMaximized,
    }),
    [mode, activePane, effectiveFilesMaximized]
  )

  const fileTabsValue = useMemo<WorkspaceFileTabsValue>(
    () => ({
      fileTabs: visibleFileTabs,
      activeFileTabId,
      activeFileTab,
      activeFilePath,
      previewFileTabIds,
      pendingFileReveal,
    }),
    [
      visibleFileTabs,
      activeFileTabId,
      activeFileTab,
      activeFilePath,
      previewFileTabIds,
      pendingFileReveal,
    ]
  )

  return (
    <WorkspaceActionsContext.Provider value={actions}>
      <WorkspaceViewContext.Provider value={view}>
        <WorkspaceFileTabsContext.Provider value={fileTabsValue}>
          {children}
        </WorkspaceFileTabsContext.Provider>
      </WorkspaceViewContext.Provider>
    </WorkspaceActionsContext.Provider>
  )
}

// Workspace action callbacks. Value identity is stable for the provider's
// lifetime — subscribing here never re-renders on tab/content churn.
export function useWorkspaceActions(): WorkspaceActionsValue {
  const ctx = useContext(WorkspaceActionsContext)
  if (!ctx) {
    throw new Error("useWorkspaceActions must be used within WorkspaceProvider")
  }
  return ctx
}

// Low-frequency layout state (mode / activePane / filesMaximized). Changes
// only on fusion transitions, pane switches, and maximize toggles.
export function useWorkspaceView(): WorkspaceViewValue {
  const ctx = useContext(WorkspaceViewContext)
  if (!ctx) {
    throw new Error("useWorkspaceView must be used within WorkspaceProvider")
  }
  return ctx
}

// High-frequency tab data — changes on every load and
// watcher-driven reload. Only file-pane components should subscribe.
export function useWorkspaceFileTabs(): WorkspaceFileTabsValue {
  const ctx = useContext(WorkspaceFileTabsContext)
  if (!ctx) {
    throw new Error(
      "useWorkspaceFileTabs must be used within WorkspaceProvider"
    )
  }
  return ctx
}

/**
 * Aggregate of all three workspace slices.
 *
 * @deprecated Subscribes to the high-frequency fileTabs slice, so callers
 * re-render on every watcher reload. Components on the
 * conversation render path must use `useWorkspaceActions` /
 * `useWorkspaceView` / `useWorkspaceFileTabs` instead.
 */
export function useWorkspaceContext(): WorkspaceContextValue {
  const actions = useWorkspaceActions()
  const view = useWorkspaceView()
  const fileTabs = useWorkspaceFileTabs()
  return useMemo(
    () => ({ ...actions, ...view, ...fileTabs }),
    [actions, view, fileTabs]
  )
}
