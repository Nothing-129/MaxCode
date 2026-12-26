"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ArrowRight, Loader2, X } from "lucide-react"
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
  contextForSend,
  preparePreview,
  type HistoryPreview,
  type Preview,
} from "./handoff-context"

export { recentContext } from "./handoff-context"
type Move = {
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
  const [sending, setSending] = useState(false)
  const generation = useRef(0)
  const request = useRef<string | null>(null)
  const invalidate = useCallback(() => {
    generation.current++
  }, [])
  const cancel = useCallback(() => {
    invalidate()
    setLoading(null)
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
      tabs.bindConversationTab(
        tabId,
        move.target,
        move.agent,
        tab.title,
        move.target
      )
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
  const choose = async (agent: AgentType) => {
    if (!source || request.current) return
    if (agent === original) {
      cancel()
      return
    }
    const token = ++generation.current
    setLoading(agent)
    try {
      const data = await getTransport().call<HistoryPreview>("chat_handoff", {
        source,
        agent,
      })
      if (token === generation.current) {
        // Refresh only the selected range. A manually written excerpt must
        // never be replaced by the full transcript without an explicit choice.
        const prior = preview?.agent === agent ? preview : null
        setPreview(preparePreview(data, agent, t, prior))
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
      toast.error(t("stale"))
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
      follow({ source, target, agent, requestId })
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
      } else toast.error(t("failed"), { description: toErrorMessage(error) })
    } finally {
      request.current = null
      setSending(false)
    }
  }
  const banner =
    preview || loading ? (
      <div
        className="mx-2 mb-1 rounded-xl border bg-muted/40 px-3 py-2 text-xs"
        data-agent-handoff=""
      >
        <div className="flex items-center gap-2">
          <span className="truncate">{getAgentLabel(original)}</span>
          {loading || sending ? (
            <Loader2 className="size-3 shrink-0 animate-spin" />
          ) : (
            <ArrowRight className="size-3 shrink-0" />
          )}
          <strong className="min-w-0 truncate">
            {getAgentLabel(loading ?? preview!.agent)}
          </strong>
          {preview?.target && !loading ? (
            <span className="text-muted-foreground">{t("resume")}</span>
          ) : null}
          <button
            type="button"
            disabled={sending}
            className="ms-auto rounded p-1 hover:bg-muted"
            aria-label={t("cancel")}
            title={t("cancel")}
            onClick={cancel}
          >
            <X className="size-4" />
          </button>
        </div>
        {preview?.stale && !loading && (
          <div className="my-1 flex flex-wrap items-center gap-2" role="alert">
            <span>{t("stale")}</span>
            <button
              type="button"
              className="font-medium underline underline-offset-2"
              onClick={() => void choose(preview.agent)}
            >
              {t("refresh")}
            </button>
          </div>
        )}
        {preview && !loading && source != null && (
          <HandoffContextEditor
            key={preview.agent}
            source={source}
            preview={preview}
            sending={sending}
            onChange={setPreview}
          />
        )}
      </div>
    ) : null
  return { preview, loading, sending, choose, cancel, send, banner }
}
