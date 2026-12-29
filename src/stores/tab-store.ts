import { useConversationRuntimeStore } from "@/stores/conversation-runtime-store"
import { retainedPaneKeys } from "@/lib/conversation-tab-retention"
import {
  capturePaneDraft,
  readPaneDraftArchive,
  writePaneDraftArchive,
  restorePaneDraftContent,
  type ArchivedPaneDraft,
} from "@/lib/pane-draft-archive"
import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { registerBackendScopedStoreReset } from "@/stores/backend-scoped-store-reset"
import { getFolderConversation } from "@/lib/api"
import { resolveDefaultAgent } from "@/lib/resolve-default-agent"
import {
  CHAT_AGENT_MEMORY_SCOPE,
  getLastSelectedAgent,
  saveLastSelectedAgent,
} from "@/lib/last-selected-agent-storage"
import { formatConversationTitle } from "@/lib/conversation-title"
import {
  firstLeafId,
  isLayoutNode,
  leafIds,
  makeGroupId,
  neighborGroupId,
  normalizeTree,
  removeGroup,
  resizeSplitAt,
  singleGroupLayout,
  splitGroup,
  type LayoutNode,
  type SplitDirection,
} from "@/lib/tab-group-layout"
import {
  loadLastActiveContext,
  saveLastActiveContext,
  clearLastActiveContext,
} from "@/lib/last-active-context-storage"
import { saveLastNewConversationContext } from "@/lib/last-new-conversation-context-storage"
import {
  buildNewConversationDraftStorageKey,
  clearMessageInputDraftV2,
  moveMessageInputDraft,
  sweepOrphanDraftKeys,
} from "@/lib/message-input-draft"
import { discardAskSelectionPrompts } from "@/lib/ask-selection-handoff"
import type { TodoOrigin } from "@/lib/todos"
import { pushClosedTab, snapshotConversationTab } from "@/lib/closed-tab-stack"
import type {
  AgentType,
  ConversationChange,
  ConversationStatus,
  DbConversationSummary,
} from "@/lib/types"

/**
 * Workspace tab state as a Zustand store. Replaces the former single
 * merged-value `TabContext`, whose value changed identity on every tab/status
 * update and re-rendered all ~20 consumers (including every keep-alive
 * `ConversationTabView`, which reads the context internally and so could not be
 * memo-blocked). Consumers now subscribe to the narrowest slice they render via
 * `useTabStore(selector)` / `useTabActions()`.
 *
 * The store owns all state, the cross-derive-stable `tabs` derivation, and every
 * mutation + orchestration action (local layout restoration, summary seeding, provisional-agent
 * correction, post-hydration recovery). `TabRuntimeEffects` (in
 * `contexts/tab-context.tsx`) is a thin component that injects the React-land
 * dependencies (i18n labels, `activateConversationPane`, `acpDisconnect`, the
 * agent availability list) and drives the effects that need a React lifecycle
 * (platform subscriptions, timers, gates).
 */

export interface TabItemInternal {
  id: string
  kind: "conversation"
  folderId: number
  conversationId: number | null
  /** The runtime session key used by ConversationRuntimeContext.
   *  For new conversations this is a virtual (negative) ID that differs
   *  from the persisted `conversationId`. */
  runtimeConversationId?: number
  agentType: AgentType
  title: string
  workingDir?: string
  status?: ConversationStatus
  /**
   * Marks `agentType` as a system best-guess that should be replaced once
   * the agent list becomes fresh. True for draft tabs whose default came
   * from a stale localStorage seed or the AGENT_DISPLAY_ORDER fallback;
   * cleared by `confirmDraftAgent` (user click), `bindConversationTab`
   * (draft → real conversation), or the correction effect (fresh agent
   * list arrives). Restored drafts
   * default to false and are re-evaluated only when their agent_type is
   * no longer in the fresh sorted list (the `!sortedAvailableAgents.
   * includes(...)` branch of correction). Internal-only: no UI component
   * reads it, so a stale `true` value is harmless if correction never
   * runs (e.g. `acpListAgents()` keeps failing).
   */
  agentTypeProvisional?: boolean
  /**
   * Marks a draft tab as "chat mode" (folderless). Set by `openChatModeTab`,
   * cleared implicitly once the draft binds to a real conversation (whose hidden
   * hidden chat folder then drives chat-mode chrome via `useIsActiveChatMode`).
   * Saved locally with the pre-send draft. While set, the draft has no resolvable folder, so the
   * composer hides the branch picker and shows the "no-folder" chip.
   */
  isChat?: boolean
  /** Device-local provenance captured when a todo opens this unsent draft. */
  todoOrigins?: TodoOrigin[]
}

/** Device-local folder binding used by the trailing catch-all split. Real
 * folder ids are positive; chat mode uses 0, leaving -1 unambiguous. */
export const OTHER_FOLDER_ZONE_ID = -1

export type TabItem = TabItemInternal

interface DraftRetargetRequest {
  tabId: string
  expectedAgent: AgentType
  folderId: number
  workingDir: string
  agentType: AgentType
  provisional: boolean
}

/**
 * What a "new conversation" open resolved to: the draft tab that ended up
 * serving the request — the freshly created one, or the target group's existing
 * draft it reused — and the identity that tab will be carrying once the open has
 * fully settled.
 *
 * `agentType`/`folderId` are a PROMISE, not necessarily the tab's state right
 * now: reusing a draft that belongs to another folder or agent retargets it
 * asynchronously (see `consumeDraftRetargets`), so the tab only takes on this
 * identity after its stale ACP session has been torn down. Callers that hand
 * work to the tab must gate on it rather than acting the moment they get the id.
 */
export interface OpenedDraftTarget {
  tabId: string
  agentType: AgentType
  folderId: number
}

/** i18n strings the store needs for seed titles, injected from `TabProvider`
 *  (the store itself is locale-agnostic). Defaults to the raw keys until the
 *  provider's first effect injects the translated values — a one-frame window
 *  that only touches cosmetic seed titles, which the `tabs` derivation then
 *  overwrites from `conversations`. */
export interface TabLabels {
  loadingConversation: string
  newConversation: string
  untitledConversation: string
}

export interface TabStoreState {
  archivedPaneDrafts: ArchivedPaneDraft[]
  closePane: (tabId: string) => void
  restorePaneDraft: (draftId?: string) => boolean
  rawTabs: TabItemInternal[]
  activeTabId: string | null
  draftRetargetRequests: DraftRetargetRequest[]
  tabsHydrated: boolean
  /**
   * IDEA-style split groups (device-local, like tile mode). `groupLayout` is
   * the splitter tree (leaves = groups); `groupOf` maps tab id → group id
   * (missing = first leaf); `groupSelection` is each group's selected tab
   * (one per pane). The layout and selections are persisted to localStorage by `persistGroupState` and re-keyed to
   * canonical tab ids there so it survives restarts.
   */
  groupLayout: LayoutNode
  groupOf: Record<string, string>
  groupSelection: Record<string, string>
  /** Folder affinity for a split leaf. Positive values bind a concrete folder;
   *  `OTHER_FOLDER_ZONE_ID` is the trailing catch-all zone. Device-local and
   *  persisted with the split layout. */
  groupFolder: Record<string, number>
  /**
   * Transient cross-group tab drag (never persisted): the dragged tab, the
   * live pointer position, and the FOREIGN group currently under the pointer
   * (null while over the tab's own strip / no valid target). Drives the
   * drop-target highlight and the floating ghost chip; cleared on drag end.
   */
  tabDrag: {
    tabId: string
    title: string
    x: number
    y: number
    overGroupId: string | null
    direction?: SplitDirection | null
    source?: "sidebar"
  } | null
  childSummaries: Map<number, DbConversationSummary>
  /**
   * Derived from `rawTabs` × `conversations` × `childSummaries`: tab titles and
   * status decorated from the live conversation list, with cross-derive
   * reference reuse so an update that touches no open tab keeps the array (and
   * every item's) identity stable. Recomputed on every relevant write and on
   * `conversations` change (see the module-level app-workspace subscription).
   */
  tabs: TabItemInternal[]
  /** Bumped on reconnect to re-run the child-summary reconcile. */
  reseedTick: number
  /** Bumped from a save's resolution to re-run the save effect when the local
   *  set moved while the save was in flight. */

  // ── Mutations ──────────────────────────────────────────────────────────────
  openTab: (
    folderId: number,
    conversationId: number,
    agentType: AgentType,
    title?: string
  ) => boolean
  /**
   * `recordForReopen: false` closes without offering the tab to
   * `reopen_last_closed_tab`. Pass it whenever the tab is going away because
   * its conversation no longer exists — it cannot be reopened.
   */
  closeTab: (tabId: string, options?: { recordForReopen?: boolean }) => void
  openDraftAfterConversationDelete: (
    conversationId: number,
    folderId: number
  ) => boolean
  closeConversationTab: (
    folderId: number,
    conversationId: number,
    agentType: AgentType
  ) => void
  closeTabsByFolder: (folderId: number) => void
  switchTab: (tabId: string) => void
  splitTab: (
    tabId: string,
    direction: SplitDirection,
    opts: { move: boolean }
  ) => void
  openConversationInGroup: (
    conversation: Pick<
      DbConversationSummary,
      "id" | "folder_id" | "agent_type" | "title"
    >,
    targetGroupId: string,
    direction: SplitDirection | null
  ) => void
  dropTabInGroup: (
    tabId: string,
    targetGroupId: string,
    direction: SplitDirection | null
  ) => void
  openFolderInSplit: (
    folderId: number,
    workingDir: string,
    side: "left" | "right"
  ) => OpenedDraftTarget | null
  updateTabDrag: (drag: NonNullable<TabStoreState["tabDrag"]>) => void
  endTabDrag: () => void
  closeGroup: (groupId: string) => void
  resizeGroupSplit: (
    splitId: string,
    handleIndex: number,
    boundaryFraction: number
  ) => void
  openNewConversationTab: (
    folderId: number,
    workingDir: string,
    options?: {
      inheritFromActive?: boolean
      folderDefaultAgent?: AgentType | null
      targetGroup?: string
      /** Pin the draft to this agent, outranking BOTH the folder default and
       *  the inherit/fallback chain. For callers that must reproduce a specific
       *  agent (e.g. "ask about this selection" continues the conversation the
       *  text came from), not merely suggest one. */
      forceAgent?: AgentType
      /** Automatic startup recovery must not replace explicit folder memory. */
      rememberContext?: boolean
      /** Todo entry points always need a new unsent conversation. */
      freshDraft?: boolean
      /** Folder selectors retarget their own draft, even in another split. */
      draftTabId?: string
    }
  ) => OpenedDraftTarget | null
  openChatModeTab: (options?: {
    targetGroup?: string
    /** See `openNewConversationTab`'s `forceAgent`. */
    forceAgent?: AgentType
    /** See `openNewConversationTab`'s `rememberContext`. */
    rememberContext?: boolean
    freshDraft?: boolean
    draftTabId?: string
  }) => OpenedDraftTarget | null
  setChatDraftWorkingDir: (tabId: string, workingDir: string) => void
  confirmDraftAgent: (tabId: string, agentType: AgentType) => void
  setDraftAgentFromFallback: (tabId: string, agentType: AgentType) => void
  addDraftTodoOrigins: (tabId: string, origins: TodoOrigin[]) => void
  bindConversationTab: (
    tabId: string,
    conversationId: number,
    agentType: AgentType,
    title: string,
    runtimeConversationId?: number,
    folderId?: number,
    workingDir?: string
  ) => void
  setTabRuntimeConversationId: (
    tabId: string,
    runtimeConversationId: number
  ) => void

  // ── Orchestration (driven by TabRuntimeEffects) ──────────────────────────────
  hydrate: (startNewDraft?: boolean) => void
  reconcileChildSummaries: () => void
  handleChildConversationChange: (change: ConversationChange) => void
  handleChildReconnect: () => void
  correctDraftAgents: () => void
  recoverActiveContext: () => void
  consumeDraftRetargets: () => void
  syncActiveFolderId: () => void
  persistLastActiveContext: () => void

