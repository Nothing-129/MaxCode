"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ArrowRight, ChevronDown, Loader2, Undo2 } from "lucide-react"
import { AgentIcon } from "@/components/agent-icon"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { useIsMobile } from "@/hooks/use-mobile"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { extractAppCommandError, toErrorMessage } from "@/lib/app-error"
import { getTransport } from "@/lib/transport"
import { onTransportReconnect, subscribe } from "@/lib/platform"
import { getAgentLabel } from "@/lib/custom-agents"
import { randomUUID } from "@/lib/utils"
import {
  buildConversationDraftStorageKey,
  clearMessageInputDraftV2,
  loadMessageInputDraftV2,
  moveMessageInputDraft,
} from "@/lib/message-input-draft"
import type { AgentType, PromptDraft } from "@/lib/types"
import { useTabStore } from "@/contexts/tab-context"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import {
  HandoffContextEditor,
  contextLabel,
  contextForSend,
  preparePreview,
  type HistoryPreview,
  type Preview,
} from "./handoff-context"

export { recentContext } from "./handoff-context"
const aiPreference = "maxcode.handoff.ai"

type Move = {
  folderId?: number | null
  workingDir?: string | null
  source: number
  target: number
  agent: AgentType
  requestId: string
}

export function useAgentHandoff(
  tabId: string,
  source: number | null,
  original: AgentType
) {
  const t = useTranslations("Folder.chat.handoff")
  const [preview, setPreview] = useState<Preview | null>(null)
  const [loading, setLoading] = useState<AgentType | null>(null)
  const [open, setOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const generation = useRef(0)
  const request = useRef<string | null>(null)
  const invalidate = useCallback(() => {
    generation.current++
  }, [])
  const cancel = useCallback(() => {
    invalidate()
    setLoading(null)
    setOpen(false)
    setPreview(null)
  }, [invalidate])
  const follow = useCallback(
    (move: Move | null) => {
      if (
        !move ||
        source == null ||
        move.source !== source ||
        move.target === source
      )
        return
      const tabs = useTabStore.getState()
      const tab = tabs.tabs.find((item) => item.id === tabId)
      if (tab?.conversationId !== source) return
      const from = buildConversationDraftStorageKey(source)
      const to = buildConversationDraftStorageKey(move.target)
      // A different client can win the race. Keep this device's unsent draft.
      if (request.current && request.current === move.requestId)
        clearMessageInputDraftV2(from)
      else if (!loadMessageInputDraftV2(to)) moveMessageInputDraft(from, to)
      const binding = [
        tabId,
        move.target,
        move.agent,
        tab.title,
        move.target,
      ] as const
      if (move.folderId != null && move.workingDir)
        tabs.bindConversationTab(...binding, move.folderId, move.workingDir)
      else tabs.bindConversationTab(...binding)
      void useAppWorkspaceStore.getState().refreshConversations()
    },
    [source, tabId]
  )
  useEffect(() => {
    if (source == null) return
    let live = true
    const check = () =>
      getTransport()
        .call<Move | null>("chat_handoff_status", { source })
        .then((result) => {
          if (live) follow(result)
        })
        .catch(() => {})
    const unsub = subscribe<Move>("chat-handoff://changed", (move) => {
      if (live && move.source === source) void check()
    })
    void unsub
      .then(() => {
        if (live) void check()
      })
      .catch(() => {})
    const off = onTransportReconnect(check)
    return () => {
      live = false
      invalidate()
      off?.()
      void unsub.then((fn) => fn()).catch(() => {})
    }
  }, [source, follow, invalidate])
  const choose = async (
    agent: AgentType,
    enableAI?: boolean,
    folderId?: number
  ) => {
    if (!source || request.current) return
    if (agent === original && folderId == null) {
      cancel()
      return
    }
    const prior =
      preview?.agent === agent && preview.folder?.id === folderId
        ? preview
        : null
    let ai = enableAI ?? false
    try {
      if (enableAI !== undefined)
        localStorage.setItem(aiPreference, enableAI ? "1" : "0")
      else if (!prior || prior.rounds === "smart")
        ai = localStorage.getItem(aiPreference) === "1"
    } catch {
      // Storage can be unavailable. Only honor an explicit choice this time.
    }
    const token = ++generation.current
    if (!prior) setOpen(false)
    setLoading(agent)
    try {
      const data = await getTransport().call<HistoryPreview>("chat_handoff", {
        source,
        agent,
        folderId,
        ai,
      })
      if (token === generation.current) {
        if (data.folder?.id !== folderId) throw new Error(t("stale"))
        if (data.folder && !prior) setOpen(true)
        // Refresh only the selected range. A manually written excerpt must
        // never be replaced by the full transcript without an explicit choice.
        setPreview(
          preparePreview({ ...data, aiRequested: ai }, agent, t, prior)
        )
      }
    } catch (error) {
      if (token === generation.current)
        toast.error(t("failed"), { description: toErrorMessage(error) })
    } finally {
      if (token === generation.current) setLoading(null)
    }
  }
  const send = async (
    connectionId: string,
    draft: PromptDraft,
    modeId?: string | null
  ) => {
    if (!source || !preview || loading || request.current) return
    if (preview.stale) {
      setOpen(true)
      return
    }
    const { agent, revision } = preview
    const { context, historyBefore } = contextForSend(preview, source)
    const requestId = randomUUID()
    request.current = requestId
    setSending(true)
    try {
      const { target } = await getTransport().call<{ target: number }>(
        "chat_handoff",
        {
          source,
          agent,
          folderId: preview.folder?.id,
          submit: {
            requestId,
            connectionId,
            context,
            historyBefore,
            revision,
            displayText: draft.displayText,
            blocks: draft.blocks,
            modeId,
          },
        }
      )
      follow({
        source,
        target,
        agent,
        requestId,
        folderId: preview.folder?.id,
        workingDir: preview.folder?.path,
      })
    } catch (error) {
      // Reconcile a lost response without submitting the prompt a second time.
      const move = await getTransport()
        .call<Move | null>("chat_handoff_status", { source })
        .catch(() => null)
      if (move) follow(move)
      else if (
        extractAppCommandError(error)?.i18n_key === "Folder.chat.handoff.stale"
      ) {
        setPreview({ ...preview, stale: true })
        setOpen(true)
      } else toast.error(t("failed"), { description: toErrorMessage(error) })
    } finally {
      request.current = null
      setSending(false)
    }
  }
  const target = loading ?? preview?.agent
  const banner =
    target && source != null ? (
      <div
        className="mb-2 flex min-w-0 items-center gap-2"
        data-agent-handoff=""
      >
        {preview && preview.agent === target ? (
          <HandoffPanel
            key={target}
            original={original}
            preview={preview}
            open={open}
            onOpenChange={setOpen}
            sending={sending}
            refreshing={!!loading}
            onCancel={cancel}
            onRefresh={() => void choose(target, undefined, preview.folder?.id)}
          >
            <HandoffContextEditor
              key={preview.revision}
              source={source}
              preview={preview}
              busy={!!loading || sending}
              onAIChange={(enabled) =>
                void choose(target, enabled, preview.folder?.id)
              }
              onChange={setPreview}
            />
          </HandoffPanel>
        ) : (
          <div
            role="status"
            className="flex min-w-0 items-center gap-2 px-1 text-sm"
          >
            {original === target ? (
              t("switchFolder")
            ) : (
              <AgentRoute original={original} target={target} />
            )}
            <Loader2 className="size-4 shrink-0 animate-spin" />
          </div>
        )}
        {loading && !open && (
          <Button type="button" variant="ghost" size="sm" onClick={cancel}>
            {t("cancel")}
          </Button>
        )}
      </div>
    ) : null
  return { preview, loading, sending, choose, cancel, send, banner }
}

function AgentRoute({
  original,
  target,
}: {
  original: AgentType
  target: AgentType
}) {
  return (
    <span
      dir="ltr"
      className="inline-flex min-w-0 items-center gap-1.5 font-medium"
    >
      <span aria-hidden className="flex shrink-0">
        <AgentIcon agentType={original} className="size-[1.1em]" />
      </span>
      <span className="max-w-[38%] shrink-0 truncate">
        {getAgentLabel(original)}
      </span>
      <ArrowRight
        aria-hidden
        className="size-[1.05em] shrink-0 text-muted-foreground"
      />
      <span aria-hidden className="flex shrink-0">
        <AgentIcon agentType={target} className="size-[1.1em]" />
      </span>
      <span className="truncate">{getAgentLabel(target)}</span>
    </span>
  )
}

function HandoffPanel({
  original,
  preview,
  open,
  onOpenChange,
  sending,
  refreshing,
  onCancel,
  onRefresh,
  children,
}: {
  original: AgentType
  preview: Preview
  open: boolean
  onOpenChange: (value: boolean) => void
  sending: boolean
  refreshing: boolean
  onCancel: () => void
  onRefresh: () => void
  children: React.ReactNode
}) {
  const t = useTranslations("Folder.chat.handoff")
  const mobile = useIsMobile()
  const target = getAgentLabel(preview.agent)
  const path = preview.folder?.path
  const routeName = path
    ? `${t("switchFolder")}: ${path}`
    : `${getAgentLabel(original)} → ${target}`
  const route = path ? (
    <span className="truncate" dir="ltr" title={path}>
      {t("switchFolder")} → {path.split(/[\\/]/).filter(Boolean).pop() ?? path}
    </span>
  ) : (
    <AgentRoute original={original} target={preview.agent} />
  )
  const label = preview.stale ? t("refresh") : contextLabel(preview, t)
  const hint = path
    ? t("folderHint", { path })
    : t(preview.target ? "resume" : "onSend", { agent: target })
  const trigger = (
    <button
      type="button"
      className="inline-flex h-9 min-w-0 max-w-full items-center gap-2 rounded-full bg-muted px-3 text-[0.8125rem] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-expanded:bg-accent md:h-8"
      title={hint}
      aria-label={`${routeName}, ${label}`}
    >
      {route}
      <span aria-hidden className="h-3.5 w-px shrink-0 bg-foreground/15" />
      <span className="max-w-[38%] shrink-0 truncate text-muted-foreground">
        {label}
      </span>
      {refreshing || sending ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin" />
      ) : (
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      )}
    </button>
  )
  const content = (
    <>
      <div
        className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-5"
        onContextMenu={(event) => event.stopPropagation()}
      >
        <div className="space-y-1">
          {mobile ? (
            <DrawerTitle className="flex text-lg">{route}</DrawerTitle>
          ) : (
            <h2 className="flex text-base">{route}</h2>
          )}
          <p className="text-sm break-all text-muted-foreground">{hint}</p>
        </div>
        {preview.stale && (
          <div
            className="flex flex-wrap items-center gap-2 rounded-xl bg-muted p-3 text-sm"
            role="alert"
          >
            {t("stale")}
            <button
              type="button"
              disabled={refreshing || sending}
              className="font-medium underline underline-offset-2"
              onClick={onRefresh}
            >
              {t("refresh")}
            </button>
          </div>
        )}
        {children}
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t px-4 py-3">
        <Button
          type="button"
          variant="ghost"
          disabled={sending}
          className="text-muted-foreground"
          onClick={onCancel}
        >
          <Undo2 aria-hidden />
          {t("cancel")}
        </Button>
        <Button
          type="button"
          shape="pill"
          className="h-10 bg-foreground px-6 text-background hover:bg-foreground/85 md:h-9"
          onClick={() => onOpenChange(false)}
        >
          {refreshing && <Loader2 className="animate-spin" />}
          {t("done")}
        </Button>
      </div>
    </>
  )
  return mobile ? (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      modal
      disablePointerDismissal={false}
      showSwipeHandle
    >
      <DrawerTrigger render={trigger} />
      <DrawerContent
        showCloseButton={false}
        overlayClassName="bg-black/25 dark:bg-black/50 supports-backdrop-filter:backdrop-blur-[2px]"
        className="rounded-3xl pb-[env(safe-area-inset-bottom)]"
        style={{
          bottom:
            "max(0px, calc(100% - var(--maxcode-visual-viewport-height, 100%) - var(--maxcode-visual-viewport-top, 0px)))",
          maxHeight:
            "calc(var(--maxcode-visual-viewport-height, 100dvh) - 2rem)",
        }}
      >
        {content}
      </DrawerContent>
    </Drawer>
  ) : (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        aria-label={routeName}
        className="w-[30rem] max-w-(--radix-popover-content-available-width) max-h-(--radix-popover-content-available-height) gap-0 overflow-hidden rounded-3xl p-0 shadow-xl"
      >
        {content}
      </PopoverContent>
    </Popover>
  )
}
