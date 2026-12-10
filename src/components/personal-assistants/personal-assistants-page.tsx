"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import {
  Bot,
  BriefcaseBusiness,
  CalendarClock,
  Hourglass,
  MessageSquare,
  Plus,
  Settings2,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { AgentIcon } from "@/components/agent-icon"
import { CanvasConversationSurface } from "@/components/canvas/canvas-conversation-surface"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { WorkbenchPageTitle } from "@/components/workbench/workbench-page-title"
import { getFolder, getFolderConversation } from "@/lib/api"
import { toErrorMessage } from "@/lib/app-error"
import { getAgentLabel } from "@/lib/custom-agents"
import {
  personalAssistantList,
  personalAssistantOpenChat,
  type PersonalAssistant,
} from "@/lib/personal-assistants-api"
import { onTransportReconnect } from "@/lib/platform"
import type { FolderDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import { AssistantActivity } from "./assistant-activity"
import { AssistantEditor } from "./assistant-editor"
import { AssistantWork } from "./assistant-work"

const privateConversationFolder = {
  folderId: null,
  editable: false,
  onSelectFolder: () => {},
  onSelectChatMode: () => {},
}

export function PersonalAssistantsPageTitle() {
  const t = useTranslations("personalAssistants")
  return <WorkbenchPageTitle title={t("title")} />
}

export function PersonalAssistantsPage() {
  const t = useTranslations("personalAssistants")
  const [assistants, setAssistants] = useState<PersonalAssistant[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editing, setEditing] = useState<PersonalAssistant | null | undefined>()
  const [editorLoading, setEditorLoading] = useState(false)
  const rosterRequest = useRef({ version: 0 })
  const selected =
    assistants?.find((assistant) => assistant.id === selectedId) ??
    assistants?.[0]

  const refresh = useCallback(async () => {
    const version = ++rosterRequest.current.version
    try {
      const roster = await personalAssistantList()
      if (version !== rosterRequest.current.version) return
      setAssistants(roster)
      setError(null)
    } catch (cause) {
      if (version === rosterRequest.current.version)
        setError(toErrorMessage(cause))
    }
  }, [])

  useEffect(() => {
    const request = rosterRequest.current
    let disposed = false
    queueMicrotask(() => {
      if (!disposed) void refresh()
    })
    const offReconnect = onTransportReconnect(() => void refresh())
    return () => {
      disposed = true
      ++request.version
      offReconnect?.()
    }
  }, [refresh])

  function updateAssistant(updated: PersonalAssistant) {
    ++rosterRequest.current.version
    setAssistants((current) => {
      if (!current?.some((assistant) => assistant.id === updated.id)) {
        return [...(current ?? []), updated]
      }
      return current.map((assistant) =>
        assistant.id === updated.id ? updated : assistant
      )
    })
    setError(null)
  }

  async function editAssistant(assistantId: string) {
    setEditorLoading(true)
    try {
      // A running session may write MEMORY.md. Fetch again before showing an
      // editable copy so a plain save cannot restore the old roster snapshot.
      const current = (await personalAssistantList()).find(
        (assistant) => assistant.id === assistantId
      )
      if (!current) {
        setAssistants(
          (roster) => roster?.filter((item) => item.id !== assistantId) ?? []
        )
        return
      }
      updateAssistant(current)
      setEditing(current)
    } catch (cause) {
      toast.error(toErrorMessage(cause))
    } finally {
      setEditorLoading(false)
    }
  }

  return (
    <div
      data-personal-assistants
      className="flex h-full min-h-0 min-w-0 flex-col bg-background md:flex-row"
    >
      <aside
        className="flex shrink-0 flex-col border-b border-border/70 bg-muted/15 px-3 py-2.5 md:w-52 md:min-h-0 md:border-e md:border-b-0 md:px-2.5 md:py-3 lg:w-60"
        aria-label={t("assistantList")}
      >
        <div className="flex items-center justify-between gap-2 px-1">
          <h2 className="text-sm font-semibold">{t("assistantList")}</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => setEditing(null)}
            disabled={editorLoading}
            title={t("newAssistant")}
            aria-label={t("newAssistant")}
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
        </div>
        {assistants && assistants.length > 0 && (
          <ul
            className="mt-2 flex min-h-0 gap-1 overflow-x-auto md:flex-col md:overflow-x-hidden md:overflow-y-auto"
            aria-label={t("selectAssistant")}
          >
            {assistants.map((assistant) => (
              <li key={assistant.id} className="min-w-0 shrink-0">
                <Button
                  type="button"
                  variant="ghost"
                  className={cn(
                    "w-full justify-start gap-2 px-2.5",
                    selected?.id === assistant.id &&
                      "bg-accent text-accent-foreground"
                  )}
                  onClick={() => setSelectedId(assistant.id)}
                  aria-pressed={selected?.id === assistant.id}
                  title={assistant.name}
                >
                  <Bot className="size-4 shrink-0" aria-hidden="true" />
                  <span className="max-w-32 truncate md:max-w-none">
                    {assistant.name}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {error && (
          <div className="flex items-center justify-center gap-2 border-b border-border/70 px-4 py-2">
            <p className="wrap-anywhere text-sm text-destructive" role="alert">
              {error}
            </p>
            <Button size="sm" variant="outline" onClick={() => void refresh()}>
              {t("retry")}
            </Button>
          </div>
        )}
        {selected ? (
          <AssistantWorkspace
            key={selected.id}
            assistant={selected}
            onUpdate={updateAssistant}
            onEdit={() => void editAssistant(selected.id)}
            editing={editorLoading}
          />
        ) : assistants === null ? (
          !error && (
            <p
              role="status"
              className="m-auto p-4 text-sm text-muted-foreground"
            >
              {t("loading")}
            </p>
          )
        ) : (
          <div className="m-auto flex max-w-md flex-col items-center gap-3 p-6 text-center">
            <div className="grid size-11 place-items-center rounded-xl border border-border bg-muted/40">
              <Bot
                className="size-5 text-muted-foreground"
                aria-hidden="true"
              />
            </div>
            <h2 className="text-base font-semibold">{t("emptyTitle")}</h2>
            <p className="text-sm text-muted-foreground">
              {t("emptyDescription")}
            </p>
            <Button onClick={() => setEditing(null)}>{t("create")}</Button>
          </div>
        )}
      </div>
      {editing !== undefined && (
        <AssistantEditor
          key={editing?.id ?? "new"}
          assistant={editing}
          onCancel={() => setEditing(undefined)}
          onSaved={(updated) => {
            updateAssistant(updated)
            setSelectedId(updated.id)
            setEditing(undefined)
            toast.success(t("saved"))
          }}
        />
      )}
    </div>
  )
}

function AssistantWorkspace({
  assistant,
  onUpdate,
  onEdit,
  editing,
}: {
  assistant: PersonalAssistant
  onUpdate: (assistant: PersonalAssistant) => void
  onEdit: () => void
  editing: boolean
}) {
  const t = useTranslations("personalAssistants")
  const [tab, setTab] = useState("chat")

  return (
    <Tabs value={tab} onValueChange={setTab} className="h-full min-h-0 gap-0">
      <header className="shrink-0 border-b border-border/70 px-4 pt-3 sm:px-6 sm:pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              className="truncate text-base font-semibold sm:text-lg"
              title={assistant.name}
            >
              {assistant.name}
            </h2>
            <dl className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {(["brain", "worker"] as const).map((field) => (
                <div key={field} className="flex items-center gap-1.5">
                  <dt>{t(field)}</dt>
                  <dd className="inline-flex items-center gap-1 text-foreground">
                    <span aria-hidden="true">
                      <AgentIcon
                        agentType={assistant[field]}
                        className="size-3"
                      />
                    </span>
                    {getAgentLabel(assistant[field])}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onEdit}
            disabled={editing}
            aria-busy={editing}
            aria-label={t("editAssistant")}
            title={t("editAssistant")}
          >
            {editing ? (
              <Hourglass className="size-4" aria-hidden="true" />
            ) : (
              <Settings2 className="size-4" aria-hidden="true" />
            )}
          </Button>
        </div>
        <TabsList variant="line" aria-label={t("title")} className="mt-2">
          <TabsTrigger value="chat">
            <MessageSquare aria-hidden="true" />
            {t("chat")}
          </TabsTrigger>
          <TabsTrigger value="work">
            <BriefcaseBusiness aria-hidden="true" />
            {t("tasks")}
          </TabsTrigger>
          <TabsTrigger value="activity">
            <CalendarClock aria-hidden="true" />
            {t("activity.tab")}
          </TabsTrigger>
        </TabsList>
      </header>
      <TabsContent value="chat" forceMount className="min-h-0 overflow-hidden">
        <AssistantChat
          assistant={assistant}
          onUpdate={onUpdate}
          active={tab === "chat"}
        />
      </TabsContent>
      <TabsContent value="work" forceMount className="min-h-0 overflow-hidden">
        <AssistantWork assistantId={assistant.id} />
      </TabsContent>
      <TabsContent value="activity" className="min-h-0 overflow-hidden">
        <AssistantActivity assistantId={assistant.id} />
      </TabsContent>
    </Tabs>
  )
}

function AssistantChat({
  assistant,
  onUpdate,
  active,
}: {
  assistant: PersonalAssistant
  onUpdate: (assistant: PersonalAssistant) => void
  active: boolean
}) {
  const t = useTranslations("personalAssistants")
  const { id, conversationId, brain } = assistant
  const [workspace, setWorkspace] = useState<{
    conversationId: number
    folder: FolderDetail
  } | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const openingRef = useRef(false)

  useEffect(() => {
    if (conversationId == null) return
    let disposed = false
    void (async () => {
      try {
        const { summary } = await getFolderConversation(conversationId, {
          tailTurns: 1,
        })
        const folder = await getFolder(summary.folder_id)
        if (!disposed) {
          setWorkspace({ conversationId, folder })
          setFolderError(null)
        }
      } catch (cause) {
        if (!disposed) setFolderError(toErrorMessage(cause))
      }
    })()
    return () => {
      disposed = true
    }
  }, [conversationId, attempt])

  async function openConversation() {
    if (openingRef.current) return
    openingRef.current = true
    setOpening(true)
    setOpenError(null)
    try {
      const opened = await personalAssistantOpenChat(id)
      onUpdate(opened)
      setFolderError(null)
      if (opened.conversationId === conversationId) {
        setAttempt((previous) => previous + 1)
      }
    } catch (cause) {
      const message = toErrorMessage(cause)
      if (conversationId == null) setOpenError(message)
      else setFolderError(message)
    } finally {
      openingRef.current = false
      setOpening(false)
    }
  }

  if (conversationId != null && workspace?.conversationId === conversationId) {
    const contextKey = `personal-assistant:${id}:${conversationId}`
    return (
      <CanvasConversationSurface
        key={contextKey}
        contextKey={contextKey}
        conversationId={conversationId}
        agentType={brain}
        draftTarget={{
          kind: "folder",
          folderId: workspace.folder.id,
          workingDir: workspace.folder.path,
        }}
        folderPickerOverride={privateConversationFolder}
        isActive={active}
        className="mx-auto max-w-5xl"
      />
    )
  }

  return (
    <div className="grid h-full place-items-center overflow-y-auto px-5 py-6">
      {conversationId != null ? (
        folderError ? (
          <div className="grid max-w-md justify-items-center gap-3 text-center">
            <p role="alert" className="wrap-anywhere text-sm text-destructive">
              {t("chatUnavailable")} {folderError}
            </p>
            <Button
              variant="outline"
              disabled={opening}
              onClick={() => void openConversation()}
            >
              {t("retry")}
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t("loading")}
          </p>
        )
      ) : (
        <div className="grid max-w-md justify-items-center gap-3 text-center">
          <MessageSquare
            className="size-6 text-muted-foreground"
            aria-hidden="true"
          />
          <p className="text-sm text-muted-foreground">
            {t("chatDescription")}
          </p>
          <Button
            disabled={opening}
            aria-busy={opening}
            onClick={() => void openConversation()}
          >
            {opening && <Hourglass className="size-4" aria-hidden="true" />}
            {t(opening ? "loading" : "openChat")}
          </Button>
          {openError && (
            <p role="alert" className="wrap-anywhere text-sm text-destructive">
              {openError}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
