"use client"

import { CodexFollowupContext } from "@/components/ai-elements/codex-followup"
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileCode,
  FileImage,
  FileText,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  SquarePen,
  X,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import {
  getCachedSelectors,
  useAcpActions,
  useAcpEvent,
} from "@/contexts/acp-connections-context"
import { useConversationSelectorPreview } from "@/hooks/use-conversation-selector-preview"
import { useDraftAgentStatus } from "@/hooks/use-acp-agents"
import { useDraftStartupReady } from "@/hooks/use-draft-startup-ready"
import { useActiveFolder } from "@/contexts/active-folder-context"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { useTabActions, useTabStore } from "@/contexts/tab-context"
import {
  groupOfTab,
  isReparentUnmount,
  reparentedViewRuntimeConversationId,
  trackConversationView,
  isPaneRetained,
  setPaneWorking,
} from "@/stores/tab-store"
import { canSteerNatively } from "@/lib/steering-policy"
import { computeRects, leafIds } from "@/lib/tab-group-layout"
import { useConversationRetention } from "@/hooks/use-conversation-retention"
import { useConversationUnreadStore } from "@/stores/conversation-unread-store"
import {
  getConversationTabRetention,
  isProtectedConversation,
} from "@/lib/conversation-tab-retention"
import { useTaskContext } from "@/contexts/task-context"
import { cn, copyTextToClipboard, randomUUID } from "@/lib/utils"
import { buildAskPrompt, buildQuotedMarkdown } from "@/lib/message-quote"
import {
  ASK_SELECTION_PARKED_EVENT,
  consumeAskSelectionPrompts,
  parkAskSelectionPrompt,
  type AskSelectionParkedDetail,
} from "@/lib/ask-selection-handoff"
import { useConnectionLifecycle } from "@/hooks/use-connection-lifecycle"
import { useConnection } from "@/hooks/use-connection"
import { useMessageQueue, type QueuedMessage } from "@/hooks/use-message-queue"
import { MessageListView } from "@/components/message/message-list-view"
import {
  GoalControlProvider,
  type GoalControlValue,
} from "@/components/message/goal-control-context"
import { useAdvertisedGoalActions } from "@/hooks/use-goal-actions"
import { ConversationShell } from "@/components/chat/conversation-shell"
import { SessionConfigStaleBanner } from "@/components/chat/session-config-stale-banner"
import { PiProjectTrustBanner } from "@/components/chat/pi-project-trust-banner"
import { FeedbackNotesDisplay } from "@/components/chat/feedback-notes-display"
import { FeedbackDialog } from "@/components/chat/feedback-dialog"
import { AgentDiagnosticsDialog } from "@/components/settings/agent-diagnostics-dialog"
import { useFeedbackEnabled } from "@/hooks/use-feedback-enabled"
import { useSessionFeedback } from "@/hooks/use-session-feedback"
import { recoverFirstPrompt } from "@/lib/first-prompt-recovery"
import { RestartRecovery } from "./restart-recovery"
import { useAgentHandoff } from "./agent-handoff"
import { AgentSelector } from "@/components/chat/agent-selector"
import { ChatInput } from "@/components/chat/chat-input"
import { WelcomeHero } from "@/components/chat/welcome-hero"
import { QuickActions } from "@/components/chat/quick-actions"
import type {
  ComposerDraftHandle,
  ComposerInjectContent,
} from "@/components/chat/message-input"
import { GroupSplitHandle } from "@/components/conversations/group-split-handle"
import {
  OverlayHostHiddenProvider,
  useOverlayHostHidden,
} from "@/components/ui/overlay-host-hidden"
import { ScrollArea } from "@/components/ui/scroll-area"
import { TabDragGhost } from "@/components/tabs/tab-drag-ghost"
import { useCollapseSidebarOnNavigate } from "@/hooks/use-collapse-sidebar-on-navigate"
import { useIsMobile } from "@/hooks/use-mobile"
import { onTransportReconnect } from "@/lib/platform"
import {
  acpFork,
  acpStopAsyncTask,
  createChatConversation,
  createChatDir,
  createConversation,
  getFolderConversation,
  openSettingsWindow,
} from "@/lib/api"
import { isWindowedDetail } from "@/lib/turn-window"
import {
  flushRetryDelayMs,
  isConnectionReady,
  shouldQueueDirectSend,
  shouldRejectDuplicateCreate,
} from "@/lib/queue-flush"
import { TurnBusyError, isNoActiveTurnRejection } from "@/lib/turn-busy"
import { prepareQueuedPrompt } from "@/lib/queued-prompt"
import {
  getWebConnectionSnapshot,
  reconnectWebNow,
} from "@/lib/transport/web-connection-store"
import { toErrorMessage } from "@/lib/app-error"
import { userPromptHistory } from "@/lib/composer-history"
import {
  claimRuntimeSession,
  getConversationIdByExternalIdFromStore,
  getRuntimeSession,
  getTimelineTurns,
  releaseRuntimeSession,
  useConversationRuntimeActions,
  useConversationRuntimeStore,
} from "@/stores/conversation-runtime-store"
import { useShallow } from "zustand/react/shallow"
import { useConversationDetail } from "@/hooks/use-conversation-detail"
import {
  buildSteerPayload,
  extractUserImagesFromDraft,
  getPromptDraftDisplayText,
  getPromptDraftMessageText,
} from "@/lib/prompt-draft"
import {
  type AgentType,
  type ContentBlock,
  type EventEnvelope,
  type MessageTurn,
  type PlanApprovalAnswer,
  type PromptDraft,
  type PromptInputBlock,
  type QuestionAnswer,
  type UserMessageBlock,
} from "@/lib/types"
import { useRouter } from "next/navigation"
import {
  lastUserPromptText,
  type SessionFailureAction,
} from "@/lib/session-failures"
import { contentBlocksFromUserMessage } from "@/lib/user-message-blocks"
import { getAgentLabel } from "@/lib/custom-agents"
import {
  applySavedModePreference,
  getSavedModeId,
  saveConfigPreference,
  saveModePreference,
} from "@/lib/selector-prefs-storage"
import {
  adoptLegacyNewConversationDraft,
  buildConversationDraftStorageKey,
  buildNewConversationDraftStorageKey,
  moveMessageInputDraft,
} from "@/lib/message-input-draft"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  exportAsHtml,
  exportAsImage,
  exportAsMarkdown,
  ExportTooLongError,
} from "@/lib/export-conversation"
import { useExportLabels } from "@/lib/use-export-labels"
import { resolveActiveSessionDetails } from "./active-session-details"
import { ConversationDetailHeader } from "./conversation-detail-header"
import { SessionDetailsDialog } from "./session-details-dialog"

interface ConversationTabViewProps {
  tabId: string
  conversationId: number | null
  agentType: AgentType
  workingDir?: string
  isActive: boolean
  reloadSignal: number
  /** The split group this view is rendered under. Used ONLY to tell a
   *  reparent (the tab moved to another group — remount, keep the connection)
   *  apart from a real teardown (pane switch / route change — disconnect). */
  groupId: string
  /** Set for one handoff render before a hidden idle owner UI unmounts. */
  preserveIdleOwnerOnUnmount?: boolean
  onSendPendingChange: (delta: number) => void
  messageQueue: ReturnType<typeof useMessageQueue>
}

function buildOptimisticUserTurnFromDraft(
  draft: PromptDraft,
  attachedResourcesFallback: string,
  id = `optimistic-${randomUUID()}`,
  timestamp = new Date().toISOString()
): MessageTurn {
  // `draft.displayText` is the composer's full Markdown, which already renders
  // every inline file/resource badge as a `[label](uri)` link (see
  // `referenceToMarkdown`). Re-appending the resource blocks here would duplicate
  // each attached file in the optimistic bubble, so the display text is used
  // as-is — images are the only out-of-band content left to add as blocks.
  const text = getPromptDraftMessageText(draft, attachedResourcesFallback)

  const blocks: ContentBlock[] = []
  for (const image of extractUserImagesFromDraft(draft)) {
    blocks.push({
      type: "image",
      data: image.data,
      mime_type: image.mime_type,
      uri: image.uri ?? null,
    })
  }
  if (text) blocks.push({ type: "text", text })

  return {
    id,
    role: "user",
    blocks,
    timestamp,
  }
}

/** Build a user `MessageTurn` from a broadcast `user_message` (event or
 *  snapshot `pending_user_message`). Used by cross-client VIEWERS to render the
 *  sender's prompt. The turn `id` is the broadcast `message_id` so the runtime
 *  reducer can dedup it idempotently. */
function buildUserTurnFromMessageBlocks(
  messageId: string,
  blocks: UserMessageBlock[]
): MessageTurn {
  return {
    id: messageId,
    role: "user",
    blocks: contentBlocksFromUserMessage(blocks),
    timestamp: new Date().toISOString(),
  }
}

function buildVirtualConversationId(seed: string): number {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0
  }
  const normalized = Math.abs(hash) + 1
  return -normalized
}