  // ── Runtime dependency injection ─────────────────────────────────────────────
  setLabels: (labels: TabLabels) => void
  setSideEffects: (deps: {
    activateConversationPane: () => void
    acpDisconnect: (contextKey: string) => Promise<void>
  }) => void
  setAgentAvailability: (sortedTypes: AgentType[], fresh: boolean) => void
}

/** Legacy pre-groups tile flag — read once as the first group's default. */
/** Device-local split-group state (layout tree, assignments, selection, tile
 *  flags), keyed by canonical tab ids. See `persistGroupState`. */
const TAB_GROUPS_STORAGE_KEY = "workspace:tab-groups:v1"

// ── React-land dependencies, injected by TabRuntimeEffects ─────────────────────
// Kept out of the reactive store state so updating them never notifies
// consumers; actions read them directly.
interface TabRuntime {
  labels: TabLabels
  activateConversationPane: () => void
  acpDisconnect: (contextKey: string) => Promise<void>
  sortedAvailableAgents: AgentType[]
  agentsFresh: boolean
}

function defaultRuntime(): TabRuntime {
  return {
    labels: {
      loadingConversation: "loadingConversation",
      newConversation: "newConversation",
      untitledConversation: "untitledConversation",
    },
    activateConversationPane: () => {},
    acpDisconnect: async () => {},
    sortedAvailableAgents: [],
    agentsFresh: false,
  }
}

let runtime: TabRuntime = defaultRuntime()

// Last JSON written to TAB_GROUPS_STORAGE_KEY (no-op gate), plus the trailing
// debounce used while a split divider is being dragged.
let lastGroupBlob: string | null = null
let groupPersistTimer: ReturnType<typeof setTimeout> | null = null
// Device-local draft tabs read from the blob at store creation, consumed once by
// `hydrate` (kept out of store state: they are an input to hydration, not
// renderable state). Refreshed whenever `initialTabState()` runs.
let pendingRestoreDrafts: PersistedDraft[] = []
let pendingRestoreActiveTab: string | null = null
const viewsWithWork = new Set<string>()
let orphanDraftPruneRan = false

const childSummaryInFlight = new Set<number>()
const childSeedBuffer = new Map<
  number,
  { summary?: DbConversationSummary; status?: string; deleted?: boolean }
>()
let seedEpoch = 0
let correctionRan = false
let recoveryRan = false
// Tracks the last `conversations` reference recomputeTabs derived against, so
// the module-level app-workspace subscription recomputes only when it changes.
let lastConversations = useAppWorkspaceStore.getState().conversations

function makeConversationTabId(
  folderId: number,
  agentType: AgentType,
  conversationId: number
): string {
  return `conv-${folderId}-${agentType}-${conversationId}`
}

// Opening a draft, binding its runtime id and reconciling child tabs all
// consult the same immutable workspace snapshot. Index it once, and only
// when there is a persisted tab to look up.
const conversationIndexes = new WeakMap<
  DbConversationSummary[],
  Map<string, DbConversationSummary>
>()

function conversationIndex(conversations: DbConversationSummary[]) {
  let index = conversationIndexes.get(conversations)
  if (!index) {
    index = new Map<string, DbConversationSummary>()
    for (const c of conversations) {
      index.set(makeConversationTabId(c.folder_id, c.agent_type, c.id), c)
    }
    conversationIndexes.set(conversations, index)
  }
  return index
}

function makeNewConversationTabId(): string {
  return `new-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function findTabIndexForConversation(
  tabs: TabItemInternal[],
  folderId: number,
  agentType: AgentType,
  conversationId: number
): number {
  const canonicalId = makeConversationTabId(folderId, agentType, conversationId)
  const idx = tabs.findIndex((t) => t.id === canonicalId)
  if (idx >= 0) return idx
  return tabs.findIndex(
    (t) =>
      t.folderId === folderId &&
      t.conversationId === conversationId &&
      t.agentType === agentType
  )
}

/** Field-wise equality for derived tab items. Backs the cross-derive reuse in
 *  the `tabs` derivation: an item whose every field matches the previous derive
 *  keeps its old reference, so downstream `Object.is` gates (consumers' memos)
 *  can short-circuit. TabItemInternal is a closed shape — keep this list in sync
 *  when adding fields. */
function sameDerivedTab(a: TabItemInternal, b: TabItemInternal): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.folderId === b.folderId &&
    a.conversationId === b.conversationId &&
    a.runtimeConversationId === b.runtimeConversationId &&
    a.agentType === b.agentType &&
    a.title === b.title &&
    a.workingDir === b.workingDir &&
    a.status === b.status &&
    a.agentTypeProvisional === b.agentTypeProvisional &&
    a.isChat === b.isChat &&
    a.todoOrigins === b.todoOrigins
  )
}

/** Resolve a tab's group: its assignment when it points at a live leaf, else
 *  the first leaf. Exported for the strip / detail-panel render filters. */
export function groupOfTab(
  groupOf: Record<string, string>,
  layout: LayoutNode,
  tabId: string
): string {
  const assigned = groupOf[tabId]
  if (assigned != null && leafIds(layout).includes(assigned)) return assigned
  return firstLeafId(layout)
}

/** Whether the workspace has multiple conversation groups. */
export function selectIsSplit(
  state: Pick<TabStoreState, "groupLayout">
): boolean {
  return state.groupLayout.type === "split"
}

/**
 * Unmount classifier for a conversation view: is it being REPARENTED (its tab
 * moved to another split group — remount, keep the ACP connection) or TORN
 * DOWN (disconnect)?
 *
 * Narrowly scoped on purpose. "The tab is still open" alone is NOT a reparent
 * marker: the whole conversation surface also unmounts with tabs left open
 * (mobile conversation→file pane switch, workbench route overlay), and those
 * must still disconnect — the idle sweep skips viewers, so a viewer left
 * attached leaks its subscription. Since group shells are flat siblings keyed
 * by group id, a surviving tab leaves its shell if and only if its group
 * assignment changed, which is exactly what this compares.
 */
export function isReparentUnmount(
  state: Pick<TabStoreState, "rawTabs" | "groupOf" | "groupLayout">,
  tabId: string,
  renderedGroupId: string
): boolean {
  if (!state.rawTabs.some((tab) => tab.id === tabId)) return false
  return groupOfTab(state.groupOf, state.groupLayout, tabId) !== renderedGroupId
}

/** The conversation view each tab has mounted: the group it rendered under and
 *  the runtime session key it mounted on. Module scope rather than store state
 *  because it tracks React mounts, which nothing renders from. */
const mountedConversationViews = new Map<
  string,
  { groupId: string; runtimeConversationId: number }
>()

/** Record the conversation view `tabId` just mounted. The returned release
 *  drops only its own entry, so it can never unregister a successor. */
export function trackConversationView(
  tabId: string,
  groupId: string,
  runtimeConversationId: number
): () => void {
  const entry = { groupId, runtimeConversationId }
  mountedConversationViews.set(tabId, entry)
  return () => {
    if (mountedConversationViews.get(tabId) === entry) {
      mountedConversationViews.delete(tabId)
    }
  }
}

/**
 * Mount-side counterpart of `isReparentUnmount`: the runtime session key a
 * conversation view arriving for `tabId` must inherit from the view it
 * replaces, or null when a fresh key is right.
 *
 * React renders the arriving view BEFORE the departing one's cleanup runs, so
 * at this view's first render its predecessor is still registered, and that
 * cleanup is about to ask `isReparentUnmount` about its own group. This asks the
 * same question first. Yes means the session is kept, and the arriving view has
 * to carry on with it rather than key itself by the tab's row id — a tab that
 * started as a draft keeps its transcript under a virtual key for good. No
 * means the session is about to be removed (the desktop/mobile layout swap
 * remounts every view in one commit without moving any), so inheriting it
 * would strand the view on a key with nothing behind it; a virtual key never
 * fetches.
 */
export function reparentedViewRuntimeConversationId(
  state: Pick<TabStoreState, "rawTabs" | "groupOf" | "groupLayout">,
  tabId: string
): number | null {
  const predecessor = mountedConversationViews.get(tabId)
  if (!predecessor) return null
  return isReparentUnmount(state, tabId, predecessor.groupId)
    ? predecessor.runtimeConversationId
    : null
}

/** Where a new tab should land: the explicit target when it's a live group,
 *  else the focused (active tab's) group. */
function resolveTargetGroup(
  st: Pick<TabStoreState, "activeTabId" | "groupOf" | "groupLayout">,
  explicit?: string
): string {
  if (explicit != null && leafIds(st.groupLayout).includes(explicit)) {
    return explicit
  }
  return st.activeTabId != null
    ? groupOfTab(st.groupOf, st.groupLayout, st.activeTabId)
    : firstLeafId(st.groupLayout)
}

/** Folder-aware routing layered over focus routing. Concrete bindings win;
 * unmatched folders share the trailing catch-all zone. */
function resolveTargetGroupForFolder(
  st: Pick<
    TabStoreState,
    "activeTabId" | "groupOf" | "groupLayout" | "groupFolder"
  >,
  folderId: number,
  explicit?: string
): string | null {
  const leaves = leafIds(st.groupLayout)
  if (
    explicit != null &&
    leaves.includes(explicit) &&
    (st.groupFolder[explicit] == null ||
      st.groupFolder[explicit] === folderId ||
      st.groupFolder[explicit] === OTHER_FOLDER_ZONE_ID)
  ) {
    return explicit
  }
  const bound = leaves.find((groupId) => st.groupFolder[groupId] === folderId)
  if (bound) return bound

  const other = leaves.find(
    (groupId) => st.groupFolder[groupId] === OTHER_FOLDER_ZONE_ID
  )
  if (other) return other

  const fallback = resolveTargetGroup(st, explicit)
  if (st.groupFolder[fallback] == null) return fallback
  const unbound = leaves.find((groupId) => st.groupFolder[groupId] == null)
  if (unbound) return unbound
  return leaves.length < 2 ? fallback : null
}

interface FolderTargetPlan {
  targetGroup: string
  groupLayout: LayoutNode
  groupFolder: Record<string, number>
}

function reusableDraft(
  st: Pick<
    TabStoreState,
    "rawTabs" | "activeTabId" | "groupOf" | "groupLayout"
  >,
  targetGroup: string,
  options?: { freshDraft?: boolean; draftTabId?: string }
): TabItemInternal | undefined {
  if (options?.freshDraft) return undefined
  if (options?.draftTabId) {
    return st.rawTabs.find(
      (tab) => tab.id === options.draftTabId && tab.conversationId == null
    )
  }
  const inGroup = (tab: TabItemInternal) =>
    tab.conversationId == null &&
    !viewsWithWork.has(tab.id) &&
    !tab.todoOrigins?.length &&
    groupOfTab(st.groupOf, st.groupLayout, tab.id) === targetGroup
  return (
    st.rawTabs.find((tab) => tab.id === st.activeTabId && inGroup(tab)) ??
    st.rawTabs.find(inGroup)
  )
}

/** Resolve a folder target, creating the final "Other" split when both folder
 * slots are already occupied. The plan is applied atomically with the tab write
 * so the new leaf is never normalized away while empty. */
function planTargetGroupForFolder(
  st: Pick<
    TabStoreState,
    "activeTabId" | "groupOf" | "groupLayout" | "groupFolder"
  >,
  folderId: number,
  explicit?: string
): FolderTargetPlan | null {
  const resolved = resolveTargetGroupForFolder(st, folderId, explicit)
  if (resolved != null) {
    return {
      targetGroup: resolved,
      groupLayout: st.groupLayout,
      groupFolder: st.groupFolder,
    }
  }

  const leaves = leafIds(st.groupLayout)
  if (leaves.length !== 2) return null
  const anchor = leaves[leaves.length - 1]
  const targetGroup = makeGroupId()
  const groupLayout = splitGroup(st.groupLayout, anchor, "right", targetGroup)
  if (groupLayout === st.groupLayout) return null
  return {
    targetGroup,
    groupLayout,
    groupFolder: {
      ...st.groupFolder,
      [targetGroup]: OTHER_FOLDER_ZONE_ID,
    },
  }
}

function sanitizeStringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (typeof value !== "object" || value === null) return out
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

function sanitizeNumberRecord(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (typeof value !== "object" || value === null) return out
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v
  }
  return out
}

/**
 * A device-local draft. `index` is the draft's position in `rawTabs` at save time, so restoring
 * splices it back among the conversation tabs instead of appending. `agentType`
 * is written ONLY for an explicitly-chosen agent (`agentTypeProvisional` is
 * falsy) — persisting a provisional pick would launder a cold-start guess into
 * a user choice, the same rule `last-active-context-storage` documents. Chat
 * drafts omit `workingDir`: their scratch dir is recreated eagerly on focus.
 */
interface PersistedDraft {
  id: string
  group: string
  index: number
  folderId: number
  isChat?: boolean
  workingDir?: string
  agentType?: AgentType
  todoOrigins?: TodoOrigin[]
}

function sanitizeTodoOrigins(value: unknown): TodoOrigin[] {
  if (!Array.isArray(value)) return []
  const normalizeId = (id: unknown) => {
    if (typeof id !== "string") return null
    const normalized = id.trim().toLowerCase()
    if (
      !/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(
        normalized
      )
    ) {
      return null
    }
    return normalized.replace(/-/g, "")
  }
  const seen = new Set<string>()
  const origins: TodoOrigin[] = []
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue
    const origin = entry as Record<string, unknown>
    const scope =
      typeof origin.scope_id === "string" &&
      origin.scope_id.trim() === "personal"
        ? "personal"
        : normalizeId(origin.scope_id)
    const todoId = normalizeId(origin.todo_id)
    if (!scope || !todoId) continue
    const key = JSON.stringify([scope, todoId])
    if (seen.has(key)) continue
    seen.add(key)
    origins.push({ scope_id: scope, todo_id: todoId })
  }
  return origins
}

function sanitizeDrafts(value: unknown): PersistedDraft[] {
  if (!Array.isArray(value)) return []
  const out: PersistedDraft[] = []
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue
    const e = entry as Record<string, unknown>
    if (typeof e.id !== "string" || e.id.length === 0) continue
    if (typeof e.group !== "string" || e.group.length === 0) continue
    if (typeof e.folderId !== "number" || !Number.isFinite(e.folderId)) continue
    const index =
      typeof e.index === "number" && Number.isFinite(e.index) && e.index >= 0
        ? Math.floor(e.index)
        : out.length
    const todoOrigins = sanitizeTodoOrigins(e.todoOrigins)
    out.push({
      id: e.id,
      group: e.group,
      index,
      folderId: e.folderId,
      ...(e.isChat === true ? { isChat: true } : {}),
      ...(typeof e.workingDir === "string" && e.workingDir.length > 0
        ? { workingDir: e.workingDir }
        : {}),
      ...(typeof e.agentType === "string" && e.agentType.length > 0
        ? { agentType: e.agentType as AgentType }
        : {}),
      ...(todoOrigins.length > 0 ? { todoOrigins } : {}),
    })
  }
  return out
}

/** Seed group state from the device-local blob (canonical tab ids — they match
 *  nothing until `hydrate` restores canonical-id tabs; `applyGroupInvariants`
 *  defers pruning until then). Falls back to a single group, seeding its tile
 *  flag from the legacy pre-groups key. The blob's draft entries are parked in
 *  module scope (not store state) for `hydrate` to splice back in. */
function readPersistedGroupState(): {
  groupLayout: LayoutNode
  groupOf: Record<string, string>
  groupSelection: Record<string, string>
  groupFolder: Record<string, number>
} {
  pendingRestoreDrafts = []
  pendingRestoreActiveTab = null
  const fallback = () => ({
    groupLayout: singleGroupLayout() as LayoutNode,
    groupOf: {} as Record<string, string>,
    groupSelection: {} as Record<string, string>,
    groupFolder: {} as Record<string, number>,
  })
  if (typeof window === "undefined") return fallback()
  try {
    const raw = localStorage.getItem(TAB_GROUPS_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (parsed && isLayoutNode(parsed.layout)) {
        // Older blobs predate `drafts`/`activeDraft` — both sanitize to empty.
        pendingRestoreDrafts = sanitizeDrafts(parsed.drafts)
        pendingRestoreActiveTab =
          typeof parsed.activeTab === "string"
            ? parsed.activeTab
            : typeof parsed.activeDraft === "string"
              ? parsed.activeDraft
              : null
        const layout = parsed.layout
        return {
          groupLayout: layout,
          groupOf: {},
          groupSelection: sanitizeStringRecord(parsed.selection),
          groupFolder: sanitizeNumberRecord(parsed.folderBindings),
        }
      }
    }
    return fallback()
  } catch {
    return fallback()
  }
}

/** Write the group blob: conversation tabs re-keyed to canonical tab ids, draft
 *  tabs carried in `drafts` under their own (now restart-stable) ids so a
 *  draft-only group survives a restart. String-diffed no-op gate; never runs
 *  before hydration so a transient pre-hydration state can't clobber the good
 *  blob. */
function persistGroupState() {
  if (typeof window === "undefined") return
  const st = useTabStore.getState()
  // Restore selections before overwriting a layout from an earlier visit.
  if (!st.tabsHydrated) return
  const drafts: PersistedDraft[] = []
  st.rawTabs.forEach((tab, index) => {
    const group = groupOfTab(st.groupOf, st.groupLayout, tab.id)
    if (st.groupSelection[group] !== tab.id) return
    if (tab.conversationId != null) {
      return
    }
    drafts.push({
      id: tab.id,
      group,
      index,
      folderId: tab.folderId,
      ...(tab.isChat === true ? { isChat: true } : {}),
      // Chat drafts get a fresh scratch dir on focus; persisting the old one
      // would point the connection at a directory the GC may have removed.
      ...(tab.isChat !== true && tab.workingDir
        ? { workingDir: tab.workingDir }
        : {}),
      ...(tab.agentTypeProvisional ? {} : { agentType: tab.agentType }),
      ...(tab.todoOrigins?.length ? { todoOrigins: tab.todoOrigins } : {}),
    })
  })
  const selection: Record<string, string> = {}
  for (const [groupId, tabId] of Object.entries(st.groupSelection)) {
    const tab = st.rawTabs.find((t) => t.id === tabId)
    if (!tab) continue
    selection[groupId] =
      tab.conversationId != null
        ? makeConversationTabId(tab.folderId, tab.agentType, tab.conversationId)
        : tab.id
  }
  const activeTab = st.rawTabs.find((t) => t.id === st.activeTabId)
  const blob = JSON.stringify({
    layout: st.groupLayout,
    selection,
    folderBindings: st.groupFolder,
    drafts,
    activeTab:
      activeTab?.conversationId != null
        ? makeConversationTabId(
            activeTab.folderId,
            activeTab.agentType,
            activeTab.conversationId
          )
        : (activeTab?.id ?? null),
  })
  if (blob === lastGroupBlob) return
  lastGroupBlob = blob
  try {
    localStorage.setItem(TAB_GROUPS_STORAGE_KEY, blob)
  } catch {
    /* ignore */
  }
}

/**
 * Splice the blob's draft tabs back among the freshly-hydrated conversation
 * tabs, returning the merged list plus the group assignments to seed. Consumed
 * once (the pending list is cleared), so a later refetch/reconnect never
 * resurrects a draft the user closed.
 *
 * The agent is re-resolved exactly like any new draft unless the blob carried an
 * explicit (non-provisional) choice; the title comes from the current locale's
 * label rather than the stale persisted one.
 */
function mergeRestoredDrafts(restored: TabItemInternal[]): {
  tabs: TabItemInternal[]
  groupOf: Record<string, string>
} {
  const pending = pendingRestoreDrafts
  pendingRestoreDrafts = []
  if (pending.length === 0) return { tabs: restored, groupOf: {} }

  const tabs = [...restored]
  const groupOf: Record<string, string> = {}
  const seen = new Set(restored.map((tab) => tab.id))
  for (const draft of [...pending].sort((a, b) => a.index - b.index)) {
    if (seen.has(draft.id)) continue
    seen.add(draft.id)
    const resolved = draft.agentType
      ? { agentType: draft.agentType, provisional: false }
      : resolveAgentForFolder(
          draft.folderId,
          null,
          undefined,
          draft.isChat === true
        )
    const tab: TabItemInternal = {
      id: draft.id,
      kind: "conversation",
      folderId: draft.folderId,
      conversationId: null,
      agentType: resolved.agentType,
      title: runtime.labels.newConversation,
      workingDir: draft.workingDir,
      agentTypeProvisional: resolved.provisional,
      ...(draft.isChat === true ? { isChat: true } : {}),
      ...(draft.todoOrigins?.length ? { todoOrigins: draft.todoOrigins } : {}),
    }
    tabs.splice(Math.min(draft.index, tabs.length), 0, tab)
    groupOf[draft.id] = draft.group
  }
  return { tabs, groupOf }
}

/** Trailing-debounced persist for divider drags (per-frame ratio writes). */
function schedulePersistGroupState() {
  if (groupPersistTimer) clearTimeout(groupPersistTimer)
  groupPersistTimer = setTimeout(() => {
    groupPersistTimer = null
    persistGroupState()
  }, 300)
}

function shallowRecordEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean {
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  if (ak.length !== bk.length) return false
  return ak.every((k) => a[k] === (b as Record<string, unknown>)[k])
}

/**
 * Re-establish the group invariants after any tab/group write:
 *   1. assignments only for open tabs, pointing at live leaves;
 *   2. every leaf has ≥ 1 tab (normalizeTree collapses the rest);
 *   3. each group's selection is one of its members, and the focused group's
 *      selection IS the active tab;
 *   4. per-group tile flags only for live groups.
 * Preserve saved selections until local hydration builds their pane records. Never touches
 * rawTabs/tabs — no recursion with `recomputeTabs`.
 */
function applyGroupInvariants() {
  const st = useTabStore.getState()
  const openIds = new Set(st.rawTabs.map((t) => t.id))
  const tabSetKnown = st.tabsHydrated

  let groupOf = st.groupOf
  let layout = st.groupLayout

  if (tabSetKnown) {
    let pruned: Record<string, string> | null = null
    const layoutLeaves = new Set(leafIds(layout))
    for (const [tabId, groupId] of Object.entries(groupOf)) {
      if (!openIds.has(tabId) || !layoutLeaves.has(groupId)) {
        pruned = pruned ?? { ...groupOf }
        delete pruned[tabId]
      }
    }
    if (pruned) groupOf = pruned

    const firstLeaf = firstLeafId(layout)
    const liveGroups = new Set<string>()
    for (const tab of st.rawTabs) {
      liveGroups.add(groupOf[tab.id] ?? firstLeaf)
    }
    layout = normalizeTree(layout, liveGroups)
    if (layout !== st.groupLayout) {
      // Leaves may have merged away — re-validate assignments against the
      // normalized tree so every entry still points at a live leaf.
      const nextLeaves = new Set(leafIds(layout))
      let revalidated: Record<string, string> | null = null
      for (const [tabId, groupId] of Object.entries(groupOf)) {
        if (!nextLeaves.has(groupId)) {
          revalidated = revalidated ?? { ...groupOf }
          delete revalidated[tabId]
        }
      }
      if (revalidated) groupOf = revalidated
    }
  }

  const leaves = leafIds(layout)
  const active =
    st.activeTabId != null && openIds.has(st.activeTabId)
      ? st.activeTabId
      : null
  const activeGroup = active ? groupOfTab(groupOf, layout, active) : null

  const selection: Record<string, string> = {}
  for (const groupId of leaves) {
    const members = st.rawTabs.filter(
      (t) => groupOfTab(groupOf, layout, t.id) === groupId
    )
    if (members.length === 0) {
      // An empty leaf can only stand while the tab set is still unknown; keep
      // its seeded selection for local hydration.
      const kept = st.groupSelection[groupId]
      if (!tabSetKnown && kept != null) selection[groupId] = kept
      continue
    }
    if (activeGroup === groupId && active != null) {
      selection[groupId] = active
      continue
    }
    const current = st.groupSelection[groupId]
    selection[groupId] =
      current != null && members.some((t) => t.id === current)
        ? current
        : members[0].id
  }

  let groupFolder = st.groupFolder
  if (leaves.length < 2 && Object.keys(groupFolder).length > 0) {
    // Folder affinity describes a left/right relationship. Once one side is
    // gone, the remaining ordinary tab strip must accept any folder again.
    groupFolder = {}
  }
  if (tabSetKnown) {
    const leafSet = new Set(leaves)
    let prunedFolders: Record<string, number> | null = null
    for (const groupId of Object.keys(groupFolder)) {
      if (!leafSet.has(groupId)) {
        prunedFolders = prunedFolders ?? { ...groupFolder }
        delete prunedFolders[groupId]
      }
    }
    if (prunedFolders) groupFolder = prunedFolders
  }

  const changed =
    groupOf !== st.groupOf ||
    layout !== st.groupLayout ||
    groupFolder !== st.groupFolder ||
    !shallowRecordEqual(selection, st.groupSelection)
  if (changed) {
    useTabStore.setState({
      groupOf,
      groupLayout: layout,
      groupSelection: selection,
      groupFolder,
    })
  }
  persistGroupState()
}

/** Hidden panes can own live work or be retained for reading. */
export function isPaneRetained(id: string) {
  return viewsWithWork.has(id) || retainedPaneKeys.has(id)
}

export function setPaneRetained(id: string, retained: boolean) {
  if (retained) retainedPaneKeys.add(id)
  else if (retainedPaneKeys.delete(id)) recomputeTabs()
}

export function setPaneWorking(id: string, working: boolean) {
  if (working) viewsWithWork.add(id)
  else if (viewsWithWork.delete(id)) recomputeTabs()
}

/** A manual settlement also releases a warm connection whose pane has closed. */
export async function releaseSettledConversation(c: DbConversationSummary) {
  const store = useTabStore.getState()
  const panes = store.rawTabs.filter((tab) => tab.conversationId === c.id)
  const keys = new Set([makeConversationTabId(c.folder_id, c.agent_type, c.id)])
  const sessionStore = useConversationRuntimeStore.getState()
  const runtimeIds = new Set<number>()
  for (const [id, session] of sessionStore.byConversationId) {
    if (id === c.id || session.dbConversationId === c.id) runtimeIds.add(id)
  }
  for (const tab of panes) {
    keys.add(tab.id)
    runtimeIds.add(c.id)
    if (tab.runtimeConversationId != null)
      runtimeIds.add(tab.runtimeConversationId)
    retainedPaneKeys.delete(tab.id)
    viewsWithWork.delete(tab.id)
    store.closeTab(tab.id, { recordForReopen: false })
  }
  for (const id of runtimeIds) {
    sessionStore.actions.removeConversation(id)
  }
  await Promise.all([...keys].map((key) => runtime.acpDisconnect(key)))
}

function enforceSinglePaneSelection(): TabStoreState {
  let st = useTabStore.getState()
  const leaves = leafIds(st.groupLayout)

  const removeIds = new Set<string>()
  for (const groupId of leaves) {
    const members = st.rawTabs.filter(
      (tab) => groupOfTab(st.groupOf, st.groupLayout, tab.id) === groupId
    )
    if (members.length <= 1) continue

    const active = members.find((tab) => tab.id === st.activeTabId)
    const selected = members.find(
      (tab) => tab.id === st.groupSelection[groupId]
    )
    const keep = active ?? selected ?? members[members.length - 1]
    for (const tab of members) {
      if (tab.id !== keep.id && !isPaneRetained(tab.id)) removeIds.add(tab.id)
    }
  }

  if (removeIds.size === 0) return st

  // A folder slot still shows only its latest tab. Preserve any displaced
  // unsent documents, including independently opened todos, for recovery.
  archivePaneDrafts(st.rawTabs.filter((tab) => removeIds.has(tab.id)))
  const groupOf = { ...st.groupOf }
  for (const tab of st.rawTabs) {
    if (!removeIds.has(tab.id)) continue
    delete groupOf[tab.id]
    discardAskSelectionPrompts(tab.id)
    if (tab.conversationId == null) {
      clearMessageInputDraftV2(buildNewConversationDraftStorageKey(tab.id))
    }
  }
  useTabStore.setState({
    rawTabs: st.rawTabs.filter((tab) => !removeIds.has(tab.id)),
    groupOf,
  })
  st = useTabStore.getState()
  return st
}

/** Focus a tab and realign the per-group selection with it. The shared path
 *  for every activeTabId-only write (rawTabs writes get the same invariant
 *  pass via `recomputeTabs`). */
function focusTab(tabId: string) {
  if (useTabStore.getState().activeTabId !== tabId) {
    useTabStore.setState({ activeTabId: tabId })
  }
  recomputeTabs()
}

/**
 * Recompute the decorated `tabs` from `rawTabs` × `conversations` ×
 * `childSummaries`, reusing prior-derive references so an update touching no open
 * tab keeps the array identity stable (no consumer re-render). Called after every
 * rawTabs/childSummaries write, on `conversations` change, and when labels change.
 */
function recomputeTabs() {
  const st = enforceSinglePaneSelection()
  const { rawTabs, childSummaries } = st
  const conversations = useAppWorkspaceStore.getState().conversations
  const prev = st.tabs

  let next: TabItemInternal[]
  if (conversations.length === 0 && childSummaries.size === 0) {
    next = rawTabs
  } else {
    const prevById = prev.length ? new Map(prev.map((d) => [d.id, d])) : null
    next = rawTabs.map((tab) => {
      if (tab.conversationId != null) {
        const conv =
          conversationIndex(conversations).get(
            makeConversationTabId(
              tab.folderId,
              tab.agentType,
              tab.conversationId
            )
          ) ?? childSummaries.get(tab.conversationId)
        if (conv) {
          const newTitle =
            formatConversationTitle(conv.title) ||
            runtime.labels.untitledConversation
          const newStatus = conv.status as ConversationStatus | undefined
          if (tab.title !== newTitle || tab.status !== newStatus) {
            const derived = { ...tab, title: newTitle, status: newStatus }
            const prevItem = prevById?.get(tab.id)
            return prevItem && sameDerivedTab(prevItem, derived)
              ? prevItem
              : derived
          }
        }
      }
      return tab
    })
  }

  if (
    prev.length === next.length &&
    next.every((item, i) => item === prev[i])
  ) {
    // Membership may have changed even when the derived output didn't (it
    // usually can't, but the invariant pass is cheap and self-no-ops).
    applyGroupInvariants()
    return
  }
  useTabStore.setState({ tabs: next })
  applyGroupInvariants()
}

/** Resolve the memory scope for "last selected agent". Each project (folder)
 *  keeps its own memory keyed by the folder path — stable across remove/re-add
 *  — while chat mode shares one dedicated memory. Chat-kind folders and the
 *  folderless sentinel map to the chat scope; an unknown folder id degrades to
 *  an isolated id-keyed scope instead of polluting another project's memory. */
function agentMemoryScopeFor(folderId: number, isChat: boolean): string {
  if (isChat) return CHAT_AGENT_MEMORY_SCOPE
  const folder = useAppWorkspaceStore
    .getState()
    .allFolders.find((f) => f.id === folderId)
  if (!folder) return `folder:${folderId}`
  if (folder.kind === "chat") return CHAT_AGENT_MEMORY_SCOPE
  return folder.path
}

/** Pick the agent + provisional flag for a new draft tab. Wraps the pure
 *  `resolveDefaultAgent` helper with the per-scope last selection (project
 *  folders each remember their own; chat has a separate memory), folder
 *  default from the live app-workspace store, latest sorted types, and fresh
 *  flag. */
function resolveAgentForFolder(
  folderId: number,
  inherit: AgentType | null,
  // `undefined` = look the folder default up; `null` = explicitly none.
  folderDefaultOverride?: AgentType | null,
  isChat = false
): { agentType: AgentType; provisional: boolean } {
  const folderDefault =
    folderDefaultOverride !== undefined
      ? folderDefaultOverride
      : (useAppWorkspaceStore.getState().folders.find((f) => f.id === folderId)
          ?.default_agent_type ?? null)
  return resolveDefaultAgent({
    lastSelected: getLastSelectedAgent(agentMemoryScopeFor(folderId, isChat)),
    folderDefault,
    inherit,
    sortedTypes: runtime.sortedAvailableAgents,
    fresh: runtime.agentsFresh,
  })
}

/** Archive unsent new-conversation documents independently of hidden tabs. */
function archivePaneDrafts(tabs: TabItemInternal[]) {
  let archive = useTabStore.getState().archivedPaneDrafts
  for (const tab of tabs) {
    const draft = capturePaneDraft(tab)
    if (draft)
      archive = [...archive.filter((item) => item.tab.id !== tab.id), draft]
  }
  if (archive === useTabStore.getState().archivedPaneDrafts) return
  writePaneDraftArchive(archive)
  useTabStore.setState({ archivedPaneDrafts: archive })
}

function makeReplacementDraftTab(preferred?: TabItemInternal): TabItemInternal {
  const { folders, allFolders } = useAppWorkspaceStore.getState()
  // A closing chat-mode tab (its hidden chat folder, or the in-memory draft
  // flag) must not seed the replacement draft — that folder is hidden from
  // folder lists and has no real project cwd. Fall back to a real folder.
  // Detection reads `allFolders` (the in-memory draft flag is dropped on reload,
  // and `folders` excludes chat folders after refetch), while the fallback pool
  // reads the user-facing `folders`.
  const preferredIsChat =
    preferred?.isChat === true ||
    allFolders.find((f) => f.id === preferred?.folderId)?.kind === "chat"
  const nonChatFallbackId = folders.find((f) => f.kind !== "chat")?.id ?? 0
  const folderId = preferredIsChat
    ? nonChatFallbackId
    : (preferred?.folderId ?? nonChatFallbackId)
  const workingDir = preferredIsChat
    ? (folders.find((f) => f.id === folderId)?.path ?? "")
    : (preferred?.workingDir ??
      folders.find((f) => f.id === folderId)?.path ??
      "")
  // If we have a preferred (closing) tab, inherit BOTH its agent and its
  // provisional flag — never silently launder a system best-guess into a
  // confirmed value just because the source tab was closed.
  const { agentType, provisional } = preferred?.agentType
    ? {
        agentType: preferred.agentType,
        provisional: preferred.agentTypeProvisional ?? false,
      }
    : resolveAgentForFolder(folderId, null)
  return {
    id: makeNewConversationTabId(),
    kind: "conversation",
    folderId,
    conversationId: null,
    agentType,
    title: runtime.labels.newConversation,
    workingDir,
    agentTypeProvisional: provisional,
  }
}

function initialTabState() {
  return {
    archivedPaneDrafts: readPaneDraftArchive(),
    rawTabs: [] as TabItemInternal[],
    activeTabId: null as string | null,
    draftRetargetRequests: [] as DraftRetargetRequest[],
    tabsHydrated: false,
    ...readPersistedGroupState(),
    tabDrag: null as TabStoreState["tabDrag"],
    childSummaries: new Map<number, DbConversationSummary>(),
    tabs: [] as TabItemInternal[],
    reseedTick: 0,
  }
}

export const useTabStore = create<TabStoreState>()((set, get) => ({
  ...initialTabState(),

  openTab: (folderId, conversationId, agentType, title) => {
    const prevState = get()
    const existingIndex = findTabIndexForConversation(
      prevState.rawTabs,
      folderId,
      agentType,
      conversationId
    )

    if (existingIndex >= 0) {
      const activateTabId = prevState.rawTabs[existingIndex].id
      focusTab(activateTabId)
      runtime.activateConversationPane()
      return true
    }

    // Folder-bound split zones outrank global focus. Legacy/unbound layouts
    // keep the original focused-group behavior.
    const targetPlan = planTargetGroupForFolder(prevState, folderId)
    if (targetPlan == null) return false
    const { targetGroup } = targetPlan

    // Format the seed title so a draft/conversation title carrying an inline
    // reference link (`[README.md](file://…)`) shows its label, not raw
    // Markdown, before the `tabs` derivation re-derives it from the refreshed
    // conversation list.
    const resolvedTitle =
      formatConversationTitle(
        title ??
          useAppWorkspaceStore
            .getState()
            .conversations.find(
              (c) =>
                c.id === conversationId &&
                c.agent_type === agentType &&
                c.folder_id === folderId
            )?.title
      ) || runtime.labels.untitledConversation

    const tabId = makeConversationTabId(folderId, agentType, conversationId)
    const newTab: TabItemInternal = {
      id: tabId,
      kind: "conversation",
      folderId,
      conversationId,
      agentType,
      title: resolvedTitle,
    }

    set({
      rawTabs: [...prevState.rawTabs, newTab],
      activeTabId: tabId,
      groupOf: { ...prevState.groupOf, [tabId]: targetGroup },
      groupLayout: targetPlan.groupLayout,
      groupFolder: targetPlan.groupFolder,
    })
    recomputeTabs()
    runtime.activateConversationPane()
    return true
  },

  closeTab: (tabId, options) => {
    const shouldActivateConversation = tabId === get().activeTabId

    const prevState = get()
    const index = prevState.rawTabs.findIndex((t) => t.id === tabId)
    if (index >= 0) {
      const closingTab = prevState.rawTabs[index]
      if (options?.recordForReopen !== false) {
        pushClosedTab(snapshotConversationTab(closingTab))
      }
      const next = prevState.rawTabs.filter((t) => t.id !== tabId)
      // A closing draft's composer text is scoped to that tab's key. Drop it —
      // unless this close spawns the replacement draft, which continues the same
      // slot and inherits the text instead of losing it silently.
      const closingDraftKey =
        closingTab.conversationId == null
          ? buildNewConversationDraftStorageKey(closingTab.id)
          : null
      // An "ask about this selection" prompt parked for this tab has no panel
      // left to drain it. Drop it rather than leave it in the module buffer for
      // the rest of the session — the tab id is never reused, so it could only
      // sit there.
      discardAskSelectionPrompts(closingTab.id)

      let draftKeyHandedOver = false

      if (next.length === 0) {
        // Closing an unsent draft must actually close it. Replacing it with an
        // indistinguishable new draft makes the tab (and a folder zone seeded
        // with that draft) appear impossible to close.
        if (closingTab.conversationId == null) {
          set({ rawTabs: [], activeTabId: null })
        } else if (useAppWorkspaceStore.getState().folders.length === 0) {
          set({ rawTabs: [], activeTabId: null })
        } else {
          const replacementTab = makeReplacementDraftTab(closingTab)
          set({ rawTabs: [replacementTab], activeTabId: replacementTab.id })
          if (closingDraftKey) {
            draftKeyHandedOver = true
            moveMessageInputDraft(
              closingDraftKey,
              buildNewConversationDraftStorageKey(replacementTab.id)
            )
          }
        }
      } else if (tabId === prevState.activeTabId) {
        // Pick the neighbor within the closed tab's group; when the group
        // emptied, fall to the neighboring group's selected tab.
        const { groupOf, groupLayout, groupSelection } = prevState
        const closedGroup = groupOfTab(groupOf, groupLayout, tabId)
        const inGroup = (t: TabItemInternal) =>
          groupOfTab(groupOf, groupLayout, t.id) === closedGroup
        const indexInGroup = prevState.rawTabs
          .filter(inGroup)
          .findIndex((t) => t.id === tabId)
        const groupAfter = next.filter(inGroup)
        let newActiveId: string
        if (groupAfter.length > 0) {
          newActiveId =
            groupAfter[Math.min(indexInGroup, groupAfter.length - 1)].id
        } else {
          const neighbor = neighborGroupId(groupLayout, closedGroup)
          const neighborSelection = neighbor
            ? groupSelection[neighbor]
            : undefined
          newActiveId =
            neighborSelection != null &&
            next.some((t) => t.id === neighborSelection)
              ? neighborSelection
              : next[0].id
        }
        set({ rawTabs: next, activeTabId: newActiveId })
      } else {
        set({ rawTabs: next })
      }
      if (closingDraftKey && !draftKeyHandedOver) {
        clearMessageInputDraftV2(closingDraftKey)
      }
      recomputeTabs()
    }

    if (shouldActivateConversation) {
      runtime.activateConversationPane()
    }
  },

  closeConversationTab: (folderId, conversationId, agentType) => {
    const target = get().rawTabs.find(
      (tab) =>
        tab.folderId === folderId &&
        tab.conversationId === conversationId &&
        tab.agentType === agentType
    )
    if (!target) return
    // Every caller reaches here right after `deleteConversation` — the row is
    // gone, so the tab must not be offered back by "reopen closed tab".
    get().closeTab(target.id, { recordForReopen: false })
  },

  openDraftAfterConversationDelete: (conversationId, folderId) => {
    const st = get()
    const target = st.rawTabs.find(
      (tab) => tab.conversationId === conversationId
    )
    const folder = useAppWorkspaceStore
      .getState()
      .allFolders.find((folder) => folder.id === folderId)
    const project = folder?.kind === "chat" ? undefined : folder

    if (!target) {
      const options = { freshDraft: true, rememberContext: false }
      return Boolean(
        (project &&
          st.openNewConversationTab(project.id, project.path, options)) ||
        st.openChatModeTab(options)
      )
    }

    const draft = makeReplacementDraftTab(target)
    if (!project) {
      draft.isChat = true
      draft.folderId = 0
      draft.workingDir = undefined
    }
    const group = groupOfTab(st.groupOf, st.groupLayout, target.id)
    const groupOf = { ...st.groupOf, [draft.id]: group }
    delete groupOf[target.id]
    discardAskSelectionPrompts(target.id)
    set({
      rawTabs: st.rawTabs.map((tab) => (tab.id === target.id ? draft : tab)),
      activeTabId: draft.id,
      groupOf,
    })
    recomputeTabs()
    runtime.activateConversationPane()
    return true
  },

  closeTabsByFolder: (folderId) => {
    const prevState = get()
    const remaining = prevState.rawTabs.filter((t) => t.folderId !== folderId)
    if (remaining.length === prevState.rawTabs.length) return
    // Deliberately not recorded for reopen: this runs when the folder itself
    // stops existing (a removed worktree, or the sidebar's "remove folder"),
    // so every tab it drops points at a cwd that is gone.

    const currentActive = prevState.activeTabId
    const stillActive =
      currentActive != null && remaining.some((t) => t.id === currentActive)

    set({
      rawTabs: remaining,
      activeTabId: stillActive ? currentActive : (remaining[0]?.id ?? null),
    })
    recomputeTabs()
  },

  switchTab: (tabId) => {
    if (!get().rawTabs.some((t) => t.id === tabId)) return
    focusTab(tabId)
    runtime.activateConversationPane()
  },

  closePane: (tabId) => {
    const st = get()
    if (!st.rawTabs.some((tab) => tab.id === tabId)) return
    get().closeGroup(groupOfTab(st.groupOf, st.groupLayout, tabId))
  },

  restorePaneDraft: (draftId) => {
    const st = get()
    const draft = draftId
      ? st.archivedPaneDrafts.find((item) => item.tab.id === draftId)
      : st.archivedPaneDrafts[st.archivedPaneDrafts.length - 1]
    if (!draft) return false
    const destination = resolveTargetGroup(st)
    restorePaneDraftContent(draft)
    const archive = get().archivedPaneDrafts.filter(
      (item) => item.tab.id !== draft.tab.id
    )
    writePaneDraftArchive(archive)
    const groupFolder = { ...st.groupFolder }
    delete groupFolder[destination]
    set({
      rawTabs: [
        ...st.rawTabs.filter((tab) => tab.id !== draft.tab.id),
        draft.tab,
      ],
      groupOf: { ...st.groupOf, [draft.tab.id]: destination },
      groupFolder,
      archivedPaneDrafts: archive,
      activeTabId: draft.tab.id,
    })
    recomputeTabs()
    runtime.activateConversationPane()
    return true
  },

  openConversationInGroup: (conversation, targetGroupId, direction) => {
    const st = get()
    if (!leafIds(st.groupLayout).includes(targetGroupId)) return
    const existingIndex = findTabIndexForConversation(
      st.rawTabs,
      conversation.folder_id,
      conversation.agent_type,
      conversation.id
    )
    const existing = existingIndex >= 0 ? st.rawTabs[existingIndex] : undefined
    const tab: TabItemInternal = existing ?? {
      id: makeConversationTabId(
        conversation.folder_id,
        conversation.agent_type,
        conversation.id
      ),
      kind: "conversation",
      folderId: conversation.folder_id,
      conversationId: conversation.id,
      agentType: conversation.agent_type,
      title:
        formatConversationTitle(conversation.title) ||
        runtime.labels.untitledConversation,
    }
    const destination = direction ? makeGroupId() : targetGroupId
    const rawTabs = existing ? [...st.rawTabs] : [...st.rawTabs, tab]
    const groupOf = { ...st.groupOf, [tab.id]: destination }
    // Splitting the only visible conversation needs a placeholder in its old
    // pane; otherwise normalization would immediately collapse the new split.
    if (
      direction &&
      existing &&
      groupOfTab(st.groupOf, st.groupLayout, tab.id) === targetGroupId &&
      !st.rawTabs.some(
        (item) =>
          item.id !== tab.id &&
          groupOfTab(st.groupOf, st.groupLayout, item.id) === targetGroupId
      )
    ) {
      const isChat =
        useAppWorkspaceStore
          .getState()
          .allFolders.find((folder) => folder.id === tab.folderId)?.kind ===
          "chat" || tab.isChat
      const draft: TabItemInternal = {
        ...tab,
        id: makeNewConversationTabId(),
        conversationId: null,
        runtimeConversationId: undefined,
        title: runtime.labels.newConversation,
        ...(isChat ? { folderId: 0, isChat: true, workingDir: undefined } : {}),
      }
      rawTabs.push(draft)
      groupOf[draft.id] = targetGroupId
    }
    const groupFolder = { ...st.groupFolder }
    delete groupFolder[destination]
    set({
      rawTabs,
      groupOf,
      groupFolder,
      groupLayout: direction
        ? splitGroup(st.groupLayout, targetGroupId, direction, destination)
        : st.groupLayout,
      activeTabId: tab.id,
    })
    recomputeTabs()
    runtime.activateConversationPane()
  },

  dropTabInGroup: (tabId, targetGroupId, direction) => {
    const st = get()
    const tab = st.rawTabs.find((item) => item.id === tabId)
    if (!tab || !leafIds(st.groupLayout).includes(targetGroupId)) return
    const sourceGroup = groupOfTab(st.groupOf, st.groupLayout, tabId)
    if (!direction) {
      if (tab.conversationId != null)
        get().openConversationInGroup(
          {
            id: tab.conversationId,
            folder_id: tab.folderId,
            agent_type: tab.agentType,
            title: tab.title,
          },
          targetGroupId,
          null
        )
      return
    }
    if (sourceGroup === targetGroupId) {
      const members = st.rawTabs.filter(
        (item) =>
          groupOfTab(st.groupOf, st.groupLayout, item.id) === sourceGroup
      )
      get().splitTab(tabId, direction, {
        move: tab.conversationId != null && members.length > 1,
      })
      return
    }
    // Draft text belongs to its original group; never move or discard it.
    if (tab.conversationId == null) return
    const newGroupId = makeGroupId()
    set({
      groupLayout: splitGroup(
        st.groupLayout,
        targetGroupId,
        direction,
        newGroupId
      ),
      groupOf: { ...st.groupOf, [tabId]: newGroupId },
      activeTabId: tabId,
    })
    recomputeTabs()
    runtime.activateConversationPane()
  },

  splitTab: (tabId, direction, opts) => {
    const st = get()
    const tab = st.rawTabs.find((t) => t.id === tabId)
    if (!tab) return
    const sourceGroup = groupOfTab(st.groupOf, st.groupLayout, tabId)

    if (opts.move) {
      // A draft belongs to the group that spawned it;
      // plain split still seeds the new group with its own draft.
      if (tab.conversationId == null) return
      // Moving the group's only tab would just shift the group — pointless.
      const groupSize = st.rawTabs.filter(
        (t) => groupOfTab(st.groupOf, st.groupLayout, t.id) === sourceGroup
      ).length
      if (groupSize < 2) return
      const newGroupId = makeGroupId()
      const nextLayout = splitGroup(
        st.groupLayout,
        sourceGroup,
        direction,
        newGroupId
      )
      if (nextLayout === st.groupLayout) return
      set({
        groupLayout: nextLayout,
        groupOf: { ...st.groupOf, [tabId]: newGroupId },
        groupFolder:
          st.groupFolder[sourceGroup] == null
            ? st.groupFolder
            : {
                ...st.groupFolder,
                [newGroupId]: st.groupFolder[sourceGroup],
              },
        activeTabId: tabId,
      })
      recomputeTabs()
      runtime.activateConversationPane()
      return
    }

    // Split without moving: the new group opens with a fresh draft seeded from
    // the context tab (conversations can't be duplicated across groups).
    const newGroupId = makeGroupId()
    const nextLayout = splitGroup(
      st.groupLayout,
      sourceGroup,
      direction,
      newGroupId
    )
    if (nextLayout === st.groupLayout) return
    const inherit =
      tab.conversationId != null || !tab.agentTypeProvisional
        ? tab.agentType
        : null
    const { allFolders, folders } = useAppWorkspaceStore.getState()
    const contextIsChat =
      tab.isChat === true ||
      allFolders.find((f) => f.id === tab.folderId)?.kind === "chat"
    let newTab: TabItemInternal
    if (contextIsChat) {
      const { agentType, provisional } = resolveAgentForFolder(
        0,
        inherit,
        null,
        true
      )
      newTab = {
        id: makeNewConversationTabId(),
        kind: "conversation",
        folderId: 0,
        conversationId: null,
        agentType,
        title: runtime.labels.newConversation,
        workingDir: undefined,
        agentTypeProvisional: provisional,
        isChat: true,
      }
    } else {
      const { agentType, provisional } = resolveAgentForFolder(
        tab.folderId,
        inherit
      )
      newTab = {
        id: makeNewConversationTabId(),
        kind: "conversation",
        folderId: tab.folderId,
        conversationId: null,
        agentType,
        title: runtime.labels.newConversation,
        workingDir:
          tab.workingDir ?? folders.find((f) => f.id === tab.folderId)?.path,
        agentTypeProvisional: provisional,
      }
    }
    set({
      rawTabs: [...st.rawTabs, newTab],
      groupLayout: nextLayout,
      groupOf: { ...st.groupOf, [newTab.id]: newGroupId },
      groupFolder:
        st.groupFolder[sourceGroup] == null
          ? st.groupFolder
          : {
              ...st.groupFolder,
              [newGroupId]: st.groupFolder[sourceGroup],
            },
      activeTabId: newTab.id,
    })
    recomputeTabs()
    runtime.activateConversationPane()
  },
  openFolderInSplit: (folderId, workingDir) =>
    get().openNewConversationTab(folderId, workingDir),

  updateTabDrag: (drag) => {
    const prev = get().tabDrag
    // Per-frame writes: skip the set when nothing observable changed.
    if (
      prev != null &&
      prev.tabId === drag.tabId &&
      prev.x === drag.x &&
      prev.y === drag.y &&
      prev.overGroupId === drag.overGroupId &&
      prev.direction === drag.direction &&
      prev.source === drag.source
    ) {
      return
    }
    set({ tabDrag: drag })
  },

  endTabDrag: () => {
    if (get().tabDrag == null) return
    set({ tabDrag: null })
  },

  closeGroup: (groupId) => {
    const st = get()
    const leaves = leafIds(st.groupLayout)
    if (!leaves.includes(groupId)) return
    const closing = st.rawTabs.filter(
      (tab) => groupOfTab(st.groupOf, st.groupLayout, tab.id) === groupId
    )
    archivePaneDrafts(
      closing.filter(
        (tab) =>
          tab.id === st.groupSelection[groupId] || !viewsWithWork.has(tab.id)
      )
    )
    const closingIds = new Set(closing.map((tab) => tab.id))
    for (const tab of closing) {
      if (tab.id !== st.groupSelection[groupId] && viewsWithWork.has(tab.id))
        continue
      pushClosedTab(snapshotConversationTab(tab))
      discardAskSelectionPrompts(tab.id)
    }

    let rawTabs = st.rawTabs.filter((tab) => !closingIds.has(tab.id))
    const groupOf = { ...st.groupOf }
    for (const tabId of closingIds) delete groupOf[tabId]
    const groupFolder = { ...st.groupFolder }
    delete groupFolder[groupId]
    const groupLayout =
      leaves.length > 1
        ? removeGroup(st.groupLayout, groupId)
        : singleGroupLayout(groupId)

    let activeTabId = st.activeTabId
    if (activeTabId == null || closingIds.has(activeTabId)) {
      const neighbor = neighborGroupId(st.groupLayout, groupId)
      const selected = neighbor ? st.groupSelection[neighbor] : undefined
      activeTabId =
        selected != null && rawTabs.some((tab) => tab.id === selected)
          ? selected
          : (rawTabs[0]?.id ?? null)
    }

    if (rawTabs.length === 0) {
      const preferred =
        closing.find((tab) => tab.id === st.activeTabId) ?? closing[0]
      const draft = makeReplacementDraftTab(preferred)
      if (!draft.workingDir) {
        draft.isChat = true
        draft.folderId = 0
        draft.workingDir = undefined
      }
      rawTabs = [draft]
      activeTabId = draft.id
      groupOf[draft.id] = firstLeafId(groupLayout)
    }
    // Closing the visible pane must not interrupt work previously displaced from it.
    for (const tab of closing) {
      if (tab.id !== st.groupSelection[groupId] && viewsWithWork.has(tab.id)) {
        rawTabs.push(tab)
        groupOf[tab.id] = firstLeafId(groupLayout)
      }
    }
    set({ rawTabs, activeTabId, groupOf, groupFolder, groupLayout })
    recomputeTabs()
    runtime.activateConversationPane()
  },

  resizeGroupSplit: (splitId, handleIndex, boundaryFraction) => {
    const st = get()
    const next = resizeSplitAt(
      st.groupLayout,
      splitId,
      handleIndex,
      boundaryFraction
    )
    if (next === st.groupLayout) return
    set({ groupLayout: next })
    schedulePersistGroupState()
  },

  openNewConversationTab: (folderId, workingDir, options) => {
    // "New conversation" while a chat conversation is active resolves the active
    // (hidden) chat folder. Never pile a second conversation into a
    // per-conversation chat folder — start a fresh folderless chat draft
    // instead. Single choke point for every "new conversation" entry point.
    const folder = useAppWorkspaceStore
      .getState()
      .allFolders.find((f) => f.id === folderId)
    if (folder?.kind === "chat") {
      return get().openChatModeTab({
        rememberContext: options?.rememberContext,
        freshDraft: options?.freshDraft,
        draftTabId: options?.draftTabId,
        ...(options?.targetGroup != null
          ? { targetGroup: options.targetGroup }
          : {}),
        ...(options?.forceAgent != null
          ? { forceAgent: options.forceAgent }
          : {}),
      })
    }
    const requestedDraft = options?.draftTabId
      ? get().rawTabs.find(
          (tab) => tab.id === options.draftTabId && tab.conversationId == null
        )
      : undefined
    if (options?.draftTabId && !requestedDraft) return null
    const inheritFromActive = options?.inheritFromActive === true
    let inherit: AgentType | null = null
    if (inheritFromActive) {
      const st = get()
      const activeTab =
        requestedDraft ?? st.rawTabs.find((t) => t.id === st.activeTabId)
      if (
        activeTab &&
        (activeTab.conversationId != null || !activeTab.agentTypeProvisional)
      ) {
        inherit = activeTab.agentType
      }
    }
    // A forced agent short-circuits resolution entirely (it outranks the folder
    // default, which `inherit` would lose to) and is never provisional — it is
    // explicit caller intent, not a guess to be corrected once the agent list
    // goes fresh.
    const { agentType: targetAgent, provisional } =
      options?.forceAgent != null
        ? { agentType: options.forceAgent, provisional: false }
        : resolveAgentForFolder(folderId, inherit, options?.folderDefaultAgent)

    const tabId = makeNewConversationTabId()
    const prevState = get()
    // Ordinary entry points reuse only ordinary drafts. Todo-origin drafts
    // retain their own body and associations until explicitly resumed.
    // With several independent drafts, a selector must retain its own target.
    const requestedGroup = requestedDraft
      ? groupOfTab(prevState.groupOf, prevState.groupLayout, requestedDraft.id)
      : undefined
    const targetPlan = planTargetGroupForFolder(
      prevState,
      folderId,
      options?.targetGroup ?? requestedGroup
    )
    if (targetPlan == null) return null
    const { targetGroup } = targetPlan
    const existingTab = reusableDraft(prevState, targetGroup, options)

    if (!existingTab) {
      const newTab: TabItemInternal = {
        id: tabId,
        kind: "conversation",
        folderId,
        conversationId: null,
        agentType: targetAgent,
        title: runtime.labels.newConversation,
        workingDir,
        agentTypeProvisional: provisional,
      }
      set({
        rawTabs: [...prevState.rawTabs, newTab],
        activeTabId: tabId,
        groupOf: { ...prevState.groupOf, [tabId]: targetGroup },
        groupLayout: targetPlan.groupLayout,
        groupFolder: targetPlan.groupFolder,
      })
      recomputeTabs()
      runtime.activateConversationPane()
      if (folder && options?.rememberContext !== false) {
        saveLastNewConversationContext({ kind: "folder", folderId })
      }
      return { tabId, agentType: targetAgent, folderId }
    }

    const folderChanged = existingTab.folderId !== folderId
    const workingDirChanged = existingTab.workingDir !== workingDir
    const agentChanged = existingTab.agentType !== targetAgent
    const provisionalChanged =
      (existingTab.agentTypeProvisional ?? false) !== provisional
    const groupChanged =
      groupOfTab(prevState.groupOf, prevState.groupLayout, existingTab.id) !==
      targetGroup
    if (groupChanged) {
      set({
        groupOf: { ...prevState.groupOf, [existingTab.id]: targetGroup },
        groupLayout: targetPlan.groupLayout,
        groupFolder: targetPlan.groupFolder,
        activeTabId: existingTab.id,
      })
      recomputeTabs()
    }
    const settledState = get()

    if (folderChanged || agentChanged) {
      set({
        draftRetargetRequests: [
          ...settledState.draftRetargetRequests,
          {
            tabId: existingTab.id,
            expectedAgent: existingTab.agentType,
            folderId,
            workingDir,
            agentType: targetAgent,
            provisional,
          },
        ],
      })
      focusTab(existingTab.id)
    } else if (workingDirChanged || provisionalChanged) {
      set({
        rawTabs: settledState.rawTabs.map((tab) =>
          tab.id === existingTab.id
            ? { ...tab, workingDir, agentTypeProvisional: provisional }
            : tab
        ),
        activeTabId: existingTab.id,
      })
      recomputeTabs()
    } else {
      focusTab(existingTab.id)
    }
    runtime.activateConversationPane()
    if (folder && options?.rememberContext !== false) {
      saveLastNewConversationContext({ kind: "folder", folderId })
    }
    // Every branch above leaves the tab on `targetAgent` in `folderId` — either
    // already there, or once its queued retarget lands.
    return { tabId: existingTab.id, agentType: targetAgent, folderId }
  },

  openChatModeTab: (options) => {
    const st = get()
    const requestedDraft = options?.draftTabId
      ? st.rawTabs.find(
          (tab) => tab.id === options.draftTabId && tab.conversationId == null
        )
      : undefined
    if (options?.draftTabId && !requestedDraft) return null
    // Inherit the agent like openNewConversationTab's inherit path.
    const activeTab =
      requestedDraft ?? st.rawTabs.find((x) => x.id === st.activeTabId)
    const inherit =
      activeTab &&
      (activeTab.conversationId != null || !activeTab.agentTypeProvisional)
        ? activeTab.agentType
        : null
    // Same short-circuit as openNewConversationTab: an explicitly forced agent
    // is caller intent and skips resolution.
    const { agentType: targetAgent, provisional } =
      options?.forceAgent != null
        ? { agentType: options.forceAgent, provisional: false }
        : resolveAgentForFolder(0, inherit, null, true)

    const requestedGroup = requestedDraft
      ? groupOfTab(st.groupOf, st.groupLayout, requestedDraft.id)
      : undefined
    const targetPlan = planTargetGroupForFolder(
      st,
      0,
      options?.targetGroup ?? requestedGroup
    )
    if (targetPlan == null) return null
    const { targetGroup } = targetPlan
    const existingDraft = reusableDraft(st, targetGroup, options)
    const needsDisconnect =
      existingDraft != null &&
      !(existingDraft.isChat && existingDraft.folderId === 0)

    const tabId = makeNewConversationTabId()
    if (
      existingDraft &&
      groupOfTab(st.groupOf, st.groupLayout, existingDraft.id) !== targetGroup
    ) {
      set({
        groupOf: { ...st.groupOf, [existingDraft.id]: targetGroup },
        groupLayout: targetPlan.groupLayout,
        groupFolder: targetPlan.groupFolder,
        activeTabId: existingDraft.id,
      })
      recomputeTabs()
    }
    const prevState = get()
    const existingTab = existingDraft

    if (!existingTab) {
      const newTab: TabItemInternal = {
        id: tabId,
        kind: "conversation",
        folderId: 0,
        conversationId: null,
        agentType: targetAgent,
        title: runtime.labels.newConversation,
        workingDir: undefined,
        agentTypeProvisional: provisional,
        isChat: true,
      }
      set({
        rawTabs: [...prevState.rawTabs, newTab],
        activeTabId: tabId,
        groupOf: { ...prevState.groupOf, [tabId]: targetGroup },
        groupLayout: targetPlan.groupLayout,
        groupFolder: targetPlan.groupFolder,
      })
      recomputeTabs()
    } else if (existingTab.isChat && existingTab.folderId === 0) {
      // Already a chat-mode draft. Normally there is nothing to do but focus it
      // — it keeps whatever agent it was on, because `inherit` is only ever a
      // suggestion. A FORCED agent is not: the caller needs this draft to run on
      // that agent (an "ask about this selection" continuing a chat
      // conversation), so re-point it. No explicit disconnect: the connection
      // lifecycle is keyed on the agent and tears the old one down itself, the
      // same way the agent picker's `confirmDraftAgent` relies on.
      if (
        options?.forceAgent != null &&
        (existingTab.agentType !== targetAgent ||
          (existingTab.agentTypeProvisional ?? false) !== provisional)
      ) {
        set({
          activeTabId: existingTab.id,
          rawTabs: prevState.rawTabs.map((tab) =>
            tab.id === existingTab.id
              ? {
                  ...tab,
                  agentType: targetAgent,
                  agentTypeProvisional: provisional,
                }
              : tab
          ),
        })
        recomputeTabs()
      } else {
        focusTab(existingTab.id)
      }
    } else {
      // Existing draft on a real folder: flip it to chat mode SYNCHRONOUSLY
      // (folderId + isChat together), so a send issued before any async teardown
      // can never still create/send in the old folder. The agent is re-resolved
      // for chat mode (no folder default).
      set({
        activeTabId: existingTab.id,
        rawTabs: prevState.rawTabs.map((tab) =>
          tab.id === existingTab.id
            ? {
                ...tab,
                folderId: 0,
                workingDir: undefined,
                isChat: true,
                agentType: targetAgent,
                agentTypeProvisional: provisional,
              }
            : tab
        ),
      })
      recomputeTabs()
    }

    if (needsDisconnect && existingDraft) {
      void runtime.acpDisconnect(existingDraft.id).catch((err) => {
        console.error("[TabStore] disconnect chat-mode draft:", err)
      })
    }
    runtime.activateConversationPane()
    // A reused chat draft that was NOT force-agented keeps its own agent (the
    // focus-only branch above), so report that rather than the resolved one.
    const settledAgent =
      existingTab && existingTab.isChat && existingTab.folderId === 0
        ? options?.forceAgent != null
          ? targetAgent
          : existingTab.agentType
        : targetAgent
    if (options?.rememberContext !== false) {
      saveLastNewConversationContext({ kind: "chat" })
    }
    return {
      tabId: existingTab ? existingTab.id : tabId,
      agentType: settledAgent,
      folderId: 0,
    }
  },

  setChatDraftWorkingDir: (tabId, workingDir) => {
    const prev = get().rawTabs
    const next = prev.map((tab) => {
      if (tab.id !== tabId) return tab
      // Guard against a stale eager-prepare result landing after the draft
      // already bound, retargeted, or left chat mode. Only patch a still-unbound
      // chat draft, and skip a redundant write to keep the reference stable.
      if (
        tab.conversationId != null ||
        tab.isChat !== true ||
        tab.workingDir === workingDir
      ) {
        return tab
      }
      return { ...tab, workingDir }
    })
    if (next.every((tab, i) => tab === prev[i])) return
    set({ rawTabs: next })
    recomputeTabs()
  },

  confirmDraftAgent: (tabId, agentType) => {
    // Real user click — persist the choice into this draft's own memory scope
    // (project folder / chat) so the next new conversation there reuses it.
    const clicked = get().rawTabs.find((t) => t.id === tabId)
    if (clicked && clicked.conversationId == null) {
      saveLastSelectedAgent(
        agentMemoryScopeFor(clicked.folderId, clicked.isChat === true),
        agentType
      )
    }
    const prev = get().rawTabs
    const next = prev.map((t) => {
      if (t.id !== tabId) return t
      if (t.conversationId != null) return t // not a draft
      if (t.agentType === agentType && !t.agentTypeProvisional) return t
      return { ...t, agentType, agentTypeProvisional: false }
    })
    if (next.every((t, i) => t === prev[i])) return
    set({ rawTabs: next })
    recomputeTabs()
  },

  setDraftAgentFromFallback: (tabId, agentType) => {
    const prev = get().rawTabs
    const next = prev.map((t) => {
      if (t.id !== tabId) return t
      if (t.conversationId != null) return t // not a draft
      if (t.agentType === agentType && t.agentTypeProvisional) return t
      return { ...t, agentType, agentTypeProvisional: true }
    })
    if (next.every((t, i) => t === prev[i])) return
    set({ rawTabs: next })
    recomputeTabs()
  },

  addDraftTodoOrigins: (tabId, origins) => {
    const prev = get().rawTabs
    const target = prev.find((tab) => tab.id === tabId)
    if (!target || target.conversationId != null) return
    const todoOrigins = sanitizeTodoOrigins([
      ...(target.todoOrigins ?? []),
      ...origins,
    ])
    if (
      JSON.stringify(todoOrigins) === JSON.stringify(target.todoOrigins ?? [])
    ) {
      return
    }
    set({
      rawTabs: prev.map((tab) =>
        tab.id === tabId ? { ...tab, todoOrigins } : tab
      ),
    })
    recomputeTabs()
  },

  bindConversationTab: (
    tabId,
    conversationId,
    agentType,
    title,
    runtimeConversationId,
    folderId,
    workingDir
  ) => {
    const prevState = get()
    const draft = prevState.rawTabs.find((tab) => tab.id === tabId)
    if (draft && draft.conversationId == null) {
      // The row now owns this conversation. Retire both draft versions and
      // pending idle writes before a later new conversation can adopt them.
      clearMessageInputDraftV2(buildNewConversationDraftStorageKey(tabId))
    }
    const nextTabs = prevState.rawTabs.flatMap((tab) => {
      if (tab.id === tabId) {
        const nextTab: TabItemInternal = {
          ...tab,
          conversationId,
          agentType,
          title: formatConversationTitle(title) || tab.title,
          runtimeConversationId,
          agentTypeProvisional: false,
          ...(folderId != null ? { folderId } : {}),
          ...(workingDir != null ? { workingDir } : {}),
        }
        return [nextTab]
      }
      // Drop any other tab that already represents the same (conversationId,
      // agentType) — conversation IDs are globally unique.
      if (
        tab.conversationId === conversationId &&
        tab.agentType === agentType
      ) {
        return []
      }
      return [tab]
    })

    const activeStillExists =
      prevState.activeTabId != null &&
      nextTabs.some((tab) => tab.id === prevState.activeTabId)
    const boundTab = nextTabs.find((tab) => tab.id === tabId)

    set({
      rawTabs: nextTabs,
      activeTabId: activeStillExists
        ? prevState.activeTabId
        : (boundTab?.id ?? nextTabs[0]?.id ?? null),
    })
    recomputeTabs()
  },

  setTabRuntimeConversationId: (tabId, runtimeConversationId) => {
    const prev = get().rawTabs
    const target = prev.find((tab) => tab.id === tabId)
    if (!target || target.runtimeConversationId === runtimeConversationId) {
      return
    }
    set({
      rawTabs: prev.map((tab) =>
        tab.id === tabId ? { ...tab, runtimeConversationId } : tab
      ),
    })
    recomputeTabs()
  },

  hydrate: (startNewDraft = false) => {
    const state = get()
    if (state.tabsHydrated) return
    const restored: TabItemInternal[] = []
    const groups: Record<string, string> = {}
    for (const group of leafIds(state.groupLayout)) {
      const id = state.groupSelection[group]
      const match = /^conv-(\d+)-(.+)-(\d+)$/.exec(id ?? "")
      if (!match || groups[id]) continue
      groups[id] = group
      restored.push({
        id,
        kind: "conversation",
        folderId: Number(match[1]),
        agentType: match[2],
        conversationId: Number(match[3]),
        title: runtime.labels.loadingConversation,
      })
    }
    const { tabs, groupOf } = mergeRestoredDrafts(restored)
    const active =
      tabs.find((t) => t.id === pendingRestoreActiveTab) ??
      tabs.find((t) => Object.values(state.groupSelection).includes(t.id))
    set({
      rawTabs: tabs,
      groupOf: { ...groups, ...groupOf },
      activeTabId: active?.id ?? tabs[0]?.id ?? null,
      tabsHydrated: true,
    })
    if (startNewDraft && active) {
      const { folders } = useAppWorkspaceStore.getState()
      const folder = folders.find((item) => item.id === active.folderId)
      const options = { freshDraft: true, rememberContext: false }
      if (folder) {
        get().openNewConversationTab(folder.id, folder.path, options)
      } else {
        get().openChatModeTab(options)
      }
    }
    recomputeTabs()
    sweepOrphanDraftKeys(
      () =>
        new Set(
          get()
            .rawTabs.filter((t) => t.conversationId == null)
            .map((t) => t.id)
        )
    )
  },

  reconcileChildSummaries: () => {
    const { conversations, conversationsLoading } =
      useAppWorkspaceStore.getState()
    if (conversationsLoading) return
    const rawTabs = get().rawTabs
    const openChildIds = new Set<number>()
    for (const tab of rawTabs) {
      const id = tab.conversationId
      if (id == null) continue
      if (
        conversationIndex(conversations).has(
          makeConversationTabId(tab.folderId, tab.agentType, id)
        )
      ) {
        continue
      }
      openChildIds.add(id)
    }
    // Prune cached summaries for child tabs that have since closed.
    const prevChild = get().childSummaries
    let prunedChild: Map<number, DbConversationSummary> | null = null
    for (const id of prevChild.keys()) {
      if (!openChildIds.has(id)) {
        prunedChild = prunedChild ?? new Map(prevChild)
        prunedChild.delete(id)
      }
    }
    if (prunedChild) {
      set({ childSummaries: prunedChild })
      recomputeTabs()
    }
    // Seed the open child tabs that aren't cached or already being fetched.
    for (const id of openChildIds) {
      if (get().childSummaries.has(id)) continue
      if (childSummaryInFlight.has(id)) continue
      childSummaryInFlight.add(id)
      const epoch = seedEpoch
      void getFolderConversation(id)
        .then((detail) => {
          if (seedEpoch !== epoch) return
          const buffered = childSeedBuffer.get(id)
          if (buffered?.deleted) return
          if (!get().rawTabs.some((tb) => tb.conversationId === id)) return
          let summary = buffered?.summary ?? detail.summary
          if (buffered?.status != null) {
            summary = { ...summary, status: buffered.status }
          }
          const nextChild = new Map(get().childSummaries)
          nextChild.set(id, summary)
          set({ childSummaries: nextChild })
          recomputeTabs()
        })
        .catch(() => {
          // Leave unseeded (e.g. deleted) — a later pass or live event retries.
        })
        .finally(() => {
          if (seedEpoch !== epoch) return
          childSummaryInFlight.delete(id)
          childSeedBuffer.delete(id)
        })
    }
  },

  handleChildConversationChange: (change) => {
    if (change.kind === "deleted") {
      const tab = get().rawTabs.find(
        (item) => item.conversationId === change.id
      )
      if (tab) get().closeTab(tab.id, { recordForReopen: false })
    }
    const id = change.kind === "upsert" ? change.summary.id : change.id
    if (get().childSummaries.has(id)) {
      if (change.kind === "upsert") {
        const summary = change.summary
        const prev = get().childSummaries
        if (!prev.has(summary.id)) return
        const next = new Map(prev)
        next.set(summary.id, summary)
        set({ childSummaries: next })
        recomputeTabs()
      } else if (change.kind === "status") {
        const prev = get().childSummaries
        const cur = prev.get(change.id)
        if (!cur || cur.status === change.status) return
        const next = new Map(prev)
        next.set(change.id, { ...cur, status: change.status })
        set({ childSummaries: next })
        recomputeTabs()
      } else {
        const prev = get().childSummaries
        if (!prev.has(change.id)) return
        const next = new Map(prev)
        next.delete(change.id)
        set({ childSummaries: next })
        recomputeTabs()
      }
      return
    }
    // Seed for this id is still in flight — accumulate into the pending buffer.
    if (childSummaryInFlight.has(id)) {
      const pending = childSeedBuffer.get(id) ?? {}
      if (change.kind === "deleted") {
        pending.deleted = true
      } else if (!pending.deleted) {
        if (change.kind === "upsert") {
          pending.summary = change.summary
          pending.status = undefined
        } else {
          pending.status = change.status
        }
      }
      childSeedBuffer.set(id, pending)
    }
  },

  handleChildReconnect: () => {
    seedEpoch += 1
    childSummaryInFlight.clear()
    childSeedBuffer.clear()
    if (get().childSummaries.size !== 0) {
      set({ childSummaries: new Map() })
      recomputeTabs()
    }
    set({ reseedTick: get().reseedTick + 1 })
  },

  correctDraftAgents: () => {
    const candidates = get().rawTabs.filter((tab) => {
      if (tab.conversationId != null) return false
      if (tab.agentTypeProvisional) return true
      if (!runtime.sortedAvailableAgents.includes(tab.agentType)) return true
      return false
    })
    if (candidates.length === 0) return

    for (const tab of candidates) {
      void (async () => {
        const { agentType: newAgent } = resolveAgentForFolder(
          tab.folderId,
          null,
          undefined,
          tab.isChat === true
        )
        const current = get().rawTabs.find((t) => t.id === tab.id)
        if (!current || current.conversationId != null) return

        if (current.agentType === newAgent) {
          if (!current.agentTypeProvisional) return
          const prev = get().rawTabs
          const next = prev.map((t) =>
            t.id === tab.id &&
            t.conversationId == null &&
            t.agentTypeProvisional
              ? { ...t, agentTypeProvisional: false }
              : t
          )
          if (next.every((t, i) => t === prev[i])) return
          set({ rawTabs: next })
          recomputeTabs()
          return
        }

        const expectedAgent = current.agentType
        try {
          await runtime.acpDisconnect(tab.id)
        } catch (err) {
          console.error("[TabStore] correct provisional disconnect:", err)
        }

        const prev = get().rawTabs
        const target = prev.find((t) => t.id === tab.id)
        if (!target) return
        if (target.conversationId != null) return
        if (
          target.agentType !== expectedAgent &&
          !target.agentTypeProvisional
        ) {
          return
        }
        set({
          rawTabs: prev.map((t) =>
            t.id === tab.id
              ? { ...t, agentType: newAgent, agentTypeProvisional: false }
              : t
          ),
        })
        recomputeTabs()
      })()
    }
  },

  recoverActiveContext: () => {
    const hint = loadLastActiveContext()
    if (hint?.isChat) {
      get().openChatModeTab({ rememberContext: false })
      return
    }
    const folders = useAppWorkspaceStore.getState().folders
    if (hint) {
      const f = folders.find((x) => x.id === hint.folderId)
      if (f) {
        get().openNewConversationTab(f.id, f.path, { rememberContext: false })
        return
      }
    }
    const first = folders[0]
    if (first) {
      get().openNewConversationTab(first.id, first.path, {
        rememberContext: false,
      })
      return
    }
    get().openChatModeTab({ rememberContext: false })
  },

  consumeDraftRetargets: () => {
    const consumedRequests = get().draftRetargetRequests
    if (consumedRequests.length === 0) return

    const prev = get().draftRetargetRequests
    const matchesPrefix = consumedRequests.every(
      (request, index) => prev[index] === request
    )
    if (matchesPrefix) {
      set({
        draftRetargetRequests: prev.slice(consumedRequests.length),
      })
    }

    for (const request of consumedRequests) {
      void (async () => {
        try {
          await runtime.acpDisconnect(request.tabId)
        } catch (err) {
          console.error("[TabStore] disconnect draft tab:", err)
        }

        const rawTabs = get().rawTabs
        const target = rawTabs.find((tab) => tab.id === request.tabId)
        if (!target) return
        if (target.conversationId != null) return
        if (
          target.agentType !== request.expectedAgent &&
          !target.agentTypeProvisional
        ) {
          return
        }
        set({
          rawTabs: rawTabs.map((tab) =>
            tab.id === request.tabId
              ? {
                  ...tab,
                  folderId: request.folderId,
                  workingDir: request.workingDir,
                  agentType: request.agentType,
                  agentTypeProvisional: request.provisional,
                  isChat: false,
                }
              : tab
          ),
        })
        recomputeTabs()
      })()
    }
  },

  syncActiveFolderId: () => {
    const st = get()
    const activeTab = st.rawTabs.find((t) => t.id === st.activeTabId) ?? null
    useAppWorkspaceStore
      .getState()
      .setActiveFolderId(activeTab?.folderId ?? null)
  },

  persistLastActiveContext: () => {
    const st = get()
    if (!st.tabsHydrated) return
    const active = st.rawTabs.find((t) => t.id === st.activeTabId)
    if (!active) return
    if (active.conversationId == null) {
      saveLastActiveContext({
        folderId: active.folderId,
        isChat: active.isChat === true,
      })
    } else {
      clearLastActiveContext()
    }
  },

  setLabels: (labels) => {
    runtime.labels = labels
    recomputeTabs()
  },

  setSideEffects: (deps) => {
    runtime.activateConversationPane = deps.activateConversationPane
    runtime.acpDisconnect = deps.acpDisconnect
  },

  setAgentAvailability: (sortedTypes, fresh) => {
    runtime.sortedAvailableAgents = sortedTypes
    runtime.agentsFresh = fresh
  },
}))