const ConversationTabView = memo(function ConversationTabView({
  tabId,
  conversationId,
  agentType,
  workingDir,
  isActive,
  reloadSignal,
  groupId,
  preserveIdleOwnerOnUnmount,
  onSendPendingChange,
  messageQueue,
}: ConversationTabViewProps) {
  const t = useTranslations("Folder.conversation")
  const tCmp = useTranslations("Folder.chat.messageInput")
  const tWelcome = useTranslations("Folder.chat.welcomeInputPanel")
  const tDiag = useTranslations("DiagnosticsSettings")
  const sharedT = useTranslations("Folder.chat.shared")
  const tMessageList = useTranslations("Folder.chat.messageList")
  const tAsyncTasks = useTranslations("Folder.chat.asyncTasks")
  const refreshConversations = useAppWorkspaceStore(
    (s) => s.refreshConversations
  )
  const upsertFolder = useAppWorkspaceStore((s) => s.upsertFolder)
  // Subscribe to ONLY this tab's own row (identified by `tabId`), not the whole
  // `tabs` array — so a sibling tab changing, or a tab-switch (isActive rides in
  // as a prop), never re-renders this keep-alive panel. `find` returns the same
  // object reference across derives until this tab itself changes.
  const ownTab = useTabStore(
    (s) => s.tabs.find((tab) => tab.id === tabId) ?? null
  )
  // Resolve this panel's folder from ITS OWN tab, not the global active folder.
  // A keep-alive panel for a background tab must NOT re-render when the active
  // tab switches to a different folder. For the active tab this equals the old
  // `activeFolderId` (which is itself derived from the active tab's folderId via
  // `syncActiveFolderId`); it also avoids the brief post-switch window where the
  // global `activeFolderId` still lags on the previous tab's folder (same
  // rationale as the per-tab `workingDir` used for the connection below).
  const ownFolderId = ownTab?.folderId ?? null
  const folder = useAppWorkspaceStore((s) =>
    ownFolderId != null
      ? (s.allFolders.find((f) => f.id === ownFolderId) ?? null)
      : null
  )
  const folderId = ownFolderId ?? 0
  const {
    bindConversationTab,
    setChatDraftWorkingDir,
    setTabRuntimeConversationId,
    openNewConversationTab,
    closeTab,
    confirmDraftAgent,
    setDraftAgentFromFallback,
  } = useTabActions()
  const {
    appendOptimisticTurn,
    removeOptimisticTurn,
    appendViewerUserTurn,
    completeTurn,
    refetchDetail,
    syncTurnMetadata,
    setAcpLoadError,
    setDbConversationId,
    setExternalId,
    setLiveMessage,
    setPendingCleanup,
    setSyncState,
  } = useConversationRuntimeActions()
  const acpActions = useAcpActions()

  // Stable runtime session key — set once at mount, never changes.
  // For new conversations this is a virtual (negative) ID; for existing
  // conversations opened from the sidebar it equals the real DB ID. A view
  // remounted by a reparent carries on with its predecessor's key, which for a
  // tab that started as a draft is still the virtual one (see
  // `reparentedViewRuntimeConversationId`).
  const [effectiveConversationId] = useState(
    () =>
      reparentedViewRuntimeConversationId(useTabStore.getState(), tabId) ??
      conversationId ??
      buildVirtualConversationId(`draft-${tabId}`)
  )
  useEffect(
    () => trackConversationView(tabId, groupId, effectiveConversationId),
    [tabId, groupId, effectiveConversationId]
  )
  const [createdConversationId, setCreatedConversationId] = useState<
    number | null
  >(null)
  const dbConversationId = conversationId ?? createdConversationId
  const [draftAgentType, setDraftAgentType] = useState<AgentType>(agentType)
  const originalAgent = conversationId != null ? agentType : draftAgentType
  const handoff = useAgentHandoff(tabId, dbConversationId, originalAgent)
  const relay = handoff.preview
  const selectedAgent = relay?.agent ?? originalAgent
  const preparingHandoff = Boolean(relay || handoff.loading)
  const destinationId = relay ? relay.target : dbConversationId
  // Seed from localStorage so the React state reflects the user's saved
  // mode for this agent immediately on mount. Without this seed, a reuse-
  // path connect (idle window after a refresh, before the agent is GC'd)
  // would silently fall back to whatever `current_mode_id` the backend
  // happens to be on: `handleModeChange` updates only React state and
  // localStorage, not the agent — the agent gets synced inside
  // `handleSend` by diffing `modeId` against `modes.current_mode_id`.
  // A null seed here means that diff is "agent default vs null", which
  // resolves the displayed mode through `conn.modes.current_mode_id`
  // and never triggers the catch-up `setMode`.
  const [sourceModeId, setModeId] = useState<string | null>(() =>
    getSavedModeId(agentType)
  )
  // Preview mode changes belong to the target only. Cancelling the handoff
  // immediately restores the active conversation's original choice.
  const [previewMode, setPreviewMode] = useState<{
    agent: AgentType
    id: string
  } | null>(null)
  const modeId = relay
    ? previewMode?.agent === relay.agent
      ? previewMode.id
      : getSavedModeId(relay.agent)
    : sourceModeId
  const [sendSignal, setSendSignal] = useState(0)
  const [composerDiagnosticsOpen, setComposerDiagnosticsOpen] = useState(false)
  const [agentConnectError, setAgentConnectError] = useState<string | null>(
    null
  )
  const [selectorPrefsEpoch, setSelectorPrefsEpoch] = useState(0)
  const [hasSentMessage, setHasSentMessage] = useState(() =>
    messageQueue.queue.some((item) => item.submittedAt)
  )
  // One inbox for everything pushed into this tab's composer from outside it:
  // welcome-page quick actions (replace) and quoted transcript selections
  // (append). Exactly one composer is mounted at a time — the welcome one or the
  // docked one — so a single slot can serve both.
  const [composerInject, setComposerInject] =
    useState<ComposerInjectContent | null>(null)
  const composerDraftRef = useRef<ComposerDraftHandle>(null)

  const hasPersistedConversation = dbConversationId != null

  // Keep the real composer, cached selectors and local queue available on the
  // first render. History and already submitted prompts never wait for a frame.
  const startupReady = useDraftStartupReady(
    !hasPersistedConversation && !hasSentMessage
  )

  // Folderless chat drafts need a scratch directory before ACP can start.
  const isChatDraft = useMemo(
    () => ownTab?.isChat === true && !hasPersistedConversation,
    [ownTab, hasPersistedConversation]
  )

  // Expose the runtime session key to the tab so composer/aux-panel consumers
  // read the same store entry as this view. A newly-created conversation keeps
  // its virtual id for this mount. If the view later remounts, however, its
  // stable id is now the persisted conversation id; replace the stale virtual
  // id left on the tab or footer metrics keep reading an abandoned store entry.
  useEffect(() => {
    if (effectiveConversationId !== conversationId) {
      setTabRuntimeConversationId(tabId, effectiveConversationId)
    } else if (
      conversationId != null &&
      ownTab?.runtimeConversationId != null &&
      ownTab.runtimeConversationId !== conversationId
    ) {
      setTabRuntimeConversationId(tabId, conversationId)
    }
  }, [
    tabId,
    effectiveConversationId,
    conversationId,
    ownTab?.runtimeConversationId,
    setTabRuntimeConversationId,
  ])

  // Clear pendingCleanup when tab is (re)opened, and take the session back from
  // a release the view just before this one scheduled on it.
  useEffect(() => {
    claimRuntimeSession(effectiveConversationId)
    setPendingCleanup(effectiveConversationId, false)
  }, [effectiveConversationId, setPendingCleanup])

  const latestReloadSignal = useRef(reloadSignal)
  const pendingReloadState = useRef<{
    signal: number
    sawLoading: boolean
  } | null>(null)
  const dbConvIdRef = useRef<number | null>(conversationId)
  const mountedRef = useRef(true)
  const selectedAgentRef = useRef(selectedAgent)
  const createConversationPendingRef = useRef(false)
  const firstPromptAcceptedRef = useRef(false)
  const firstPromptRetryRef = useRef(false)
  const [creatingConversation, setCreatingConversation] = useState(false)
  // Single-flight guard for the eager scratch-dir prepare (on chat-mode select).
  const prepareChatDirPendingRef = useRef(false)
  const sessionIdRef = useRef<string | null>(null)
  const syncCancelRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    dbConvIdRef.current = dbConversationId
    // Bind the DB row id onto the runtime session when the two ids diverge
    // (draft-started tab: virtual runtime key, row created on first send).
    // `refetchDetail` on the runtime key fetches with this binding — without
    // it, a settle-driven refetch (background task finished) asks the backend
    // for the virtual id and silently fails, leaving stale live turns on
    // screen forever.
    if (
      dbConversationId != null &&
      dbConversationId !== effectiveConversationId
    ) {
      setDbConversationId(effectiveConversationId, dbConversationId)
    }
  }, [dbConversationId, effectiveConversationId, setDbConversationId])

  useEffect(() => {
    selectedAgentRef.current = selectedAgent
  }, [selectedAgent])

  // Prepare the scratch dir after the welcome screen paints, without waiting
  // for the first send.
  // Filesystem-only (writes no DB rows), so the lazy-conversation invariant
  // holds; the first send reuses this dir via createChatConversation(existingDir),
  // keeping the connection's cwd put across the bind. Single-flight and
  // self-disarming: once workingDir lands the guard flips false. openChatModeTab
  // clears workingDir on re-entry, so a fresh dir is prepared each time.
  useEffect(() => {
    if (!startupReady || !isActive || !isChatDraft || workingDir) return
    if (prepareChatDirPendingRef.current) return
    prepareChatDirPendingRef.current = true
    void (async () => {
      try {
        const res = await createChatDir()
        if (mountedRef.current) {
          setChatDraftWorkingDir(tabId, res.path)
        }
      } catch (e) {
        // The composer is gated on a live connection (no offline compose), and
        // the connection needs this scratch dir. If the mkdir fails the draft
        // would otherwise sit with a permanently disabled composer and no
        // explanation — surface it on the welcome screen's error banner so the
        // user can re-enter chat mode to retry.
        console.error("[ConversationTabView] prepare chat dir:", e)
        if (mountedRef.current) {
          setAgentConnectError(tWelcome("prepareSessionFailed"))
        }
      } finally {
        prepareChatDirPendingRef.current = false
      }
    })()
  }, [
    startupReady,
    isActive,
    isChatDraft,
    workingDir,
    tabId,
    setChatDraftWorkingDir,
    tWelcome,
  ])

  // Sync the agentType prop into draftAgentType for draft tabs. The prop
  // changes when openNewConversationTab re-points an existing draft at a
  // different folder's default agent (or when any other external mutation
  // updates tab.agentType). Without this mirror, the local draftAgentType
  // would stay frozen at its mount value and the UI/connection would not
  // follow. Persisted conversations read agentType directly from the prop
  // via selectedAgent, so they are unaffected.
  useEffect(() => {
    if (conversationId != null) return
    if (agentType === selectedAgentRef.current) return
    setDraftAgentType(agentType)
    setModeId(getSavedModeId(agentType))
    setAgentConnectError(null)
  }, [agentType, conversationId])

  const {
    detail,
    loading: detailLoading,
    error: detailError,
    acpLoadError,
  } = useConversationDetail(effectiveConversationId)

  // Subscribe to only the fields this panel actually reads from its runtime
  // session — NOT the whole session object. The live-message sink rewrites the
  // session object on every streaming batch (~60/s, via SET_LIVE_MESSAGE); a
  // whole-object selector here would re-render this keep-alive panel (and the
  // composer subtree it wraps) on every streaming token, even though neither of
  // these two fields changes mid-stream. `useShallow` keeps the returned slice
  // reference-stable across batches, so the panel re-renders only when one of
  // them actually changes. (message-list-view subscribes to the session's
  // liveMessage separately to render the live stream; the context indicator
  // reads its own session stats from the runtime store directly.)
  const { externalId: runtimeExternalId, syncState: runtimeSyncState } =
    useConversationRuntimeStore(
      useShallow((s) => {
        const session = s.byConversationId.get(effectiveConversationId)
        return {
          externalId: session?.externalId ?? null,
          syncState: session?.syncState ?? "idle",
        }
      })
    )

  // Session id passed to acp_connect. `runtimeExternalId` is the single
  // resolution point, NOT a fallback behind `detail`: it is fed by BOTH
  // sources — the effect below writes `detail.summary.external_id` into it
  // whenever the DB value changes, and the `connSessionId` effect writes the
  // live session id — so it is always the more recently established of the
  // two. `detail` remains as the fallback for the first render after a cold
  // open, before that effect has run.
  //
  // The `detail` fallback still matters for tabs that started as a new
  // conversation: their `effectiveConversationId` is locked to a virtual
  // negative id (line 186's useState initializer runs once),
  // useConversationDetail skips fetching for virtual ids, and `detail` stays
  // null forever — there, `runtimeExternalId` is the ONLY source, and without
  // it every reconnect passes sessionId=undefined → backend takes session/new
  // → DB.external_id is overwritten on the next prompt → original sid
  // orphaned, agent loses prior context.
  const externalId = relay
    ? (relay.sessionId ?? undefined)
    : (runtimeExternalId ?? detail?.summary.external_id ?? undefined)
  // For persisted conversations opened from the sidebar, wait until the
  // session's external_id has been resolved before auto-connecting.
  // Otherwise the auto-connect effect fires with sessionId=undefined and
  // the backend falls back to session/new, orphaning the historical
  // context. cline doesn't support session resume, so it connects
  // immediately regardless.
  const awaitingHistoricalSessionId =
    hasPersistedConversation && selectedAgent !== "cline" && detailLoading
  // Install status of the currently selected agent. An agent can be enabled and
  // platform-available yet have no CLI/SDK installed; selecting one can never
  // connect. Rather than firing a doomed (and racy) auto-connect whose only
  // outcome is a transient "not installed" toast, we skip the connect and
  // surface a persistent install prompt instead (see composerBlockedMessage).
  const {
    canStart: canStartDraft,
    canQueue: canQueueDraft,
    notInstalled: selectedAgentNotInstalled,
    isAcpAdapter: selectedAgentIsAcpAdapter,
  } = useDraftAgentStatus(
    selectedAgent,
    ownTab?.agentType === selectedAgent && !ownTab.agentTypeProvisional
  )
  const canAutoConnect =
    (hasPersistedConversation || canStartDraft) &&
    !awaitingHistoricalSessionId &&
    !(hasPersistedConversation && detailError) &&
    !(hasPersistedConversation && acpLoadError)
  const canQueueSubmission = hasPersistedConversation
    ? canAutoConnect || awaitingHistoricalSessionId
    : canQueueDraft
  // Draft composer text is keyed PER TAB while unbound: each split group has its
  // own draft, and a single shared key made them overwrite each other. The key
  // survives restarts with the tab id (persisted in the group blob).
  const draftStorageKey = useMemo(() => {
    if (dbConversationId != null) {
      return buildConversationDraftStorageKey(dbConversationId)
    }
    return buildNewConversationDraftStorageKey(tabId)
  }, [dbConversationId, tabId])
  // One-shot handover of the pre-per-tab shared draft, so an in-flight draft
  // isn't stranded by the upgrade (no-ops for every later draft tab).
  useEffect(() => {
    if (dbConversationId != null) return
    adoptLegacyNewConversationDraft(draftStorageKey)
  }, [dbConversationId, draftStorageKey])
  // Use the per-tab workingDir (derived from the tab's own folderId by the
  // parent) rather than the active folder's path — otherwise switching tabs
  // briefly exposes the previous folder's path to the ACP auto-connect
  // effect, and the connection sticks with the wrong cwd.
  const workingDirForConnection =
    relay?.folder?.path ?? workingDir ?? folder?.path

  const {
    conn,
    modeLoading,
    configOptionsLoading,
    selectorsLoading,
    autoConnectError,
    handleFocus,
    handleSend: lifecycleSend,
    handleSetConfigOption,
    handleCancel,
    handleRespondPermission,
  } = useConnectionLifecycle({
    contextKey: tabId,
    agentType: selectedAgent,
    isActive: isActive && startupReady && canAutoConnect,
    anticipateConnect:
      isActive &&
      awaitingHistoricalSessionId &&
      workingDirForConnection != null,
    workingDir: workingDirForConnection,
    sessionId:
      dbConversationId != null && selectedAgent !== "cline"
        ? externalId
        : undefined,
    // Drives cross-client viewer discovery: when another client is already
    // live on this conversation, attach to its connection instead of spawning.
    conversationId: destinationId ?? undefined,
    preparing: isActive && awaitingHistoricalSessionId,
    // A cross-group move / unsplit reparents this view (React remounts it), so
    // neither owner nor viewer should detach. Separately, the lazy wrapper uses
    // a one-render handoff before an idle local owner sheds this heavy UI.
    isTransientUnmount: useCallback(
      () => isReparentUnmount(useTabStore.getState(), tabId, groupId),
      [tabId, groupId]
    ),
    preserveIdleOwnerOnUnmount: preserveIdleOwnerOnUnmount || handoff.sending,
  })
  const { status: connStatus, sessionId: connSessionId } = conn
  const {
    queue: msgQueue,
    steeringItemId: mqSteeringItemId,
    beginSteering: mqBeginSteering,
    finishSteering: mqFinishSteering,
    confirmDelivery: mqConfirmDelivery,
    bind: mqBind,
    ready: mqReady,
    saveStatus: queueSaveStatus,
    enqueue: mqEnqueue,
    requeueFront: mqRequeueFront,
    getQueueLength: mqGetQueueLength,
    peekSendable: mqPeekSendable,
    remove: mqRemove,
    reorder: mqReorder,
    updateItem: mqUpdateItem,
    editingItemId: mqEditingItemId,
    cancelEditing: mqCancelEditing,
  } = messageQueue
  // A submitted message belongs in exactly one place. If its delivery
  // needs review, show the editable queue card instead of a second bubble.
  const { transcriptQueue, composerQueue } = useMemo(() => {
    const transcriptQueue: QueuedMessage[] = []
    const composerQueue: QueuedMessage[] = []
    for (const item of msgQueue) {
      const needsReview =
        item.id !== mqSteeringItemId && (item.attempt || item.flushBlocked)
      if (item.submittedAt && !needsReview) transcriptQueue.push(item)
      else composerQueue.push(item)
    }
    return { transcriptQueue, composerQueue }
  }, [msgQueue, mqSteeringItemId])
  // A drag changes only the visible rows. Preserve the other queue's FIFO slots.
  const reorderVisibleQueue = useCallback(
    (ordered: QueuedMessage[], prioritizeFirst = false) => {
      if (prioritizeFirst && ordered[0]) {
        const [first] = ordered
        mqReorder([first, ...msgQueue.filter((item) => item.id !== first.id)])
        return
      }
      const ids = new Set(ordered.map((item) => item.id))
      let index = 0
      mqReorder(
        msgQueue.map((item) => (ids.has(item.id) ? ordered[index++] : item))
      )
    },
    [mqReorder, msgQueue]
  )
  const connStatusRef = useRef(connStatus)
  useEffect(() => {
    connStatusRef.current = connStatus
  }, [connStatus])
  const isViewerRef = useRef(conn.isViewer)
  useEffect(() => {
    isViewerRef.current = conn.isViewer
  }, [conn.isViewer])
  // The tab's connection is keyed by a stable tabId, but agent switching is
  // async — and for a not-installed target, connect()'s preflight throws BEFORE
  // it tears down the old connection. So `conn` can still describe the PREVIOUS
  // agent while `selectedAgent` has already advanced. When that's the case we
  // must NOT surface the previous agent's selectors / ready-state as the
  // selected one's: doing so showed the old agent's model + config list and
  // (worse) let a send reach the wrong agent. Reconcile everything the composer
  // reads against `selectedAgent`, falling back to that agent's own cached
  // selectors (empty until it connects).
  const connIsForOtherAgent =
    conn.agentType != null && conn.agentType !== selectedAgent
  // Catalog from a previous session of this agent. Used before the new
  // tab's `acpConnect` returns (no store entry yet) and while switching
  // away from a still-bound previous agent.
  const cachedSelectors = getCachedSelectors(selectedAgent)
  const useCachedCatalog = connIsForOtherAgent || !conn.selectorsReady
  // `selectorPrefsEpoch` is bumped when the user picks a model before the
  // session is live, so this render re-reads localStorage onto the cache.
  void selectorPrefsEpoch
  const effectiveModes = useCachedCatalog
    ? applySavedModePreference(
        selectedAgent,
        (connIsForOtherAgent ? null : conn.modes) ??
          cachedSelectors?.modes ??
          null
      )
    : conn.modes
  const detailModelConfig = relay ? undefined : detail?.summary.model_config
  const storedModelConfig = useAppWorkspaceStore((state) =>
    detailModelConfig == null && destinationId != null
      ? state.conversations.find((item) => item.id === destinationId)
          ?.model_config
      : undefined
  )
  const effectiveConfigOptions = useConversationSelectorPreview({
    agentType: selectedAgent,
    workingDir: workingDirForConnection,
    conversationId: destinationId,
    persistedValues: detailModelConfig ?? storedModelConfig,
    ready: !useCachedCatalog,
    configOptions: connIsForOtherAgent ? null : conn.configOptions,
  })
  // session/new announces its external id before delivering selectors.
  // The new draft still uses its editable catalog until the CLI is ready.
  const configOptionsReadOnly = hasPersistedConversation && useCachedCatalog
  // The live connection is ready for THIS tab only when it's connected AND its
  // cwd matches the tab's intended working dir. A just-retargeted chat draft (or
  // any mid-reconnect) can briefly read a stale "connected" for the PREVIOUS cwd;
  // sending then would deliver the prompt to the wrong agent/workspace. Every
  // direct send gates on this (handleSend), mirroring the flush effect's guard.
  // No-op for normal conversations, whose connected cwd always equals intended.
  // A connection still bound to a different agent is never "ready" for the
  // selected one — it would otherwise let a send reach the previous agent.
  const draftAwaitingAgent =
    !hasPersistedConversation && canQueueDraft && !canStartDraft
  const connectionReady =
    !draftAwaitingAgent &&
    isConnectionReady(
      connStatus,
      conn.connectedWorkingDir,
      workingDirForConnection,
      conn.agentType,
      selectedAgent,
      conn.selectorsReady
    )
  // Read by the queue auto-flush's deferred timer, which must not act on a
  // readiness reading captured a tick ago.
  const connectionReadyRef = useRef(connectionReady && !preparingHandoff)
  useEffect(() => {
    connectionReadyRef.current = connectionReady && !preparingHandoff
  }, [connectionReady, preparingHandoff])
  // Present "connecting" while connected-but-not-ready: the composer accepts
  // local queue submissions and only delivers them after initialization.
  // While the live connection still belongs to a different agent, present the
  // selected agent's real state: "disconnected" when it isn't installed (the
  // install banner explains why), otherwise "connecting" (the switch is in
  // flight). Only ever differs from connStatus during those transient windows.
  const composerConnStatus = connIsForOtherAgent
    ? selectedAgentNotInstalled
      ? "disconnected"
      : "connecting"
    : draftAwaitingAgent || (connStatus === "connected" && !connectionReady)
      ? "connecting"
      : connStatus
  const waitingForConnection =
    !connectionReady && composerConnStatus !== "prompting"
  const connectionModes = useMemo(
    () => effectiveModes?.available_modes ?? [],
    [effectiveModes]
  )
  const connectionConfigOptions = useMemo(
    () => effectiveConfigOptions ?? [],
    [effectiveConfigOptions]
  )
  const connectionCommands = useMemo(
    () => (connIsForOtherAgent ? [] : (conn.availableCommands ?? [])),
    [connIsForOtherAgent, conn.availableCommands]
  )
  const selectedModeId = useMemo(() => {
    if (connectionModes.length === 0) return null
    if (modeId && connectionModes.some((mode) => mode.id === modeId)) {
      return modeId
    }
    return effectiveModes?.current_mode_id ?? connectionModes[0]?.id ?? null
  }, [effectiveModes, connectionModes, modeId])
  // Read by the queue auto-flush for items that were queued before this tab knew
  // its modes (it runs from a timer, so it must not close over a stale value).
  const selectedModeIdRef = useRef(selectedModeId)
  useEffect(() => {
    selectedModeIdRef.current = selectedModeId
  }, [selectedModeId])

  // The single blocking message shown in the composer's inline banner (clicking
  // it opens Agent Settings). The not-installed prompt takes priority: it's the
  // actionable one and, unlike the connect-time toast, it's deterministic — it
  // appears the moment a not-installed agent is selected, independent of whether
  // a (deduped/superseded) connect attempt ever reached the preflight.
  const composerBlockedMessage = selectedAgentNotInstalled
    ? tWelcome(
        selectedAgentIsAcpAdapter
          ? "agentAdapterNotInstalled"
          : "agentNotInstalled",
        { agent: getAgentLabel(selectedAgent) }
      )
    : (autoConnectError ??
      agentConnectError ??
      (!hasPersistedConversation && !canQueueDraft && transcriptQueue.length > 0
        ? tWelcome("enableAgentFirstPlaceholder")
        : null))

  const handleEnqueue = useCallback(
    (draft: PromptDraft, modeId: string | null) => {
      const options = {
        adoptSendTimeMode: !connectionReady && modeId == null,
        submittedAt: waitingForConnection
          ? new Date().toISOString()
          : undefined,
      }
      if (firstPromptRetryRef.current) {
        firstPromptRetryRef.current = false
        mqRequeueFront(draft, modeId, options)
      } else {
        mqEnqueue(draft, modeId, options)
      }
      if (waitingForConnection) {
        setHasSentMessage(true)
        setSendSignal((prev) => prev + 1)
      }
    },
    [mqEnqueue, mqRequeueFront, connectionReady, waitingForConnection]
  )
  const handleQueueReconnect = useCallback(async () => {
    if (getWebConnectionSnapshot() !== "connected") {
      reconnectWebNow()
      return
    }
    try {
      if (isChatDraft && !workingDir) {
        if (prepareChatDirPendingRef.current) return
        prepareChatDirPendingRef.current = true
        try {
          const res = await createChatDir()
          if (mountedRef.current) {
            setAgentConnectError(null)
            setChatDraftWorkingDir(tabId, res.path)
          }
        } finally {
          prepareChatDirPendingRef.current = false
        }
        return
      }
      if (awaitingHistoricalSessionId || !canAutoConnect) return
      const remembered = acpActions.getReconnectInfo(tabId)
      if (
        remembered?.agentType === selectedAgent &&
        remembered.workingDir === workingDirForConnection
      ) {
        await acpActions.reconnect(tabId)
      } else {
        await acpActions.connect(
          tabId,
          selectedAgent,
          workingDirForConnection,
          selectedAgent === "cline" ? undefined : externalId,
          destinationId ?? undefined
        )
      }
    } catch (error) {
      toast.error(toErrorMessage(error))
    }
  }, [
    acpActions,
    tabId,
    isChatDraft,
    workingDir,
    setChatDraftWorkingDir,
    awaitingHistoricalSessionId,
    canAutoConnect,
    selectedAgent,
    workingDirForConnection,
    destinationId,
    externalId,
  ])

  useEffect(() => {
    if (connSessionId) {
      sessionIdRef.current = connSessionId
    }
  }, [connSessionId])

  // Mirror the connection's load failure (set on `session_load_failed` from
  // the agent) onto the per-conversation runtime session so the detail UI
  // can surface it next to detail-load errors. Cleared automatically when
  // the connection's loadError clears (e.g. via Reload).
  const connLoadError = relay || connIsForOtherAgent ? null : conn.loadError
  useEffect(() => {
    setAcpLoadError(effectiveConversationId, connLoadError ?? null)
  }, [connLoadError, effectiveConversationId, setAcpLoadError])

  // A very fast turn may start and end in one React render. The ACP event
  // and the status edge share one completion path. Replayed events and the
  // second notification find a drained runtime and cannot promote twice.
  const finishCurrentTurn = useCallback(() => {
    const current = getRuntimeSession(effectiveConversationId)
    if (
      !current ||
      (!current.liveMessage &&
        !current.optimisticTurns.length &&
        current.syncState === "idle")
    )
      return

    // Turn completed — promote liveMessage + optimisticTurns to localTurns.
    // Don't pass conn.liveMessage: this panel no longer subscribes to it (the
    // connection snapshot is stable across streaming tokens — see useConnection),
    // so reading it here would be stale. COMPLETE_TURN falls back to
    // session.liveMessage, which the connection dispatch's sink wrote
    // synchronously as the final chunk landed (turn_complete flushes the stream
    // queue BEFORE the status change), so it already holds the final message.
    completeTurn(effectiveConversationId)

    // Cancel previous metadata sync (handles rapid consecutive turns)
    syncCancelRef.current?.()
    syncCancelRef.current = null

    const persistedId = dbConvIdRef.current
    if (persistedId && persistedId > 0) {
      syncCancelRef.current = syncTurnMetadata(
        persistedId,
        effectiveConversationId
      )
    }
  }, [completeTurn, effectiveConversationId, syncTurnMetadata])

  const prevConnStatusRef = useRef(connStatus)
  useEffect(() => {
    const wasPrompting = prevConnStatusRef.current === "prompting"
    prevConnStatusRef.current = connStatus
    if (wasPrompting && connStatus !== "prompting" && !preparingHandoff)
      finishCurrentTurn()
  }, [connStatus, preparingHandoff, finishCurrentTurn])

  // Auto-send queued messages when agent finishes responding.
  // Refs are synced via useEffect; the auto-send effect is declared
  // AFTER completeTurn so React runs it second.
  const autoSendQueueRef =
    useRef<() => QueuedMessage | undefined>(mqPeekSendable)
  useEffect(() => {
    autoSendQueueRef.current = mqPeekSendable
  }, [mqPeekSendable])
  const handleSendRef = useRef<
    (
      draft: PromptDraft,
      modeId?: string | null,
      queueItem?: QueuedMessage
    ) => true | void
  >(() => {})
  // Timestamp of the last send that bounced with TurnBusyError. The flush below
  // backs off after a bounce so repeated busy rejections (backend still running
  // another turn while this client believes it is idle) don't spin one failed
  // send per round-trip.
  const lastFlushBounceAtRef = useRef(0)
  const sendableQueueHeadId = mqPeekSendable()?.id

  // Flush queued messages whenever the agent is idle. This is the queue's send
  // engine, covering BOTH:
  //   - the normal case: a message queued while the agent was prompting, sent
  //     once the turn completes (prompting→connected drives syncState→idle); and
  //   - a draft re-queued by a bounced concurrent send that landed AFTER the
  //     prompting→connected transition already passed — which an edge-triggered
  //     flush would strand until the next turn.
  // Wait for the previous turn to settle. The durable claim serializes clients
  // that see the same idle transition. Busy rejections retain the queue order.
  useEffect(() => {
    // Never drain the source queue through a preview connection.
    if (!connectionReady) return
    if (preparingHandoff || firstPromptRetryRef.current) return
    if (runtimeSyncState === "awaiting_persist") return
    if (
      !mqReady ||
      msgQueue.length === 0 ||
      mqEditingItemId ||
      mqSteeringItemId
    )
      return
    if (!sendableQueueHeadId) return
    // setTimeout (not microtask) so a COMPLETE_TURN commit settles first AND so
    // a just-bounced retry waits out the backoff window before re-sending.
    const wait = flushRetryDelayMs(Date.now(), lastFlushBounceAtRef.current)
    const timer = setTimeout(async () => {
      if (!connectionReadyRef.current) return
      const next = autoSendQueueRef.current()
      if (!next || !mqBeginSteering(next.id)) return
      const claimed = await mqConfirmDelivery(next.id, false)
      if (!claimed) return
      // The tab, agent or connection may have changed during the claim.
      const sent =
        mountedRef.current &&
        connectionReadyRef.current &&
        handleSendRef.current(
          claimed.draft,
          claimed.adoptSendTimeMode
            ? selectedModeIdRef.current
            : claimed.modeId,
          claimed
        )
      if (!sent) mqFinishSteering(claimed.id, false)
    }, wait)
    return () => clearTimeout(timer)
    // `connectionReady` subsumes connStatus, the connection's cwd and its agent,
    // so it is the only connection dependency this effect needs.
  }, [
    connectionReady,
    preparingHandoff,
    runtimeSyncState,
    msgQueue.length,
    mqEditingItemId,
    sendableQueueHeadId,
    mqReady,
    mqBeginSteering,
    mqConfirmDelivery,
    mqFinishSteering,
    mqSteeringItemId,
  ])

  // Mirror the connection's liveMessage into the runtime session OUTSIDE React.
  // The connection dispatch invokes this sink synchronously whenever liveMessage
  // changes (streaming deltas, tool updates, the prompt-start reset), so the
  // streaming content flows straight to the runtime store — which the message
  // list renders — WITHOUT this keep-alive panel re-rendering per token (the old
  // mirror effect required a per-token render just to run). The sink writes
  // non-null values with isLive = (status === "prompting"), which tells the
  // runtime reducer to bypass its stale-reconnect-replay guard (matters for the
  // rekey path: close+reopen mid-turn, where detail.turns may already hold user
  // turns that would otherwise drop the live assistant stream). Turn-end clearing
  // is owned by COMPLETE_TURN (nulls liveMessage); unmount clearing by
  // releaseRuntimeSession. `tabId` is the connection contextKey.
  useEffect(() => {
    if (preparingHandoff) return
    return acpActions.registerLiveMessageSink(tabId, (liveMessage, isLive) =>
      setLiveMessage(effectiveConversationId, liveMessage, isLive)
    )
  }, [
    acpActions,
    tabId,
    effectiveConversationId,
    setLiveMessage,
    preparingHandoff,
  ])

  // Cross-client VIEWER (Bug 2): mirror the connection's in-flight user prompt
  // (from a snapshot's `pending_user_message`, captured when we attach
  // mid-turn) into the runtime as a synthesized user turn. The reducer
  // sender-guards + dedups by id, so this is a no-op on the sender and
  // idempotent against the live `user_message` event below. This branch covers
  // the prompt that was sent BEFORE we attached; the live handler covers
  // prompts sent AFTER.
  useEffect(() => {
    const pending = conn.pendingUserMessage
    if (!pending || preparingHandoff) return
    appendViewerUserTurn(
      effectiveConversationId,
      buildUserTurnFromMessageBlocks(pending.messageId, pending.blocks)
    )
  }, [
    conn.pendingUserMessage,
    effectiveConversationId,
    appendViewerUserTurn,
    preparingHandoff,
  ])

  // Cross-client VIEWER (Bug 2): a `user_message` event for THIS connection
  // that arrives while we're attached. The owner added its user turn
  // optimistically; a viewer only receives the assistant stream, so without
  // this the reply would render with no user message above it. Sender-guarded +
  // idempotent in the reducer (the sender's own echo is a no-op).
  useAcpEvent(
    useCallback(
      (envelope: EventEnvelope) => {
        if (preparingHandoff || envelope.connection_id !== conn.connectionId)
          return
        // The event fan-out runs after the synchronous final stream flush.
        if (
          envelope.type === "turn_complete" &&
          envelope.origin !== "agent_initiated_superseded"
        ) {
          finishCurrentTurn()
          return
        }
        if (envelope.type !== "user_message") return
        appendViewerUserTurn(
          effectiveConversationId,
          buildUserTurnFromMessageBlocks(envelope.message_id, envelope.blocks)
        )
      },
      [
        conn.connectionId,
        effectiveConversationId,
        appendViewerUserTurn,
        preparingHandoff,
        finishCurrentTurn,
      ]
    )
  )

  useEffect(() => {
    if (effectiveConversationId <= 0) return
    // Only ever WRITE a real id — never clear one. `detail` is null while a
    // (re)fetch is in flight, and writing null then would wipe a session id the
    // connSessionId effect below had already resolved. That store value is one
    // of the two sources `externalId` (and therefore the sessionId passed to
    // acp_connect) resolves from, so clearing it can turn a reconnect into
    // session/new and strand the conversation's history. Nothing ever nulls a
    // row's external_id, and switching conversations changes the store key
    // rather than clearing this one, so there is no case that needs the clear.
    const persisted = detail?.summary.external_id
    if (!persisted) return
    setExternalId(effectiveConversationId, persisted)
  }, [effectiveConversationId, detail?.summary.external_id, setExternalId])

  useEffect(() => {
    if (!connSessionId || relay || connIsForOtherAgent) return
    setExternalId(effectiveConversationId, connSessionId)
  }, [
    connSessionId,
    effectiveConversationId,
    setExternalId,
    relay,
    connIsForOtherAgent,
  ])

  useEffect(() => {
    if (dbConversationId == null) return
    if (reloadSignal === latestReloadSignal.current) return
    latestReloadSignal.current = reloadSignal
    pendingReloadState.current = {
      signal: reloadSignal,
      sawLoading: false,
    }
    refetchDetail(dbConversationId)
  }, [dbConversationId, reloadSignal, refetchDetail])

  // Web / remote-desktop: a dropped or zombie WebSocket loses live ACP
  // events. Re-attach recovers in-flight streaming via snapshot/replay, but
  // a turn that *finished* during the gap lives only in the persisted
  // transcript — the snapshot's liveMessage is null, so the chat stays
  // blank until the user leaves and re-enters (which refetches). Pull the
  // current runtime on reconnect, including a draft that kept its virtual key.
  // Keep streaming work and retire only completed rounds already on disk.
  useEffect(() => {
    if (dbConversationId == null) return
    const off = onTransportReconnect(() => {
      refetchDetail(effectiveConversationId, {
        preserveLive: true,
        reconcileCompleted: true,
      })
    })
    return () => {
      off?.()
    }
  }, [dbConversationId, effectiveConversationId, refetchDetail])

  useEffect(() => {
    const pending = pendingReloadState.current
    if (!pending) return

    if (detailLoading) {
      pending.sawLoading = true
      return
    }

    if (!pending.sawLoading) return

    pendingReloadState.current = null

    if (detailError) {
      toast.error(t("reloadFailed", { message: detailError }))
      return
    }

    toast.success(t("reloaded"))
  }, [detailLoading, detailError, t])

  // Cleanup runtime data on unmount (tab close)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (isReparentUnmount(useTabStore.getState(), tabId, groupId)) {
        // Dragging the tab into another group reparents this view: React
        // remounts it under that group's shell while the tab stays open. The
        // connection is already held across that unmount (see
        // `isTransientUnmount` above) and the runtime session has to be held
        // with it — it holds the transcript. Dropping it emptied the message
        // list and nothing brought it back: the remounted view re-registers
        // its live-message sink on the connection it just kept, which recreates
        // the session with a `liveMessage` and no `detail`, and `fetchDetail`
        // skips a session that already has live data. Header, title and
        // composer all read the tab row, so they looked untouched while the
        // transcript stayed blank until the tab was closed and reopened.
        //
        // The post-turn metadata sync is left running for the same reason: it
        // patches the session, not this view, and short of reopening the
        // conversation it is the only thing that lands a live reply's usage,
        // model and fork-point name. Cancelling it here lost them whenever the
        // drag came within its retry window of a reply finishing.
        return
      }
      syncCancelRef.current?.()
      if (connStatusRef.current === "prompting" && !isViewerRef.current) {
        // Owner, agent still responding — keep the session for deferred cleanup
        // (the background turn_complete handler removes it once done).
        setPendingCleanup(effectiveConversationId, true)
      } else {
        // Idle owner, or a VIEWER (any status): remove now rather than on a
        // turn_complete. A viewer's unmount detaches its attach subscription,
        // so no turn_complete will arrive to resolve a deferred cleanup —
        // waiting for one would leak the runtime session (especially in web
        // mode, which has no event firehose after detach). "Now" is the end of
        // this task, so a view mounting straight back onto the session can
        // still claim it (see `releaseRuntimeSession`).
        releaseRuntimeSession(effectiveConversationId)
      }
    }
  }, [effectiveConversationId, groupId, setPendingCleanup, tabId])

  const handleSend = useCallback(
    (
      draft: PromptDraft,
      selectedModeIdArg?: string | null,
      queueItem?: QueuedMessage
    ) => {
      if (preparingHandoff) return
      if (!hasPersistedConversation && !canAutoConnect) {
        setAgentConnectError(tWelcome("enableAgentFirstPlaceholder"))
        return
      }

      // A ready, idle submission uses the prompt receipt directly. Read the
      // live stores so a second submit before React renders can't overtake it.
      const persistedId = dbConvIdRef.current
      const busy =
        getRuntimeSession(effectiveConversationId)?.syncState ===
          "awaiting_persist" ||
        shouldRejectDuplicateCreate(
          persistedId != null,
          createConversationPendingRef.current
        )
      if (
        !queueItem &&
        (!connectionReady ||
          busy ||
          !mqReady ||
          shouldQueueDirectSend(false, mqGetQueueLength()))
      ) {
        handleEnqueue(draft, selectedModeIdArg ?? null)
        return
      }
      if (!connectionReady || busy) return
      firstPromptRetryRef.current = false
      if (queueItem) draft = prepareQueuedPrompt(draft, conn.promptCapabilities)
      const sendOwnTab = ownTab
      const queueItemId = queueItem?.id
      let recoveryConversationId = persistedId
      const firstPrompt =
        persistedId == null ||
        (!firstPromptAcceptedRef.current &&
          !detail?.summary.external_id &&
          !detail?.summary.handoff_agents?.length &&
          !useAppWorkspaceStore
            .getState()
            .conversations.some(
              (row) =>
                row.id === persistedId &&
                (row.external_id || row.handoff_agents?.length)
            ))
      const optimisticTurn = buildOptimisticUserTurnFromDraft(
        draft,
        sharedT("attachedResources"),
        queueItemId,
        queueItem?.submittedAt
      )
      appendOptimisticTurn(
        effectiveConversationId,
        optimisticTurn,
        optimisticTurn.id
      )
      if (!queueItem?.submittedAt) setSendSignal((prev) => prev + 1)
      setSyncState(effectiveConversationId, "awaiting_persist")
      setHasSentMessage(true)

      onSendPendingChange(1)
      const onSent = () => {
        firstPromptAcceptedRef.current = true
        onSendPendingChange(-1)
        if (queueItemId) mqFinishSteering(queueItemId, true)
      }

      // Only a busy rejection proves it is safe to retry automatically. Any
      // ambiguous attempt stays in the queue with the complete draft for review.
      const releaseClaim = (blocked: boolean) => {
        onSendPendingChange(-1)
        removeOptimisticTurn(effectiveConversationId, optimisticTurn.id)
        setSyncState(effectiveConversationId, "idle")
        if (recoveryConversationId == null && mountedRef.current)
          setHasSentMessage(false)
        if (blocked && firstPrompt && mountedRef.current) {
          // The first-prompt recovery editor owns the draft once transferred.
          // Keep later items behind this manual retry, even on reconnect.
          firstPromptRetryRef.current = true
          recoverFirstPrompt(
            recoveryConversationId == null
              ? buildNewConversationDraftStorageKey(tabId)
              : buildConversationDraftStorageKey(recoveryConversationId),
            queueItem?.draft ?? draft
          )
          if (queueItemId) mqFinishSteering(queueItemId, true)
        } else if (queueItemId) {
          mqFinishSteering(queueItemId, false, { flushBlocked: blocked })
        } else {
          // A different device may already have queued work. Join the tail
          // and preserve the original ID for any late receipt.
          mqEnqueue(draft, selectedModeIdArg ?? null, {
            id: optimisticTurn.id,
            flushBlocked: blocked,
          })
        }
      }
      const onTurnInProgress = () => {
        lastFlushBounceAtRef.current = Date.now()
        releaseClaim(false)
      }
      const onSendFailed = () => releaseClaim(true)

      if (persistedId) {
        // Existing-tab path: row already exists, send immediately with the
        // conversation_id pinned so the backend reuses our row instead of
        // creating a duplicate.
        lifecycleSend(draft, selectedModeIdArg, {
          folderId,
          conversationId: persistedId,
          // The backend echoes this as the broadcast UserMessage's message_id,
          // so viewers' synthesized user turn dedups against our own optimistic
          // turn by exact id (and never suppresses a different sender's prompt).
          clientMessageId: optimisticTurn.id,
          queueAttempt: queueItem?.attempt,
          onTurnInProgress,
          onSendFailed,
          onSent,
        })
        return true as const
      }

      // Bind the queue to its new DB row before sending. A folderless chat
      // reuses its prepared working directory and hidden chat folder.
      createConversationPendingRef.current = true
      setCreatingConversation(true)
      const title = getPromptDraftDisplayText(
        draft,
        sharedT("attachedResources")
      ).slice(0, 80)
      const chatSend = sendOwnTab?.isChat === true
      const chatExistingDir = sendOwnTab?.workingDir
      // Keep the draft's originating scope even if the todo view has switched
      // personal/team mode before its first message is sent.
      const todoOrigins = sendOwnTab?.todoOrigins?.map((origin) => ({
        ...origin,
      }))

      void (async () => {
        try {
          const chat = chatSend
            ? await createChatConversation(
                selectedAgent,
                title,
                chatExistingDir,
                todoOrigins
              )
            : null
          const newConversationId =
            chat?.conversationId ??
            (await createConversation(
              folderId,
              selectedAgent,
              title,
              todoOrigins
            ))
          const sendFolderId = chat?.folderId ?? folderId
          recoveryConversationId = newConversationId
          const queueBound = mqBind(newConversationId)
          dbConvIdRef.current = newConversationId
          moveMessageInputDraft(
            buildNewConversationDraftStorageKey(tabId),
            buildConversationDraftStorageKey(newConversationId)
          )
          // Keep the virtual runtime key. The backend binds its external ID
          // when the first prompt reaches it.
          setExternalId(effectiveConversationId, sessionIdRef.current ?? null)
          setDbConversationId(effectiveConversationId, newConversationId)
          if (chat) upsertFolder(chat.folder)
          if (mountedRef.current) setCreatedConversationId(newConversationId)
          if (useTabStore.getState().tabs.some((tab) => tab.id === tabId)) {
            bindConversationTab(
              tabId,
              newConversationId,
              selectedAgent,
              title,
              effectiveConversationId,
              chat?.folderId,
              chat?.folder.path
            )
          }
          refreshConversations()
          if (!(await queueBound) || !mountedRef.current) {
            onSendFailed()
            if (!mountedRef.current)
              setPendingCleanup(effectiveConversationId, true)
            return
          }

          // Now that the row exists, kick off the actual prompt with the
          // conversation_id pinned so the backend adopts our row instead of
          // creating a duplicate one.
          lifecycleSend(draft, selectedModeIdArg, {
            folderId: sendFolderId,
            conversationId: newConversationId,
            clientMessageId: optimisticTurn.id,
            queueAttempt: queueItem?.attempt,
            onTurnInProgress,
            onSendFailed,
            onSent,
          })
        } catch (e) {
          console.error("[ConversationTabView] create conversation:", e)
          onSendFailed()
          if (mountedRef.current) {
            setAgentConnectError(tWelcome("createConversationFailed"))
          }
        } finally {
          createConversationPendingRef.current = false
          setCreatingConversation(false)
        }
      })()
      return true as const
    },
    [
      preparingHandoff,
      appendOptimisticTurn,
      removeOptimisticTurn,
      mqGetQueueLength,
      mqEnqueue,
      mqFinishSteering,
      mqBind,
      mqReady,
      bindConversationTab,
      canAutoConnect,
      connectionReady,
      conn.promptCapabilities,
      detail?.summary.external_id,
      detail?.summary.handoff_agents,
      handleEnqueue,
      effectiveConversationId,
      folderId,
      hasPersistedConversation,
      lifecycleSend,
      onSendPendingChange,
      refreshConversations,
      selectedAgent,
      setDbConversationId,
      setExternalId,
      setPendingCleanup,
      setSyncState,
      sharedT,
      ownTab,
      tWelcome,
      tabId,
      upsertFolder,
    ]
  )

  // Keep the auto-send timer on the latest handleSend. Assigned during render
  // (not an effect) so a flush timeout scheduled in this commit cannot close
  // over a stale handleSend from when the connection was not yet ready.
  handleSendRef.current = handleSend

  /** Stop one AIR async task. Returns the adapter's verdict so the strip can
   *  release its button; `false` (the adapter declined) is reported, because
   *  nothing else would tell the user their click did nothing — a successful
   *  stop announces itself by the row disappearing. */
  const handleStopAsyncTask = useCallback(
    async (taskId: string) => {
      const connectionId = conn.connectionId
      if (!connectionId) return false
      try {
        const stopped = await acpStopAsyncTask(connectionId, taskId)
        if (!stopped) toast.warning(tAsyncTasks("stopDeclined"))
        return stopped
      } catch (err) {
        toast.error(
          tAsyncTasks("stopFailed", {
            error: err instanceof Error ? err.message : String(err),
          })
        )
        return false
      }
    },
    [conn.connectionId, tAsyncTasks]
  )

  /** Turn Claude Code's Remote Control off the way the user would: by sending
   *  `/remote-control off`, which the adapter answers itself. */
  const handleRemoteControlOff = useCallback(() => {
    const command = "/remote-control off"
    handleSend({
      blocks: [{ type: "text", text: command }],
      displayText: command,
    })
  }, [handleSend])

  const handleOpenAgentsSettings = useCallback(() => {
    openSettingsWindow("agents", { agentType: selectedAgent }).catch((err) => {
      console.error(
        "[ConversationTabView] failed to open settings window:",
        err
      )
    })
  }, [selectedAgent])

  // Manual agent switch only updates local draft state. The single source of
  // truth for (dis)connecting is `useConnectionLifecycle`'s auto-connect
  // effect: when `selectedAgent` changes, the hook re-fires `connect()`,
  // which internally disconnects the old agent's connection at the same
  // contextKey before creating the new one (acp-connections-context.tsx).
  // Doing the disconnect+reconnect here too would race the lifecycle path:
  // a late-returning disconnect would dispatch CONNECTION_REMOVED by
  // contextKey and wipe the new connection's frontend state, leaving a
  // backend orphan.
  const handleAgentSelect = useCallback(
    (nextAgentType: AgentType) => {
      if (nextAgentType === selectedAgentRef.current) return
      if (dbConvIdRef.current) return
      if (createConversationPendingRef.current) return

      setDraftAgentType(nextAgentType)
      setModeId(getSavedModeId(nextAgentType))
      setAgentConnectError(null)
      // Real user click — clear the provisional flag so TabProvider's
      // correction effect leaves this tab alone. `confirmDraftAgent` also
      // persists the choice into this draft's own memory scope (project /
      // chat) as the new "last selected agent".
      confirmDraftAgent(tabId, nextAgentType)
    },
    [confirmDraftAgent, tabId]
  )

  // AgentSelector auto-fallback: the requested default agent was missing
  // or unavailable, so it picked a substitute on its own. Sync local UI
  // state (so the connection points at the right agent immediately) but
  // mark the tab as still provisional — TabProvider's correction effect
  // will re-resolve against the folder's saved default once all three
  // hydration gates are open, and overwrite this substitute if needed.
  const handleAgentFallback = useCallback(
    (nextAgentType: AgentType) => {
      if (nextAgentType === selectedAgentRef.current) return
      if (dbConvIdRef.current) return
      if (createConversationPendingRef.current) return

      setDraftAgentType(nextAgentType)
      setModeId(getSavedModeId(nextAgentType))
      setAgentConnectError(null)
      setDraftAgentFromFallback(tabId, nextAgentType)
    },
    [setDraftAgentFromFallback, tabId]
  )

  const handleConfigOptionChange = useCallback(
    (configId: string, valueId: string) => {
      if (configOptionsReadOnly) return
      // Persist even when the new tab has no live connection yet so the
      // picker can change during spawn; connect() re-reads prefs after.
      saveConfigPreference(selectedAgent, configId, valueId)
      setSelectorPrefsEpoch((epoch) => epoch + 1)
      handleSetConfigOption(configId, valueId)
    },
    [handleSetConfigOption, selectedAgent, configOptionsReadOnly]
  )

  const handleModeChange = useCallback(
    (newModeId: string) => {
      if (relay) setPreviewMode({ agent: relay.agent, id: newModeId })
      else setModeId(newModeId)
      // Persist mode selection to localStorage immediately. Use effectiveModes
      // (reconciled to selectedAgent) rather than the raw connection modes, so a
      // mode change made during a cross-agent switch window can't save the
      // previous agent's mode shape under the selected agent.
      if (effectiveModes) {
        saveModePreference(selectedAgent, {
          ...effectiveModes,
          current_mode_id: newModeId,
        })
      }
    },
    [effectiveModes, selectedAgent, relay]
  )

  const handleAnswerQuestion = useCallback(
    (answer: string) => {
      if (connStatus !== "connected") return
      const optimisticTurn: MessageTurn = {
        id: `optimistic-${randomUUID()}`,
        role: "user",
        blocks: [{ type: "text", text: answer }],
        timestamp: new Date().toISOString(),
      }
      const draft: PromptDraft = {
        blocks: [{ type: "text", text: answer }],
        displayText: answer,
      }
      appendOptimisticTurn(
        effectiveConversationId,
        optimisticTurn,
        optimisticTurn.id
      )
      setSendSignal((prev) => prev + 1)
      setSyncState(effectiveConversationId, "awaiting_persist")
      lifecycleSend(draft, null, {
        clientMessageId: optimisticTurn.id,
        // Rejected because a turn was already in flight — roll back the
        // optimistic turn and re-queue so it isn't stranded or lost.
        onTurnInProgress: () => {
          lastFlushBounceAtRef.current = Date.now()
          removeOptimisticTurn(effectiveConversationId, optimisticTurn.id)
          // A direct answer (never dequeued from the queue) re-queues at the
          // TAIL — it was sent after any already-queued items, so FIFO keeps it
          // behind them. (Only the auto-flush path, whose draft WAS the head,
          // re-queues at the front.)
          mqEnqueue(draft, null)
        },
        // Any other failure: settle the optimistic state (the lifecycle hook
        // already toasted). No re-queue — deterministic failures would loop.
        onSendFailed: () => {
          removeOptimisticTurn(effectiveConversationId, optimisticTurn.id)
        },
      })
    },
    [
      appendOptimisticTurn,
      removeOptimisticTurn,
      mqEnqueue,
      connStatus,
      effectiveConversationId,
      lifecycleSend,
      setSyncState,
    ]
  )

  // Answer a blocking multiple-choice `ask_user_question`. Routes straight to
  // the dedicated answer endpoint (NOT a prompt) so it resolves the parked tool
  // call; the backend broadcasts `question_resolved` to clear the card on every
  // client.
  const handleAnswerAskQuestion = useCallback(
    (questionId: string, answer: QuestionAnswer) =>
      acpActions.answerQuestion(tabId, questionId, answer),
    [acpActions, tabId]
  )

  // Grok `exit_plan_mode` approval: resolve the blocked ext request. The backend
  // broadcasts `plan_approval_resolved` to clear the card on every client.
  //
  // "Request changes" is special. Grok discards the reply `feedback` on the
  // keep-planning path (confirmed against 0.2.111 — only `approved`/`abandoned`
  // consume it), and its own TUI instead delivers the revision notes as a
  // follow-up user turn (`s` moves focus to the prompt). Mirror that: after
  // resolving keep-planning, send the notes as a normal prompt so Grok — still
  // in plan mode — revises and re-presents the plan. The send path queues the
  // prompt if the keep-planning turn is still winding down, then flushes when
  // idle (same optimistic-turn + re-queue dance as `handleAnswerQuestion`).
  const handleAnswerPlanApproval = useCallback(
    (approvalId: string, answer: PlanApprovalAnswer) => {
      const result = acpActions.answerPlanApproval(tabId, approvalId, answer)
      const notes = answer.feedback?.trim()
      if (
        answer.decision === "request_changes" &&
        notes &&
        connStatus === "connected"
      ) {
        const optimisticTurn: MessageTurn = {
          id: `optimistic-${randomUUID()}`,
          role: "user",
          blocks: [{ type: "text", text: notes }],
          timestamp: new Date().toISOString(),
        }
        const draft: PromptDraft = {
          blocks: [{ type: "text", text: notes }],
          displayText: notes,
        }
        appendOptimisticTurn(
          effectiveConversationId,
          optimisticTurn,
          optimisticTurn.id
        )
        setSendSignal((prev) => prev + 1)
        setSyncState(effectiveConversationId, "awaiting_persist")
        lifecycleSend(draft, null, {
          clientMessageId: optimisticTurn.id,
          // Rejected because the keep-planning turn was still in flight — roll
          // back the optimistic turn and re-queue at the tail so it isn't lost.
          onTurnInProgress: () => {
            lastFlushBounceAtRef.current = Date.now()
            removeOptimisticTurn(effectiveConversationId, optimisticTurn.id)
            mqEnqueue(draft, null)
          },
          // Any other failure: settle the optimistic state (the lifecycle
          // hook already toasted). No re-queue — deterministic failures loop.
          onSendFailed: () => {
            removeOptimisticTurn(effectiveConversationId, optimisticTurn.id)
          },
        })
      }
      return result
    },
    [
      acpActions,
      tabId,
      connStatus,
      appendOptimisticTurn,
      removeOptimisticTurn,
      mqEnqueue,
      effectiveConversationId,
      lifecycleSend,
      setSyncState,
    ]
  )

  // Queue edit flow: derive editing draft text from queue state
  const editingQueueDraftText = useMemo(() => {
    if (!mqEditingItemId) return null
    const item = msgQueue.find((m) => m.id === mqEditingItemId)
    return item?.draft.displayText ?? null
  }, [mqEditingItemId, msgQueue])

  // The editing item's full blocks, so the composer can restore inline badges +
  // attachments (not just the display text) when re-opening a queued message.
  const editingQueueDraftBlocks = useMemo(() => {
    if (!mqEditingItemId) return null
    const item = msgQueue.find((m) => m.id === mqEditingItemId)
    return item?.draft.blocks ?? null
  }, [mqEditingItemId, msgQueue])

  const queueEditTransfer = useRef<{
    id: string
    content: ComposerInjectContent
  } | null>(null)
  const handleQueueEdit = useCallback(
    async (id: string) => {
      if (!mqBeginSteering(id, true)) return
      const item = await mqConfirmDelivery(id, true, true)
      if (!item) return
      if (!mountedRef.current) {
        mqFinishSteering(id, false, { flushBlocked: true })
        return
      }
      mqCancelEditing()
      const content: ComposerInjectContent = {
        text: item.draft.displayText,
        blocks: item.draft.blocks,
        mode: "replace",
      }
      queueEditTransfer.current = { id, content }
      setComposerInject(content)
    },
    [mqBeginSteering, mqConfirmDelivery, mqFinishSteering, mqCancelEditing]
  )
  useEffect(
    () => () => {
      const transfer = queueEditTransfer.current
      if (transfer) {
        queueEditTransfer.current = null
        mqFinishSteering(transfer.id, false, { flushBlocked: true })
      }
    },
    [mqFinishSteering]
  )

  const handleQueueCancelEdit = useCallback(() => {
    mqCancelEditing()
  }, [mqCancelEditing])

  const handleSaveQueueEdit = useCallback(
    (draft: PromptDraft) => {
      if (mqEditingItemId) {
        mqUpdateItem(mqEditingItemId, draft)
      }
    },
    [mqEditingItemId, mqUpdateItem]
  )

  const showDraftHeader = !hasPersistedConversation
  const isWelcomeMode =
    showDraftHeader && !hasSentMessage && transcriptQueue.length === 0

  const handleQuickAction = useCallback((payload: ComposerInjectContent) => {
    setComposerInject(payload)
  }, [])

  const handleComposerInjectConsumed = useCallback(() => {
    const transfer = queueEditTransfer.current
    if (transfer) {
      queueEditTransfer.current = null
      mqFinishSteering(transfer.id, transfer.content === composerInject, {
        flushBlocked: true,
      })
    }
    setComposerInject(null)
  }, [composerInject, mqFinishSteering])

  const handleFollowupSelection = useCallback((prompt: string) => {
    setComposerInject({ text: prompt, mode: "append" })
  }, [])

  // Quote a transcript selection into the composer. A fresh object every time so
  // quoting the same passage twice still re-fires the composer's inject effect.
  const handleQuoteSelection = useCallback((selected: string) => {
    const quoted = buildQuotedMarkdown(selected)
    if (!quoted) return
    setComposerInject({ text: quoted, mode: "append" })
  }, [])

  /**
   * "Ask about this selection": start a SEPARATE conversation for the question
   * rather than appending to this one, so a side question doesn't derail (or
   * pollute the context of) the thread the user is reading.
   *
   * The new conversation is pinned to THIS conversation's agent — the answer is
   * a continuation of what that agent just said, so handing it to whichever
   * agent the folder happens to default to would be wrong. Working dir and
   * folder are inherited too, so the question lands in the same workspace.
   *
   * The composed prompt is parked against the draft tab rather than sent from
   * here: that tab still has to spawn/connect its agent, and only its own panel
   * can do the sending. See {@link parkAskSelectionPrompt}.
   */
  // Depends on the folder's ID, not the folder OBJECT: branch polling rewrites
  // that row regularly, and this handler has to stay referentially stable (it is
  // a MessageListView prop).
  const askFolderId = folder?.id ?? null
  const canAskSelection =
    !preparingHandoff && askFolderId != null && workingDirForConnection != null
  const handleAskSelection = useCallback(
    (selected: string, question: string) => {
      if (askFolderId == null || workingDirForConnection == null) return
      const target = openNewConversationTab(
        askFolderId,
        workingDirForConnection,
        { targetGroup: groupId, forceAgent: selectedAgent }
      )
      if (!target) return
      // Park against the identity the store PROMISED that tab, not against what
      // it looks like right now — reusing a draft from another folder/agent
      // retargets it asynchronously, and the prompt must not be taken until
      // that has landed.
      parkAskSelectionPrompt(target.tabId, {
        prompt: buildAskPrompt(selected, question),
        agentType: target.agentType,
        folderId: target.folderId,
      })
    },
    [
      askFolderId,
      groupId,
      openNewConversationTab,
      selectedAgent,
      workingDirForConnection,
    ]
  )

  // Receiving end of the hand-off above, for asks aimed at THIS tab. Draining on
  // mount covers a brand-new draft tab; the event covers the case where the
  // target draft tab was already open (each split group keeps one, and inactive
  // tabs stay mounted). The prompt goes into the message queue rather than
  // straight out: a just-opened draft is still connecting, and the queue is
  // exactly the "send as soon as the agent is live" path — with the question
  // visible above the composer, and recoverable by hand, if it never connects.
  //
  // `selectedAgent` and `folderId` are BOTH the match key and the dependencies:
  // a prompt aimed at a reused draft stays parked until that draft's pending
  // retarget lands, and the identity change is exactly what re-runs this and
  // releases it. Without that, a still-connected draft on the previous
  // folder/agent would drain and auto-flush the question to the wrong agent —
  // its own readiness checks can't see the difference, because in that window
  // the tab is self-consistently the OLD one.
  useEffect(() => {
    const drain = () => {
      const drafts = consumeAskSelectionPrompts(
        tabId,
        { agentType: selectedAgent, folderId },
        "draft"
      )
      if (drafts.length > 0) {
        // Reused tabs may already hold unsent text; append without discarding it.
        setComposerInject((pending) => ({
          text: [pending?.text, ...drafts].filter(Boolean).join("\n\n"),
          mode: "append",
        }))
      }
      const prompts = consumeAskSelectionPrompts(tabId, {
        agentType: selectedAgent,
        folderId,
      })
      for (const text of prompts) {
        // `adoptSendTimeMode`: this tab has no modes yet (it is still
        // connecting), so the flush stamps the resolved one when it sends.
        mqEnqueue(
          { blocks: [{ type: "text", text }], displayText: text },
          null,
          { adoptSendTimeMode: true }
        )
      }
    }
    drain()
    const onParked = (event: Event) => {
      const detail = (event as CustomEvent<AskSelectionParkedDetail>).detail
      if (detail?.tabId !== tabId) return
      drain()
    }
    window.addEventListener(ASK_SELECTION_PARKED_EVENT, onParked)
    return () =>
      window.removeEventListener(ASK_SELECTION_PARKED_EVENT, onParked)
  }, [folderId, mqEnqueue, selectedAgent, tabId])

  const canShowDetailErrorActions =
    hasPersistedConversation && dbConversationId != null && !!folder
  const handleReloadDetail = useCallback(() => {
    if (dbConversationId == null) return
    // Clear the ACP load failure so canAutoConnect re-enables and the next
    // auto-connect attempt is allowed to retry session/load. The mirror
    // effect above syncs this back into the runtime session as null.
    if (acpLoadError) {
      acpActions.clearAcpLoadError(tabId)
    }
    refetchDetail(dbConversationId)
  }, [acpActions, acpLoadError, dbConversationId, refetchDetail, tabId])
  // Open (or re-activate) the singleton draft tab BEFORE closing the failing
  // tab. closeTab auto-creates a replacement draft when it removes the last
  // tab, and `openNewConversationTab` reads `rawTabsRef.current` which
  // wouldn't yet reflect either pending update if we closed first — the
  // singleton check would miss the replacement and we'd end up with two
  // drafts. Doing it in this order means the second `setTabs` (closeTab)
  // runs against the result of the first.
  const handleOpenNewSession = useCallback(() => {
    if (!folder) return
    // Retry-from-error: user wants a fresh draft in the same conversation
    // context, so inherit the active tab's agent when the folder has no
    // pinned default.
    openNewConversationTab(folder.id, workingDirForConnection ?? folder.path, {
      inheritFromActive: true,
    })
    closeTab(tabId)
  }, [closeTab, folder, openNewConversationTab, tabId, workingDirForConnection])

  // Some load failures come with a shell command that undoes them (today:
  // `codex unarchive <id>`). The banner names it in prose, but prose here is
  // one ellipsized line — so offer the exact string as a copy action too,
  // rather than asking the user to retype a session id they may not even be
  // able to see. Read off the connection, which is where the connections
  // layer parks it beside the localized message.
  const recoveryCommand = conn.loadErrorCommand
  const [commandCopied, setCommandCopied] = useState(false)
  const copiedResetRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (copiedResetRef.current) clearTimeout(copiedResetRef.current)
    },
    []
  )
  const handleCopyRecoveryCommand = useCallback(async () => {
    if (!recoveryCommand) return
    const ok = await copyTextToClipboard(recoveryCommand)
    if (!ok) return
    setCommandCopied(true)
    if (copiedResetRef.current) clearTimeout(copiedResetRef.current)
    copiedResetRef.current = setTimeout(() => setCommandCopied(false), 1500)
  }, [recoveryCommand])

  // A session/load failure no longer hijacks the whole message area (the
  // transcript stays readable — see message-list-view's blockingLoadError);
  // instead the failure lands here, as a banner docked where the composer
  // sits, carrying the same Reload / New session recovery actions. Persisted
  // conversations only: drafts never session/load.
  const acpLoadErrorBanner =
    hasPersistedConversation && acpLoadError ? (
      // `flex-wrap` + a message floor, because the actions are all `shrink-0`
      // and the row has no other give: without them a third action pushes the
      // message to zero width and shoves "New conversation" outside the
      // banner (measured: 34-172px past the edge at 320-384px, worse in
      // French/German). Wrapping costs a second row only when the panel is
      // actually too narrow — at >=700px this lays out exactly as before.
      <div
        role="alert"
        className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
      >
        <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span
          className="min-w-40 flex-1 overflow-hidden text-ellipsis whitespace-nowrap"
          title={acpLoadError}
        >
          {acpLoadError}
        </span>
        {/* Deliberately outside `canShowDetailErrorActions`: that gate exists
            because Reload refetches the DB detail and New session opens a tab
            in the folder, so both need a conversation id and a folder. Copying
            a string needs neither — withholding the one recovery the user can
            still act on would be the wrong call. */}
        {recoveryCommand && (
          <button
            type="button"
            onClick={handleCopyRecoveryCommand}
            title={recoveryCommand}
            className="flex shrink-0 items-center gap-1 rounded border border-destructive/40 px-2 py-0.5 font-medium transition-colors hover:bg-destructive/10"
          >
            {commandCopied ? (
              <Check aria-hidden="true" className="h-3 w-3" />
            ) : (
              <Copy aria-hidden="true" className="h-3 w-3" />
            )}
            {commandCopied
              ? tMessageList("errorActionCommandCopied")
              : tMessageList("errorActionCopyCommand")}
          </button>
        )}
        {canShowDetailErrorActions && (
          <>
            <button
              type="button"
              onClick={handleReloadDetail}
              disabled={detailLoading}
              aria-busy={detailLoading}
              className="flex shrink-0 items-center gap-1 rounded border border-destructive/40 px-2 py-0.5 font-medium transition-colors hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-50"
            >
              {detailLoading ? (
                <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw aria-hidden="true" className="h-3 w-3" />
              )}
              {tMessageList("errorActionReload")}
            </button>
            <button
              type="button"
              onClick={handleOpenNewSession}
              className="flex shrink-0 items-center gap-1 rounded border border-destructive/40 px-2 py-0.5 font-medium transition-colors hover:bg-destructive/10"
            >
              <Plus aria-hidden="true" className="h-3 w-3" />
              {tMessageList("errorActionNewSession")}
            </button>
          </>
        )}
      </div>
    ) : null

  // Goal pause/clear is a live, owner-only action, so decide availability once
  // here (where the connection is owned) rather than in the deep goal card.
  // `null` when the session isn't live or the user is a viewer → the card hides
  // its buttons. Codex is the only agent that produces goal cards, so no
  // agent-type gate is needed. Provided only around the main panel's list; the
  // read-only sub-agent dialog renders its own MessageListView with no provider.
  // The adapter's ADVERTISED goal-control vocabulary (fail-closed: no
  // controls until the snapshot for this exact connectionId reports a known
  // one — see `useAdvertisedGoalActions`). `connStatus` is what brings the
  // hook back for a second read: a brand-new conversation hands us its
  // connection id while `initialize` is still in flight, and the vocabulary
  // isn't decided until that response lands.
  const goalActions = useAdvertisedGoalActions(conn.connectionId, connStatus)

  const goalControlValue = useMemo<GoalControlValue>(() => {
    const live =
      conn.connectionId !== null &&
      (connStatus === "connected" || connStatus === "prompting") &&
      !conn.isViewer
    return {
      onGoalControl: live
        ? (action) => {
            void acpActions.goalControl(tabId, action)
          }
        : null,
      actions: goalActions,
    }
  }, [
    conn.connectionId,
    conn.isViewer,
    connStatus,
    acpActions,
    tabId,
    goalActions,
  ])

  // AIR session-failure strip actions. `retry` re-submits the LAST user
  // prompt through the message queue — same mechanism as the live-feedback
  // resend fallback: enqueue survives the turn-end status race and flushes as
  // soon as the connection can take a prompt, so the retry is never silently
  // dropped. `login` lands on the agents settings page (auth lives there);
  // `new_session` reuses the load-error banner's fresh-draft path.
  const router = useRouter()
  const tSessionFailure = useTranslations("Folder.chat.sessionFailure")
  const detailTurns = detail?.turns
  const handleSessionFailureAction = useCallback(
    (action: SessionFailureAction) => {
      switch (action) {
        case "retry": {
          // Prompt text source: the runtime TIMELINE first — it is what the
          // user sees, and a failed turn's prompt lives there as an
          // optimistic/promoted turn even when the persisted detail is stale
          // (field report 2026-08-16: after a network-drop terminal failure
          // the detail had no user turn yet, so retry read null and silently
          // did nothing). Persisted detail is the fallback for a conversation
          // whose runtime session was evicted.
          const text =
            lastUserPromptText(
              getTimelineTurns(effectiveConversationId).map((e) => e.turn)
            ) ?? lastUserPromptText(detailTurns)
          if (!text) {
            // Nothing resendable is a dead end for this action — say so
            // instead of swallowing the click.
            toast.warning(tSessionFailure("retryUnavailable"))
            return
          }
          mqEnqueue(
            { blocks: [{ type: "text", text }], displayText: text },
            selectedModeId
          )
          break
        }
        case "login":
          router.push("/settings/agents")
          break
        case "new_session":
          handleOpenNewSession()
          break
      }
    },
    [
      effectiveConversationId,
      detailTurns,
      mqEnqueue,
      selectedModeId,
      router,
      handleOpenNewSession,
      tSessionFailure,
    ]
  )

  // Closing a strip is client-local (it only resolves the record in this
  // client's projection), so unlike the recovery actions it is offered to
  // viewers too — see `AcpActionsValue.dismissSessionFailure`.
  const handleSessionFailureDismiss = useCallback(
    (ids: string[]) => {
      acpActions.dismissSessionFailures(tabId, ids)
    },
    [acpActions, tabId]
  )

  // Quote and edit write to the docked composer (see `hideInput` below).
  // Both can write a local draft before the connection is ready to send.
  const composerAvailable = !isWelcomeMode && !acpLoadError

  const tSentEdit = useTranslations("Folder.chat.messageList")
  const handleEditSentMessage = useCallback(
    (text: string) => {
      if (!text.trim()) return
      // Leave queue-edit mode so the corrected text uses the normal Send action.
      mqCancelEditing()
      if (!composerDraftRef.current?.replaceText(text)) {
        setComposerInject({ text, mode: "replace" })
      }
      if (connStatus === "prompting") {
        void acpActions.cancel(tabId).catch(() => {
          toast.error(tSentEdit("editStopFailed"))
        })
      }
    },
    [mqCancelEditing, connStatus, acpActions, tabId, tSentEdit]
  )

  const [forking, setForking] = useState(false)
  const forkPending = useRef(false)
  const canFork =
    !preparingHandoff &&
    hasPersistedConversation &&
    !conn.isViewer &&
    conn.supportsFork &&
    (connStatus === "connected" || connStatus === "prompting") &&
    (selectedAgent === "pi" ||
      selectedAgent === "codex" ||
      selectedAgent === "claude_code" ||
      selectedAgent === "deepseek")
  const handleForkFromTurn = useCallback(
    async (turnId: string) => {
      const connectionId = conn.connectionId
      const rowId = dbConvIdRef.current
      if (
        !connectionId ||
        rowId == null ||
        forkPending.current ||
        isViewerRef.current ||
        connStatusRef.current !== "connected"
      )
        return
      forkPending.current = true
      setForking(true)
      try {
        // The current row follows the child. Only discard local turns from the
        // parent, not a new reply that started while the RPC was in flight.
        const parent = useConversationRuntimeStore
          .getState()
          .byConversationId.get(effectiveConversationId)
        const dropLiveTurnIds = parent?.localTurns.map((turn) => turn.id)
        const { forkedSessionId } = await acpFork(
          connectionId,
          rowId,
          ownFolderId ?? null,
          turnId
        )
        sessionIdRef.current = forkedSessionId
        setExternalId(effectiveConversationId, forkedSessionId)
        refreshConversations()
        await refetchDetail(effectiveConversationId, {
          preserveLive: true,
          dropLiveTurnIds,
        })
        toast.success(t("forkSessionSuccess"))
      } catch (error) {
        const message = toErrorMessage(error)
        toast.error(
          error instanceof TurnBusyError
            ? t("forkSessionBusy")
            : message.includes("Fork point unavailable")
              ? tMessageList("forkNotReady")
              : t("forkSessionFailed", { error: message })
        )
      } finally {
        forkPending.current = false
        setForking(false)
      }
    },
    [
      conn.connectionId,
      effectiveConversationId,
      ownFolderId,
      refetchDetail,
      refreshConversations,
      setExternalId,
      t,
      tMessageList,
    ]
  )

  const messageListNode = (
    <GoalControlProvider value={goalControlValue}>
      <CodexFollowupContext.Provider
        value={composerAvailable ? handleFollowupSelection : undefined}
      >
        <MessageListView
          conversationId={effectiveConversationId}
          imageRoot={workingDir ?? folder?.path ?? null}
          agentType={selectedAgent}
          connStatus={connStatus}
          showReplySuggestionSlot={composerAvailable}
          retrying={!!conn.claudeApiRetry}
          awaitingUser={
            !!(
              conn.pendingPermission ||
              conn.pendingQuestion ||
              conn.pendingAskQuestion ||
              conn.pendingPlanApproval
            )
          }
          isActive={isActive}
          sendSignal={sendSignal}
          pendingSubmissions={
            transcriptQueue.length
              ? {
                  queue: transcriptQueue,
                  waiting: waitingForConnection,
                  failed:
                    composerConnStatus === "error" ||
                    composerConnStatus === "disconnected" ||
                    !!conn.error ||
                    !!composerBlockedMessage,
                  onReconnect: handleQueueReconnect,
                  saveStatus: queueSaveStatus,
                }
              : undefined
          }
          detailLoading={detailLoading}
          detailError={detailError}
          acpLoadError={acpLoadError}
          hideEmptyState={!hasPersistedConversation || hasSentMessage}
          onReload={canShowDetailErrorActions ? handleReloadDetail : undefined}
          onNewSession={
            canShowDetailErrorActions ? handleOpenNewSession : undefined
          }
          onEditMessage={composerAvailable ? handleEditSentMessage : undefined}
          onForkFromTurn={canFork ? handleForkFromTurn : undefined}
          forking={forking}
          onQuoteSelection={
            composerAvailable ? handleQuoteSelection : undefined
          }
          // Asking opens its own conversation, so it needs a folder to open it in
          // rather than a usable composer here — a transcript whose composer is
          // blocked (session/load failure) can still spawn the question elsewhere.
          onAskSelection={canAskSelection ? handleAskSelection : undefined}
        />
      </CodexFollowupContext.Provider>
    </GoalControlProvider>
  )

  // Live-feedback bar gating + the "agent never read your note" resend fallback.
  // Enqueue rather than `handleSend`: this fallback fires on a turn-end race
  // where the backend already reports no active turn but the frontend may still
  // read `connStatus === "prompting"`, and `handleSend` no-ops unless
  // "connected" — which would silently drop the note. The message queue holds it
  // (visible above the composer) and auto-flushes when the turn completes, so
  // the user's note is never lost.
  const feedbackEnabled = useFeedbackEnabled(selectedAgent)
  const resendFeedbackAsPrompt = useCallback(
    (text: string) => {
      mqEnqueue(
        { blocks: [{ type: "text", text }], displayText: text },
        selectedModeId
      )
    },
    [mqEnqueue, selectedModeId]
  )
  const feedback = useSessionFeedback({
    connectionId: conn.connectionId,
    connStatus,
    enabled: feedbackEnabled && !connIsForOtherAgent,
    // Notes the transcript adopted as mid-turn user turns show as messages,
    // not as strips above the composer.
    steeredMessageIds: conn.steeredMessageIds,
    onResendAsPrompt: resendFeedbackAsPrompt,
  })
  // Composer mid-turn send, over whichever live-feedback channel this session
  // has (native push or the pull tool). Rethrows — MessageInput owns the
  // enqueue fallback and draft-preservation policy, so this wrapper must not
  // swallow the turn-end race the way `submit` does. `blocks` rides along when
  // the draft carries attachments (images steer natively; the pull path
  // rejects them into the composer's queue fallback); `text` stays the
  // recorded/display form.
  const feedbackSteer = feedback.steer
  const handleSteer = useCallback(
    async (text: string, blocks?: PromptInputBlock[]) => {
      await feedbackSteer(text, blocks)
    },
    [feedbackSteer]
  )

  const getSentHistory = useCallback(
    () =>
      userPromptHistory(
        getTimelineTurns(effectiveConversationId).map((entry) => entry.turn)
      ),
    [effectiveConversationId]
  )
  const canSteerQueue =
    canSteerNatively(selectedAgent, feedback.channel) &&
    !connIsForOtherAgent &&
    feedback.featureEnabled &&
    feedback.steerAvailable &&
    connStatus === "prompting"

  const steerTurn = canSteerQueue
    ? JSON.stringify([conn.connectionId, conn.pendingUserMessage?.messageId])
    : null
  const steerTurnRef = useRef(steerTurn)
  steerTurnRef.current = steerTurn
  const handleQueueSteer = useCallback(
    async (id: string) => {
      if (!canSteerQueue) return
      // Claim from the authoritative queue before awaiting. The lightweight tab
      // owns this claim, so remounting its heavy view cannot auto-send it twice.
      if (!mqBeginSteering(id)) return
      const item = await mqConfirmDelivery(id, true)
      if (!item) return
      let delivered = false
      let flushBlocked = false
      try {
        if (!mountedRef.current || steerTurn !== steerTurnRef.current) return
        const payload = buildSteerPayload(item.draft)
        if (!payload || item.draft.blocks.length === 0) return
        if (
          !canSteerNatively(selectedAgent, feedback.channel, !!payload.blocks)
        ) {
          toast.info(tCmp("steerQueuedInstead"))
          return
        }
        // Always transmit the complete original blocks, including plain text.
        // The backend refuses blocks on the pull channel: if native capability
        // vanished since the snapshot, this stays queued instead of becoming a
        // note the agent may never read. Never silently downgrade this action.
        await feedbackSteer(payload.text, item.draft.blocks)
        delivered = true
      } catch (error: unknown) {
        if (isNoActiveTurnRejection(error)) {
          toast.info(tCmp("steerQueuedInstead"))
        } else {
          flushBlocked = true
          toast.error(tCmp("steerFailed"), {
            description: toErrorMessage(error),
          })
        }
      } finally {
        mqFinishSteering(id, delivered, { flushBlocked })
      }
    },
    [
      canSteerQueue,
      selectedAgent,
      feedback.channel,
      steerTurn,
      mqBeginSteering,
      mqConfirmDelivery,
      mqFinishSteering,
      feedbackSteer,
      tCmp,
    ]
  )

  const switchBlocked = Boolean(
    creatingConversation ||
    handoff.sending ||
    forking ||
    connStatus === "prompting" ||
    conn.pendingPermission ||
    conn.pendingQuestion ||
    conn.pendingAskQuestion ||
    conn.pendingPlanApproval ||
    msgQueue.length ||
    mqSteeringItemId ||
    runtimeSyncState === "awaiting_persist"
  )
  const agentSwitcher = (
    <AgentSelector
      align="center"
      defaultAgentType={selectedAgent}
      scrollAgents
      disabled={switchBlocked}
      onFallback={() => {
        /* A handoff always requires an explicit click. */
      }}
      onSelect={(next) => {
        if (switchBlocked) return
        if (!dbConversationId) {
          handleAgentSelect(next)
          return
        }
        void handoff.choose(next)
      }}
      onOpenAgentsSettings={handleOpenAgentsSettings}
    />
  )
  return (
    <ConversationShell
      agentSwitcher={agentSwitcher}
      folderPickerOverride={
        dbConversationId != null &&
        folder?.kind === "regular" &&
        (!detail || detail.summary.kind === "regular")
          ? {
              folderId: relay?.folder?.id ?? folder.id,
              editable: !switchBlocked && !preparingHandoff,
              previewOnly: true,
              onSelectFolder: (id) => {
                if (!switchBlocked && !preparingHandoff && id !== folder.id)
                  void handoff.choose(originalAgent, undefined, id)
              },
            }
          : undefined
      }
      handoffBanner={handoff.banner}
      topBanner={
        <>
          <SessionConfigStaleBanner contextKey={tabId} />
          {detail?.interrupted_at_restart &&
            detail.summary.id === dbConversationId && (
              <RestartRecovery
                key={`${dbConversationId}:${detail.summary.updated_at}`}
                detail={detail}
                blocked={
                  switchBlocked ||
                  !connectionReady ||
                  connStatus !== "connected" ||
                  !conn.connectionId ||
                  conn.isViewer ||
                  connIsForOtherAgent ||
                  !!relay ||
                  !!preparingHandoff ||
                  !!handoff.loading
                }
                onContinue={(text) =>
                  mqEnqueue(
                    { blocks: [{ type: "text", text }], displayText: text },
                    selectedModeId
                  )
                }
              />
            )}
          <PiProjectTrustBanner
            contextKey={tabId}
            agentType={selectedAgent}
            workingDir={workingDirForConnection}
          />
        </>
      }
      status={
        handoff.sending || handoff.loading ? "connecting" : composerConnStatus
      }
      promptCapabilities={conn.promptCapabilities}
      defaultPath={workingDirForConnection}
      agentName={getAgentLabel(selectedAgent)}
      error={conn.error ?? composerBlockedMessage}
      claudeApiRetry={conn.claudeApiRetry}
      sessionFailures={conn.sessionFailures}
      onSessionFailureAction={
        // Owners of a live connection only — mirrors the goal-control gate:
        // viewers must see the strips but not drive recovery.
        conn.connectionId !== null && !conn.isViewer
          ? handleSessionFailureAction
          : undefined
      }
      onSessionFailureDismiss={handleSessionFailureDismiss}
      asyncTasks={conn.asyncTasks}
      onStopAsyncTask={
        // Owners of a live connection only — same gate as the failure actions:
        // a viewer has no connection to send the stop on.
        conn.connectionId !== null && !conn.isViewer
          ? handleStopAsyncTask
          : undefined
      }
      remoteControl={connIsForOtherAgent ? null : conn.remoteControl}
      onRemoteControlOff={
        // Owners of a live connection only, like the stop above.
        conn.connectionId !== null && !conn.isViewer
          ? handleRemoteControlOff
          : undefined
      }
      pendingPermission={conn.pendingPermission}
      pendingQuestion={conn.pendingQuestion}
      pendingAskQuestion={conn.pendingAskQuestion}
      pendingPlanApproval={conn.pendingPlanApproval}
      onFocus={handleFocus}
      onSend={
        preparingHandoff
          ? (draft, mode) => {
              if (connectionReady && conn.connectionId && !switchBlocked) {
                void handoff.send(conn.connectionId, draft, mode)
              }
              // Keep the editor and its saved draft until the atomic move succeeds.
              return false
            }
          : handleSend
      }
      onCancel={handleCancel}
      onRespondPermission={handleRespondPermission}
      onAnswerQuestion={handleAnswerQuestion}
      onAnswerAskQuestion={handleAnswerAskQuestion}
      onAnswerPlanApproval={handleAnswerPlanApproval}
      modes={connectionModes}
      configOptions={connectionConfigOptions}
      modeLoading={modeLoading}
      configOptionsLoading={
        configOptionsLoading ||
        (configOptionsReadOnly && !effectiveConfigOptions)
      }
      configOptionsReadOnly={configOptionsReadOnly}
      selectorsLoading={selectorsLoading}
      selectedModeId={selectedModeId}
      onModeChange={handleModeChange}
      onConfigOptionChange={handleConfigOptionChange}
      agentType={selectedAgent}
      availableCommands={connectionCommands}
      promptSuggestion={connIsForOtherAgent ? null : conn.promptSuggestion}
      attachmentTabId={tabId}
      draftStorageKey={draftStorageKey}
      hideInput={isWelcomeMode || Boolean(acpLoadError)}
      // 新增对话的欢迎页没有转写列，不给拖宽抓手；发送过/持久化过的会话才有。
      columnResize={!isWelcomeMode}
      injectContent={composerInject}
      onInjectConsumed={handleComposerInjectConsumed}
      composerDraftRef={composerDraftRef}
      composerBanner={acpLoadErrorBanner}
      feedbackList={
        feedback.showList ? (
          <FeedbackNotesDisplay
            notes={feedback.notes}
            // Past the turn the list is the only place an unread note still
            // exists on screen, so it carries its own recovery actions rather
            // than disappearing with the turn that never read it.
            expired={feedback.notesExpired}
            onResend={feedback.resendNote}
            onDismiss={feedback.dismissNote}
          />
        ) : null
      }
      onAddFeedback={feedback.featureEnabled ? feedback.openDialog : undefined}
      feedbackAddDisabled={!feedback.canSubmit}
      isActive={isActive}
      queue={composerQueue}
      queueSaveStatus={queueSaveStatus}
      onEnqueue={
        !preparingHandoff && canQueueSubmission ? handleEnqueue : undefined
      }
      onReconnect={handleQueueReconnect}
      onQueueReorder={reorderVisibleQueue}
      onQueueEdit={handleQueueEdit}
      onQueueDelete={mqRemove}
      onQueueSteer={canSteerQueue ? handleQueueSteer : undefined}
      queueSteering={mqSteeringItemId !== null}
      getSentHistory={getSentHistory}
      editingItemId={mqEditingItemId}
      editingDraftText={editingQueueDraftText}
      editingDraftBlocks={editingQueueDraftBlocks}
      isEditingQueueItem={mqEditingItemId != null}
      onSaveQueueEdit={handleSaveQueueEdit}
      onCancelQueueEdit={handleQueueCancelEdit}
      onSteer={
        // Any working delivery channel, not just the native push: the pull
        // tool records a waiting note the agent reads on its next check, and
        // `steerChannel` swaps the copy so pull sessions never promise an
        // instant insert. Queueing remains available without either channel.
        feedback.featureEnabled && feedback.steerAvailable
          ? handleSteer
          : undefined
      }
      steerChannel={feedback.channel}
    >
      {isWelcomeMode ? (
        // Same overlay scrollbar as the sidebar / file lists (os-theme-maxcode)
        // instead of the platform's native bar. `min-h-full` on the inner column
        // keeps the original layout: content parked between two spacers, the
        // page scrolling only once it outgrows the viewport.
        <ScrollArea
          className="relative isolate h-full min-h-0"
          x="hidden"
          y="scroll"
        >
          <div className="flex min-h-full flex-col">
            <div className="flex-1" />
            <div className="mx-auto flex w-full maxcode-chat-column shrink-0 flex-col gap-6 px-4 py-4">
              <WelcomeHero />
              <div className="flex justify-center">
                <AgentSelector
                  // The selector spans the row it is given (it has to measure
                  // how much room it has), so the centring lives inside it now
                  // — the `justify-center` above only centres a full-width box.
                  align="center"
                  defaultAgentType={selectedAgent}
                  onSelect={handleAgentSelect}
                  onFallback={handleAgentFallback}
                  onOpenAgentsSettings={handleOpenAgentsSettings}
                  // Drafts remain switchable while connecting; saved
                  // conversations retain the agent they were created with.
                  disabled={dbConversationId != null || creatingConversation}
                />
              </div>
              {composerBlockedMessage ? (
                <div className="flex w-full items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                  <button
                    type="button"
                    onClick={handleOpenAgentsSettings}
                    title={composerBlockedMessage}
                    className="min-w-0 flex-1 cursor-pointer overflow-hidden text-ellipsis whitespace-nowrap text-left transition-colors hover:text-destructive/80"
                  >
                    {composerBlockedMessage}
                  </button>
                  {selectedAgentNotInstalled ? (
                    <button
                      type="button"
                      onClick={() => setComposerDiagnosticsOpen(true)}
                      className="shrink-0 rounded border border-destructive/40 px-2 py-0.5 font-medium transition-colors hover:bg-destructive/10"
                    >
                      {tDiag("button")}
                    </button>
                  ) : null}
                </div>
              ) : null}
              <ChatInput
                // Keep submissions local until the selected agent/workspace
                // connection has finished initializing.
                status={composerConnStatus}
                promptCapabilities={conn.promptCapabilities}
                defaultPath={workingDirForConnection}
                agentName={getAgentLabel(selectedAgent)}
                onFocus={handleFocus}
                agentSwitcher={agentSwitcher}
                onSend={handleSend}
                onCancel={handleCancel}
                modes={connectionModes}
                configOptions={connectionConfigOptions}
                modeLoading={modeLoading}
                configOptionsLoading={
                  configOptionsLoading ||
                  (configOptionsReadOnly && !effectiveConfigOptions)
                }
                configOptionsReadOnly={configOptionsReadOnly}
                selectorsLoading={selectorsLoading}
                selectedModeId={selectedModeId}
                onModeChange={handleModeChange}
                onConfigOptionChange={handleConfigOptionChange}
                agentType={selectedAgent}
                availableCommands={connectionCommands}
                promptSuggestion={
                  connIsForOtherAgent ? null : conn.promptSuggestion
                }
                attachmentTabId={tabId}
                draftStorageKey={draftStorageKey}
                isActive={isActive}
                queue={composerQueue}
                queueSaveStatus={queueSaveStatus}
                queueSteering={mqSteeringItemId !== null}
                onEnqueue={canQueueSubmission ? handleEnqueue : undefined}
                onReconnect={handleQueueReconnect}
                connectionError={conn.error ?? composerBlockedMessage}
                onQueueReorder={reorderVisibleQueue}
                onQueueEdit={handleQueueEdit}
                onQueueDelete={mqRemove}
                onAddFeedback={
                  feedback.featureEnabled ? feedback.openDialog : undefined
                }
                feedbackAddDisabled={!feedback.canSubmit}
                injectContent={composerInject}
                onInjectConsumed={handleComposerInjectConsumed}
                flush
                tall
              />
              <QuickActions
                onSelect={handleQuickAction}
                agentType={selectedAgent}
              />
            </div>
            <div className="flex-1" />
          </div>
        </ScrollArea>
      ) : showDraftHeader ? (
        <div className="flex h-full min-h-0 flex-col">
          {composerBlockedMessage && (
            <div className="px-4 pt-3 pb-2">
              <div className="flex w-full items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                <button
                  type="button"
                  onClick={handleOpenAgentsSettings}
                  title={composerBlockedMessage}
                  className="min-w-0 flex-1 cursor-pointer overflow-hidden text-ellipsis whitespace-nowrap text-left transition-colors hover:text-destructive/80"
                >
                  {composerBlockedMessage}
                </button>
                {selectedAgentNotInstalled ? (
                  <button
                    type="button"
                    onClick={() => setComposerDiagnosticsOpen(true)}
                    className="shrink-0 rounded border border-destructive/40 px-2 py-0.5 font-medium transition-colors hover:bg-destructive/10"
                  >
                    {tDiag("button")}
                  </button>
                ) : null}
              </div>
            </div>
          )}
          <div className="min-h-0 flex-1">{messageListNode}</div>
        </div>
      ) : (
        messageListNode
      )}
      <FeedbackDialog
        open={feedback.dialogOpen}
        onOpenChange={(open) => {
          if (open) feedback.openDialog()
          else feedback.closeDialog()
        }}
        onSubmit={feedback.submit}
        submitting={feedback.submitting}
        agentName={getAgentLabel(selectedAgent)}
        channel={feedback.channel}
      />
      <AgentDiagnosticsDialog
        open={composerDiagnosticsOpen}
        onOpenChange={setComposerDiagnosticsOpen}
        agentType={selectedAgent}
      />
    </ConversationShell>
  )
})