/**
 * Correction / recovery are one-shot per session (module flags). `TabProvider`
 * calls these gate wrappers when their conditions flip, replacing the former
 * `correctionRanRef` / `recoveryRanRef`.
 */
export function runCorrectionOnce() {
  if (correctionRan) return
  correctionRan = true
  useTabStore.getState().correctDraftAgents()
}

export function runRecoveryOnce() {
  if (recoveryRan) return
  recoveryRan = true
  useTabStore.getState().recoverActiveContext()
}

/**
 * Drop restored drafts whose folder no longer exists (deleted while the app was
 * closed, so no `closeTabsByFolder` ever ran). Folder-blind at hydrate time by
 * design — hydration must not wait on the folder list — so this runs once the
 * folders land, and `applyGroupInvariants` collapses any group it empties.
 * Chat drafts are folderless (`folderId` 0) and always survive.
 */
export function pruneOrphanDraftsOnce() {
  if (orphanDraftPruneRan) return
  orphanDraftPruneRan = true
  const st = useTabStore.getState()
  const { allFolders } = useAppWorkspaceStore.getState()
  const orphaned = st.rawTabs.filter(
    (tab) =>
      tab.conversationId == null &&
      tab.isChat !== true &&
      !allFolders.some((folder) => folder.id === tab.folderId)
  )
  if (orphaned.length === 0) return
  const orphanIds = new Set(orphaned.map((tab) => tab.id))
  const next = st.rawTabs.filter((tab) => !orphanIds.has(tab.id))
  useTabStore.setState({
    rawTabs: next,
    activeTabId:
      st.activeTabId != null && orphanIds.has(st.activeTabId)
        ? (next[0]?.id ?? null)
        : st.activeTabId,
  })
  for (const tab of orphaned) {
    clearMessageInputDraftV2(buildNewConversationDraftStorageKey(tab.id))
  }
  recomputeTabs()
}