interface LazyConversationTabViewProps extends Omit<
  ConversationTabViewProps,
  "messageQueue" | "onSendPendingChange"
> {
  conversationStatus?: string
  visible: boolean
}

/**
 * Keep the same transcript mounted through running, unread completion, and
 * the grace period after leaving. An expired UI can release its owner to
 * the ordinary warm pool independently.
 */
const LazyConversationTabView = memo(function LazyConversationTabView({
  visible,
  conversationStatus,
  ...props
}: LazyConversationTabViewProps) {
  // Own the queue outside the virtualized transcript so idle unmounts cannot
  // discard drafts (including failed sends that return after unmount).
  // A new draft initially binds without remounting. A handoff between two
  // persisted native sessions needs a fresh timeline keyed to its own row.
  const [binding, setBinding] = useState({ id: props.conversationId, key: 0 })
  if (props.conversationId != null && binding.id !== props.conversationId) {
    setBinding({
      id: props.conversationId,
      key: binding.id == null ? binding.key : binding.key + 1,
    })
  }
  const hostHidden = useOverlayHostHidden()
  const onScreen = visible && !hostHidden
  const messageQueue = useMessageQueue(
    props.tabId,
    props.conversationId,
    visible
  )
  const [pendingSends, setPendingSends] = useState(0)
  const onSendPendingChange = useCallback((delta: number) => {
    setPendingSends((count) => count + delta)
  }, [])
  const conn = useConnection(props.tabId)
  const work = getConversationTabRetention({
    visible: false,
    hasQueuedMessages: messageQueue.queue.length > 0,
    status: conn.status,
    isViewer: conn.isViewer,
    backgroundOutstanding: conn.backgroundOutstanding + pendingSends,
    hasPendingInteraction:
      conn.pendingPermission != null ||
      conn.pendingQuestion != null ||
      conn.pendingAskQuestion != null ||
      conn.pendingPlanApproval != null,
  })
  const unread = useConversationUnreadStore(
    (state) =>
      props.conversationId != null && state.unreadIds.has(props.conversationId)
  )
  const persistent = props.conversationId != null
  const protectedNow =
    work.mounted ||
    (onScreen && persistent) ||
    isProtectedConversation(conversationStatus, unread)
  // A prompt can still be creating its database row when a user navigates away.
  useLayoutEffect(() => {
    setPaneWorking(props.tabId, work.mounted)
  }, [props.tabId, work.mounted])
  useLayoutEffect(
    () => () => {
      if (
        !isReparentUnmount(useTabStore.getState(), props.tabId, props.groupId)
      ) {
        setPaneWorking(props.tabId, false)
      }
    },
    [props.tabId, props.groupId]
  )
  const retained = useConversationRetention(
    props.tabId,
    persistent,
    protectedNow
  )
  const retention = {
    ...work,
    mounted: (persistent ? onScreen : visible) || retained,
  }
  const [idleOwnerVirtualized, setIdleOwnerVirtualized] = useState(false)
  const needsIdleOwnerHandoff = retention.preserveOwnedConnectionOnUnmount
  useEffect(() => {
    // Defer one tick: ConversationTabView first receives the preservation flag,
    // then its lifecycle ref is current before the following render unmounts it.
    const timer = setTimeout(
      () => setIdleOwnerVirtualized(needsIdleOwnerHandoff),
      0
    )
    return () => clearTimeout(timer)
  }, [needsIdleOwnerHandoff])

  if (!retention.mounted) {
    if (!needsIdleOwnerHandoff || idleOwnerVirtualized) return null
  }
  return (
    <ConversationTabView
      key={binding.key}
      {...props}
      messageQueue={messageQueue}
      onSendPendingChange={onSendPendingChange}
      preserveIdleOwnerOnUnmount={needsIdleOwnerHandoff}
    />
  )
})