// Recompute `tabs` whenever the app-workspace `conversations` list changes (any
// agent's turn start/stop): titles/status decorate from it. Reference reuse in
// recomputeTabs keeps the array stable when no open tab is affected.
useAppWorkspaceStore.subscribe(() => {
  const c = useAppWorkspaceStore.getState().conversations
  if (c !== lastConversations) {
    lastConversations = c
    recomputeTabs()
  }
})

/** All tab actions as a shallow-stable object. Actions never change identity, so
 *  this hook never triggers a re-render — consumers that only dispatch use it
 *  instead of subscribing to any state slice. */
export function useTabActions() {
  return useTabStore(
    useShallow((s) => ({
      openTab: s.openTab,
      closeTab: s.closeTab,
      closeConversationTab: s.closeConversationTab,
      openDraftAfterConversationDelete: s.openDraftAfterConversationDelete,
      closeTabsByFolder: s.closeTabsByFolder,
      switchTab: s.switchTab,
      splitTab: s.splitTab,
      openFolderInSplit: s.openFolderInSplit,
      closeGroup: s.closeGroup,
      closePane: s.closePane,
      restorePaneDraft: s.restorePaneDraft,
      resizeGroupSplit: s.resizeGroupSplit,
      updateTabDrag: s.updateTabDrag,
      endTabDrag: s.endTabDrag,
      openNewConversationTab: s.openNewConversationTab,
      openChatModeTab: s.openChatModeTab,
      setChatDraftWorkingDir: s.setChatDraftWorkingDir,
      confirmDraftAgent: s.confirmDraftAgent,
      setDraftAgentFromFallback: s.setDraftAgentFromFallback,
      addDraftTodoOrigins: s.addDraftTodoOrigins,
      bindConversationTab: s.bindConversationTab,
      setTabRuntimeConversationId: s.setTabRuntimeConversationId,
    }))
  )
}

/**
 * Restore pristine state (store + module coordination vars + injected runtime).
 * Used by tests, and by the backend-scoped reset registry if a realm's backend
 * identity ever changes (an invariant-violating transition that does not occur
 * today — see `RemoteConnectionGate`). In normal operation the store lives for
 * the window's lifetime and is never reset.
 */
export function resetTabStore() {
  if (groupPersistTimer) {
    clearTimeout(groupPersistTimer)
    groupPersistTimer = null
  }
  viewsWithWork.clear()
  retainedPaneKeys.clear()
  lastGroupBlob = null
  childSummaryInFlight.clear()
  childSeedBuffer.clear()
  seedEpoch = 0
  correctionRan = false
  recoveryRan = false
  orphanDraftPruneRan = false
  runtime = defaultRuntime()
  lastConversations = useAppWorkspaceStore.getState().conversations
  // Merge (not replace) so the action methods are preserved; only the data
  // fields reset to their initial values.
  useTabStore.setState(initialTabState())
}

// Reset this backend-scoped store on any (currently-unreachable) in-realm
// backend switch. See `backend-scoped-store-reset.ts`.
registerBackendScopedStoreReset(resetTabStore)