// A group rect (percentages) counts as touching a container edge within this
// tolerance — ratio math can land a hair off exact 0 / 100.
const GROUP_EDGE_EPSILON = 0.1

export function ConversationDetailPanel() {
  const t = useTranslations("Folder.conversation")
  const tPane = useTranslations("Folder.conversationCard")
  const tDetails = useTranslations("Folder.sessionDetails")
  const isMobile = useIsMobile()
  const isMobileWeb = isMobile
  const {
    completeTurn: runtimeCompleteTurn,
    removeConversation: runtimeRemoveConversation,
  } = useConversationRuntimeActions()
  const { activeFolder: folder } = useActiveFolder()
  const allFolders = useAppWorkspaceStore((s) => s.allFolders)
  const tabs = useTabStore((s) => s.tabs)
  const activeTabId = useTabStore((s) => s.activeTabId)
  const groupLayout = useTabStore((s) => s.groupLayout)
  const groupOf = useTabStore((s) => s.groupOf)
  const groupSelection = useTabStore((s) => s.groupSelection)
  // Narrow: only the drop-TARGET group id (for the shell highlight ring) — the
  // per-frame x/y writes during a drag never re-render the panel.
  const dragOverGroupId = useTabStore((s) => s.tabDrag?.overGroupId ?? null)
  const dragDirection = useTabStore((s) => s.tabDrag?.direction ?? null)
  const { openNewConversationTab, closePane, switchTab, resizeGroupSplit } =
    useTabActions()
  const collapseSidebarOnNavigate = useCollapseSidebarOnNavigate()
  const newConversation = useMemo(() => {
    const activeTab = tabs.find((tab) => tab.id === activeTabId)
    if (!activeTab || activeTab.conversationId != null) return null
    const workingDir = activeTab.workingDir ?? folder?.path
    if (!workingDir) return null
    return { workingDir, folderId: activeTab.folderId }
  }, [tabs, activeTabId, folder?.path])
  const { addTask, updateTask } = useTaskContext()
  const [reloadByTabId, setReloadByTabId] = useState<Record<string, number>>({})
  const [detailsOpen, setDetailsOpen] = useState(false)

  const exportLabels = useExportLabels()

  // Background turn_complete handler: for conversations not open in tabs.
  // Subscribes via the context's primary `acp://event` listener (single
  // physical WebSocket subscription, plus seq dedup from Phase 3b).
  // `useAcpEvent` stabilizes handler identity internally, so the callback
  // can read closure values directly — no caller-side refs needed.
  useAcpEvent(
    useCallback(
      (envelope: EventEnvelope) => {
        if (envelope.type !== "turn_complete") return

        const runtimeConversationId = getConversationIdByExternalIdFromStore(
          envelope.session_id
        )
        // Event-time read: fresher than a render capture ("`conversations`
        // may lag the tab update on fast turns" below applies to the render
        // snapshot; getState() narrows that window).
        const summary = useAppWorkspaceStore
          .getState()
          .conversations.find(
            (item) => item.external_id === envelope.session_id
          )
        const matchedConversationId =
          runtimeConversationId ?? summary?.id ?? null
        if (!matchedConversationId) return

        // Match against every identifier the panel may carry for the same
        // runtime session — otherwise this background handler races the
        // panel's own completeTurn effect and double-promotes streamingTurns
        // into localTurns (visible as a duplicated assistant message until
        // the conversation is reopened from DB).
        //
        // Invariant: `tab.runtimeConversationId` is only set when the panel's
        // effectiveConversationId differs from its bound conversationId, i.e.
        // for new conversations whose session lives under a virtual (negative)
        // id. `dbId2` is always a real DB id, so a runtimeConversationId vs.
        // dbId2 comparison is unreachable and intentionally omitted.
        // `conversations` may lag the tab update on fast turns, so dbId2
        // alone (without the runtime id branch) is not a reliable signal.
        const dbId2 = summary?.id
        const isOpenInTabs = tabs.some(
          (tab) =>
            tab.conversationId === matchedConversationId ||
            tab.runtimeConversationId === matchedConversationId ||
            (dbId2 != null && tab.conversationId === dbId2)
        )
        if (isOpenInTabs) return

        // Promote liveMessage + optimisticTurns to localTurns immediately
        runtimeCompleteTurn(matchedConversationId)

        // If tab was closed while agent was responding, clean up now.
        // Event-time read: fresh via getState(), no reactive subscription.
        const session = getRuntimeSession(matchedConversationId)
        if (session?.pendingCleanup) {
          runtimeRemoveConversation(matchedConversationId)
        }
      },
      [tabs, runtimeCompleteTurn, runtimeRemoveConversation]
    )
  )

  const hasNoTabs = tabs.length === 0 && !activeTabId
  const activeConversationTab = useMemo(
    () =>
      tabs.find(
        (tab) => tab.id === activeTabId && tab.conversationId != null
      ) ?? null,
    [tabs, activeTabId]
  )
  const canReloadActiveConversation = activeConversationTab != null
  const handleReloadActiveConversation = useCallback(() => {
    if (!activeConversationTab) return
    setReloadByTabId((prev) => ({
      ...prev,
      [activeConversationTab.id]: (prev[activeConversationTab.id] ?? 0) + 1,
    }))
  }, [activeConversationTab])

  const handleNewConversation = useCallback(() => {
    if (!folder) return
    // On touch, get the sidebar out of the way so the fresh draft is visible —
    // same predicate the sidebar's own "new chat" rows collapse under.
    collapseSidebarOnNavigate()
    // Right-click "new conversation" inside a conversation tab: keep the
    // active agent when the target folder has no pinned default.
    openNewConversationTab(folder.id, folder.path, { inheritFromActive: true })
  }, [collapseSidebarOnNavigate, folder, openNewConversationTab])

  const handleCloseActiveTab = useCallback(() => {
    if (!activeTabId) return
    closePane(activeTabId)
  }, [activeTabId, closePane])

  // Narrow reactive reads for the ACTIVE conversation only — a background
  // conversation's streaming token no longer re-renders this panel. `canExport`
  // keys on the tab's persisted `conversationId`; the session-details
  // resolution keys on `runtimeConversationId ?? conversationId` (a brand-new
  // conversation streams under a virtual runtime id whose live stats differ), so
  // the two are subscribed SEPARATELY — collapsing them to one lookup would
  // diverge during the virtual→persisted reconciliation window.
  const activeExportConversationId =
    activeConversationTab?.conversationId ?? null
  const canExport = useConversationRuntimeStore(
    (s) =>
      activeExportConversationId != null &&
      s.byConversationId.get(activeExportConversationId)?.detail != null
  )

  // Resolve the active conversation's summary + live token usage the same way
  // the tab view renders them — a new conversation streams under a virtual
  // `runtimeConversationId` with its usage on `sessionStats`. Extracted so the
  // resolution is unit-tested (see active-session-details.test.ts).
  const activeRuntimeId =
    activeConversationTab?.runtimeConversationId ??
    activeConversationTab?.conversationId ??
    null
  // The transcript handles live deltas. Only changes to the inputs of
  // resolveActiveSessionDetails need to refresh the surrounding panel.
  const activeRuntimeSession = useConversationRuntimeStore(
    useShallow((s) => {
      if (activeRuntimeId == null) return null
      const session = s.byConversationId.get(activeRuntimeId)
      if (!session) return null
      const { detail, sessionStats, localTurns } = session
      return { detail, sessionStats, localTurns }
    })
  )
  // Only a cold or newly persisted conversation needs the workspace
  // fallback. An unrelated sidebar update must not refresh every pane.
  const fallbackSummary = useAppWorkspaceStore((state) =>
    activeExportConversationId != null && !activeRuntimeSession?.detail?.summary
      ? state.conversations.find((row) => row.id === activeExportConversationId)
      : undefined
  )
  const {
    summary: activeSessionSummary,
    stats: activeSessionStats,
    model: activeSessionModel,
  } = useMemo(
    () =>
      resolveActiveSessionDetails(
        activeConversationTab,
        (id) => (id === activeRuntimeId ? activeRuntimeSession : null),
        fallbackSummary ? [fallbackSummary] : []
      ),
    [
      activeConversationTab,
      activeRuntimeId,
      activeRuntimeSession,
      fallbackSummary,
    ]
  )

  const getExportData = useCallback(async () => {
    if (!activeConversationTab?.conversationId) return null
    const session = getRuntimeSession(activeConversationTab.conversationId)
    if (!session?.detail) return null
    let detail = session.detail
    // The loaded detail may be a tail WINDOW (paginated loading); an export
    // must cover the whole transcript, so fetch the legacy full response on
    // demand. The window is full when it starts at offset 0.
    if (isWindowedDetail(detail) && detail.turns_offset > 0) {
      detail = await getFolderConversation(
        session.dbConversationId ?? activeConversationTab.conversationId
      )
    }
    return {
      summary: detail.summary,
      turns: detail.turns,
      sessionStats: detail.session_stats,
      labels: exportLabels,
    }
  }, [activeConversationTab, exportLabels])

  const handleExportMarkdown = useCallback(async () => {
    try {
      const data = await getExportData()
      if (!data) return
      const result = await exportAsMarkdown(data)
      if (result === "saved") toast.success(t("exportSuccess"))
      // "cancelled": user dismissed the Save dialog — stay silent,
      // matching the downloadImage / workspace-download conventions.
    } catch (err) {
      toast.error(t("exportFailed"))
      console.error("[ConversationDetailPanel] export markdown:", err)
    }
  }, [getExportData, t])

  const handleExportHtml = useCallback(async () => {
    try {
      const data = await getExportData()
      if (!data) return
      const result = await exportAsHtml(data)
      if (result === "saved") toast.success(t("exportSuccess"))
    } catch (err) {
      toast.error(t("exportFailed"))
      console.error("[ConversationDetailPanel] export html:", err)
    }
  }, [getExportData, t])

  const handleExportImage = useCallback(async () => {
    const taskId = `export-image-${Date.now()}`
    addTask(taskId, t("exportImage"))
    updateTask(taskId, { status: "running" })
    try {
      const data = await getExportData()
      if (!data) {
        updateTask(taskId, { status: "completed" })
        return
      }
      const result = await exportAsImage(data)
      updateTask(taskId, { status: "completed" })
      if (result === "saved") toast.success(t("exportSuccess"))
    } catch (err) {
      updateTask(taskId, { status: "failed" })
      if (err instanceof ExportTooLongError) {
        toast.error(t("exportImageTooLong"))
      } else {
        toast.error(t("exportFailed"))
      }
      console.error("[ConversationDetailPanel] export image:", err)
    }
  }, [getExportData, t, addTask, updateTask])

  // Ensure no-tab state is immediately bridged to a real new-conversation tab.
  useEffect(() => {
    if (!folder) return

    if (hasNoTabs) {
      openNewConversationTab(
        folder.id,
        newConversation?.workingDir ?? folder.path
      )
    }
  }, [folder, hasNoTabs, newConversation?.workingDir, openNewConversationTab])

  // Split-group render model: the layout tree only ever produces PERCENTAGE
  // RECTS — every group shell is an absolutely-positioned SIBLING keyed by its
  // stable group id, so splits/merges/orientation flips/divider drags are pure
  // style changes and a tab that stays in its group is never reparented (a
  // reparent would remount the view and tear down a live streaming response).
  const { groups: groupRects, handles: groupHandles } = useMemo(
    () => computeRects(groupLayout),
    [groupLayout]
  )
  const orderedGroupIds = useMemo(() => leafIds(groupLayout), [groupLayout])
  const isSplit = orderedGroupIds.length > 1
  // Folder zones are a desktop presentation. Their device-local assignments
  // may still be present when the same Web client is opened at phone width,
  // but mobile navigation promises one full-width active conversation. If the
  // desktop rects keep painting there, the old folder's group remains visible
  // after the sidebar activates a conversation in another group, which looks
  // exactly like the selection jumped back. Keep the group trees mounted (and
  // keep the persisted split intact for desktop), but collapse their chrome and
  // visibility to the latest active tab while the viewport is mobile.
  const showSplitLayout = isSplit && !isMobile
  const tabsByGroup = useMemo(() => {
    const byGroup = new Map<string, typeof tabs>()
    for (const groupId of orderedGroupIds) byGroup.set(groupId, [])
    for (const tab of tabs) {
      const groupId = groupOfTab(groupOf, groupLayout, tab.id)
      const bucket = byGroup.get(groupId)
      if (bucket) {
        bucket.push(tab)
      } else {
        byGroup.set(groupId, [tab])
      }
    }
    return byGroup
  }, [tabs, groupOf, groupLayout, orderedGroupIds])

  const groupContainerRef = useRef<HTMLDivElement | null>(null)

  // Safety valve: if the dragged tab vanishes mid-drag (a remote snapshot
  // closing it), the drag-end callback on its unmounted item never fires —
  // clear the transient drag so the ghost/highlight can't linger.
  useEffect(() => {
    const st = useTabStore.getState()
    if (st.tabDrag && !tabs.some((tab) => tab.id === st.tabDrag?.tabId)) {
      st.endTabDrag()
    }
  }, [tabs])

  if (hasNoTabs) {
    return null
  }

  const renderTabWrapper = (tab: (typeof tabs)[number], groupId: string) => {
    const active = tab.id === activeTabId
    // Mobile is a single-pane navigator even when a desktop folder split is
    // persisted. Only the actual active tab may paint there; per-group
    // selections are kept solely so the desktop split can be restored.
    const visible = isMobile ? active : tab.id === groupSelection[groupId]
    if (!visible && !isPaneRetained(tab.id)) return null
    const folderPath = allFolders.find((f) => f.id === tab.folderId)?.path
    const view = (
      <LazyConversationTabView
        conversationStatus={tab.status}
        tabId={tab.id}
        conversationId={tab.conversationId}
        agentType={tab.agentType}
        workingDir={tab.workingDir ?? folderPath}
        isActive={active}
        reloadSignal={reloadByTabId[tab.id] ?? 0}
        groupId={groupId}
        visible={visible}
      />
    )
    return (
      <div
        key={tab.id}
        className={
          visible
            ? "relative h-full"
            : "conversation-tab-hidden absolute inset-0 invisible pointer-events-none"
        }
        onPointerDownCapture={
          visible && !active ? () => switchTab(tab.id) : undefined
        }
      >
        {visible && showSplitLayout && active && (
          <span className="sr-only">{t("activeConversationIndicator")}</span>
        )}
        {/* A backgrounded tab is kept mounted and merely hidden (its session is
            still live), but a "查看会话" drawer opened from it portals to the
            body — so without this it went on painting over whichever tab the
            user switched to. The flag is additive, so a visible tab inside a
            covered workspace stays hidden. */}
        <OverlayHostHiddenProvider hidden={!visible}>
          {view}
        </OverlayHostHiddenProvider>
      </div>
    )
  }

  // Plain function (NOT a component defined in render — that type identity
  // would change every render and remount the whole shell subtree).
  const renderGroupShell = (groupId: string) => {
    const rect = groupRects.get(groupId)
    if (!rect) return null
    const groupTabs = tabsByGroup.get(groupId) ?? []
    const mobileGroupActive = groupTabs.some((tab) => tab.id === activeTabId)
    // Only outer top-edge headers inherit the window-control clearance.
    const touchesTop = rect.y <= GROUP_EDGE_EPSILON
    const touchesLeft = touchesTop && rect.x <= GROUP_EDGE_EPSILON
    const touchesRight =
      touchesTop && rect.x + rect.w >= 100 - GROUP_EDGE_EPSILON
    // Each group exposes its selected conversation through the title header.
    const selTab =
      groupTabs.find((tab) => tab.id === groupSelection[groupId]) ??
      groupTabs[0] ??
      null
    const selTabFolder = selTab
      ? allFolders.find((f) => f.id === selTab.folderId)
      : undefined
    // NOTE: the header / content stay PLAIN SIBLING SLOTS (no fragment
    // around the pair) — a `false` conditional is a reconciliation hole, so the
    // content keeps its slot across split flips; wrapping would shift slots and
    // remount every live view (see group-shell-reconciliation.test.tsx).
    return (
      <div
        key={groupId}
        data-conv-group-shell={groupId}
        className={cn(
          "absolute flex min-h-0 flex-col overflow-hidden",
          isMobile &&
            !mobileGroupActive &&
            "conversation-tab-hidden invisible pointer-events-none"
        )}
        style={
          isMobile
            ? { left: 0, top: 0, width: "100%", height: "100%" }
            : {
                left: `${rect.x}%`,
                top: `${rect.y}%`,
                width: `${rect.w}%`,
                height: `${rect.h}%`,
              }
        }
        inert={isMobile && !mobileGroupActive ? true : undefined}
      >
        {showSplitLayout && selTab && (
          <div
            className="shrink-0"
            style={
              {
                ...(!touchesLeft && { "--conversation-header-left": "12px" }),
                ...(!touchesRight && { "--conversation-header-right": "12px" }),
              } as React.CSSProperties
            }
            // Clicking a non-focused group's title bar focuses that group
            // (same gesture as clicking its content) — capture phase so the
            // header's own controls still receive the event afterwards.
            onPointerDownCapture={() => {
              const selected = groupSelection[groupId]
              if (selected && selected !== useTabStore.getState().activeTabId) {
                switchTab(selected)
              }
            }}
          >
            <ConversationDetailHeader
              tabId={selTab.id}
              selectionActive={selTab.id === activeTabId}
              conversationId={selTab.conversationId}
              runtimeConversationId={selTab.runtimeConversationId ?? null}
              folderId={selTab.folderId}
              folderPath={selTabFolder?.path}
              project={selTabFolder?.kind === "chat" ? undefined : selTabFolder}
              title={selTab.title}
            />
          </div>
        )}
        <div className="relative min-h-0 flex-1 overflow-hidden">
          {groupTabs.map((tab) => renderTabWrapper(tab, groupId))}
          {/* Drop-target cue while a tab from another group hovers here. */}
          {dragOverGroupId === groupId && (
            <div
              data-split-preview={dragDirection ?? "center"}
              className="pointer-events-none absolute z-30 rounded-lg bg-primary/10 ring-2 ring-inset ring-primary/40"
              style={{
                left: dragDirection === "right" ? "50%" : 0,
                top: dragDirection === "down" ? "50%" : 0,
                width:
                  dragDirection === "left" || dragDirection === "right"
                    ? "50%"
                    : "100%",
                height:
                  dragDirection === "up" || dragDirection === "down"
                    ? "50%"
                    : "100%",
              }}
            />
          )}
        </div>
      </div>
    )
  }

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null
  const activeTabFolder = activeTab
    ? allFolders.find((f) => f.id === activeTab.folderId)
    : undefined

  return (
    <>
      <div className="flex h-full min-h-0 flex-col overflow-hidden">
        {!showSplitLayout && activeTab && (
          <ConversationDetailHeader
            tabId={activeTab.id}
            conversationId={activeTab.conversationId}
            runtimeConversationId={activeTab.runtimeConversationId ?? null}
            folderId={activeTab.folderId}
            folderPath={activeTabFolder?.path}
            project={
              activeTabFolder?.kind === "chat" ? undefined : activeTabFolder
            }
            title={activeTab.title}
          />
        )}
        <ContextMenu>
          <ContextMenuTrigger
            asChild
            disabled={isMobileWeb}
            style={isMobileWeb ? { WebkitTouchCallout: "default" } : undefined}
          >
            <div
              ref={groupContainerRef}
              className="relative min-h-0 flex-1 overflow-hidden"
            >
              {/* Flat sibling shells keyed by stable group id + divider
                  overlays — stable across every split/tile flip, otherwise
                  sibling tabs remount and a live streaming response is torn
                  down. */}
              {orderedGroupIds.map((groupId) => renderGroupShell(groupId))}
              {showSplitLayout &&
                groupHandles.map((handle) => (
                  <GroupSplitHandle
                    key={`${handle.splitId}:${handle.index}`}
                    handle={handle}
                    containerRef={groupContainerRef}
                    onResize={resizeGroupSplit}
                  />
                ))}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem
              disabled={!folder?.path}
              onSelect={handleNewConversation}
            >
              <SquarePen className="h-4 w-4" />
              {t("newConversation")}
            </ContextMenuItem>
            <ContextMenuSub>
              <ContextMenuSubTrigger disabled={!canExport}>
                <Download className="h-4 w-4" />
                {t("exportConversation")}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent>
                <ContextMenuItem onSelect={handleExportImage}>
                  <FileImage className="h-4 w-4" />
                  {t("exportImage")}
                </ContextMenuItem>
                <ContextMenuItem onSelect={handleExportMarkdown}>
                  <FileText className="h-4 w-4" />
                  {t("exportMarkdown")}
                </ContextMenuItem>
                <ContextMenuItem onSelect={handleExportHtml}>
                  <FileCode className="h-4 w-4" />
                  {t("exportHtml")}
                </ContextMenuItem>
              </ContextMenuSubContent>
            </ContextMenuSub>
            <ContextMenuItem
              disabled={!canReloadActiveConversation}
              onSelect={handleReloadActiveConversation}
            >
              <RefreshCw className="h-4 w-4" />
              {t("reload")}
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!activeSessionSummary}
              onSelect={() => setDetailsOpen(true)}
            >
              <Info className="h-4 w-4" />
              {tDetails("menuLabel")}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={!activeTabId}
              onSelect={handleCloseActiveTab}
            >
              <X className="h-4 w-4" />
              {tPane("closePane")}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>
      <TabDragGhost />
      {activeSessionSummary && (
        <SessionDetailsDialog
          open={detailsOpen}
          onOpenChange={setDetailsOpen}
          summary={activeSessionSummary}
          stats={activeSessionStats}
          model={activeSessionModel}
        />
      )}
    </>
  )
}
