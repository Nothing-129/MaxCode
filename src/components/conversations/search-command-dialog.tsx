"use client"

import { conversationDisplayStatus } from "@/lib/conversation-lab"
import { useState, useEffect, useRef, useCallback, useMemo } from "react"
import { formatDistanceToNow } from "date-fns"
import { enUS, zhCN, zhTW } from "date-fns/locale"
import { File, Folder } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { toast } from "sonner"
import { useAuxPanelContext } from "@/contexts/aux-panel-context"
import { useActiveFolder } from "@/contexts/active-folder-context"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { useTabActions } from "@/contexts/tab-context"
import { useWorkbenchRoute } from "@/contexts/workbench-route-context"
import { useWorkspaceActions } from "@/contexts/workspace-context"
import {
  listAllConversations,
  listConversationAgents,
  searchConversationMessages,
  type ConversationMessageHit,
} from "@/lib/api"
import { requestSearchJump } from "@/lib/message-search-jump"
import type {
  AgentType,
  ConversationStatus,
  DbConversationSummary,
} from "@/lib/types"
import { useFileTree, type FlatFileEntry } from "@/hooks/use-file-tree"
import { compareAgentType } from "@/lib/types"
import { getAgentLabel } from "@/lib/custom-agents"
import { AgentIcon } from "@/components/agent-icon"
import { ConversationStatusDot } from "@/components/conversations/conversation-status-dot"
import { useConversationStatusDisplay } from "@/lib/conversation-status-prefs"
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from "@/components/ui/command"
import { FolderSelect } from "@/components/shared/folder-select"
import { cn } from "@/lib/utils"
import { formatConversationTitle } from "@/lib/conversation-title"

type SearchTab = "conversations" | "messages" | "files"

interface SearchCommandDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function SearchCommandDialog({
  open,
  onOpenChange,
}: SearchCommandDialogProps) {
  const t = useTranslations("Folder.search")
  const locale = useLocale()
  const showStatus = useConversationStatusDisplay()
  const dateFnsLocale =
    locale === "zh-CN" ? zhCN : locale === "zh-TW" ? zhTW : enUS
  const { activeFolder: folder } = useActiveFolder()
  const folders = useAppWorkspaceStore((s) => s.allFolders)
  const [selectedFolderId, setSelectedFolderId] = useState<number | null>(null)
  const allConversations = useAppWorkspaceStore((s) => s.conversations)
  const conversations = useMemo(
    () =>
      selectedFolderId == null
        ? allConversations
        : allConversations.filter((c) => c.folder_id === selectedFolderId),
    [allConversations, selectedFolderId]
  )
  const { openTab } = useTabActions()
  const { openConversations } = useWorkbenchRoute()
  const { openFilePreview } = useWorkspaceActions()
  const { revealInFileTree } = useAuxPanelContext()

  const [activeTab, setActiveTab] = useState<SearchTab>("conversations")
  // The search box owns the keyboard: the dialog opens with the cursor in it,
  // and switching tabs or agent filters leaves it there, so typing always
  // searches.
  const inputRef = useRef<HTMLInputElement>(null)
  const switchTab = useCallback((tab: SearchTab) => {
    setActiveTab(tab)
    inputRef.current?.focus()
  }, [])
  const [query, setQuery] = useState("")
  const [agentFilter, setAgentFilter] = useState<AgentType | null>(null)
  const [results, setResults] = useState<DbConversationSummary[]>([])
  const [searching, setSearching] = useState(false)
  const [hits, setHits] = useState<ConversationMessageHit[]>([])
  const [failed, setFailed] = useState(false)
  const [more, setMore] = useState<(() => void) | null>(null)
  const summaries = useMemo(
    () => new Map(results.map((c) => [c.id, c])),
    [results]
  )
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  const folderPath = folder?.path ?? ""

  const { allFiles: filteredFiles, loading: filesLoading } = useFileTree({
    folderPath,
    enabled: open && activeTab === "files",
    query,
  })

  // A collapsed archive may contain the only sessions for an agent. Fetch
  // distinct types, not the archive, and keep the normal search unrestricted.
  const deferred = useAppWorkspaceStore((s) => s.deferSettled)
  const [agents, setAgents] = useState<AgentType[] | null>(null)
  useEffect(() => {
    let current = true
    setAgents(null)
    if (open && deferred) {
      void listConversationAgents(selectedFolderId).then(
        (types) => {
          if (current) setAgents(types)
        },
        () => {} // Fall back to known agents if the query is unavailable.
      )
    }
    return () => {
      current = false
    }
  }, [open, deferred, selectedFolderId])
  const availableAgents = Array.from(
    new Set(agents ?? conversations.map((c) => c.agent_type))
  ).sort(compareAgentType)

  // Cancel obsolete searches when the scope, query, tab or dialog changes.
  useEffect(() => {
    if (!open || activeTab === "files") return
    const controller = new AbortController()
    const messages = activeTab === "messages"
    const enabled = Boolean(query.trim() || (!messages && agentFilter))
    let canceled = false
    setResults([])
    setHits([])
    setFailed(false)
    setMore(null)
    setSearching(enabled)
    debounceRef.current = setTimeout(async () => {
      if (!enabled) return
      try {
        const data = await listAllConversations({
          folder_ids: selectedFolderId == null ? null : [selectedFolderId],
          search: messages ? null : query.trim() || null,
          agent_type: agentFilter,
        })
        if (canceled) return
        setResults(data)
        if (messages) {
          const ids = data
            .filter((c) => !c.hide_from_conversation_list && !c.parent_id)
            .map((c) => c.id)
          let offset = 0
          const next = async () => {
            if (canceled) return
            setMore(null)
            setSearching(true)
            try {
              const page = ids.slice(offset, offset + 64)
              for await (const batch of searchConversationMessages(
                page,
                query,
                controller.signal
              )) {
                if (canceled) return
                setHits((previous) => [...previous, ...batch])
              }
              offset += page.length
              if (!canceled && offset < ids.length) setMore(() => next)
            } catch {
              if (!canceled) setFailed(true)
            } finally {
              if (!canceled) setSearching(false)
            }
          }
          await next()
        }
      } catch {
        if (!canceled) setFailed(true)
      } finally {
        if (!canceled) setSearching(false)
      }
    }, 300)
    return () => {
      canceled = true
      controller.abort()
      clearTimeout(debounceRef.current)
    }
  }, [open, query, agentFilter, selectedFolderId, activeTab])

  // Reset state when dialog closes
  useEffect(() => {
    if (!open) {
      setSelectedFolderId(null)
      setQuery("")
      setAgentFilter(null)
      setResults([])
      setActiveTab("conversations")
    }
  }, [open])

  const handleSelectConversation = useCallback(
    (conv: DbConversationSummary, hit?: ConversationMessageHit) => {
      // Leave any workbench route (e.g. Automations) so the picked conversation
      // isn't stranded behind the route overlay — covers re-selecting the
      // already-active tab, which doesn't change activeTabId.
      openConversations()
      const opened = openTab(
        conv.folder_id,
        conv.id,
        conv.agent_type,
        conv.title ?? undefined
      )
      if (!opened) {
        toast.info(t("folderZoneOccupied"))
        return
      }
      requestSearchJump(hit ?? null, query)
      onOpenChange(false)
    },
    [openTab, onOpenChange, openConversations, t, query]
  )

  const handleSelectFile = useCallback(
    (entry: FlatFileEntry) => {
      if (entry.kind === "dir") {
        revealInFileTree(entry.relativePath)
      } else {
        // Reveal parent directory in file tree, then open the file
        const lastSlash = entry.relativePath.lastIndexOf("/")
        if (lastSlash > 0) {
          revealInFileTree(entry.relativePath.slice(0, lastSlash))
        }
        openFilePreview(entry.relativePath)
      }
      onOpenChange(false)
    },
    [revealInFileTree, openFilePreview, onOpenChange]
  )

  const placeholder =
    activeTab === "files"
      ? t("filePlaceholder")
      : activeTab === "messages"
        ? t("messagePlaceholder")
        : t("placeholder")

  return (
    <CommandDialog
      title={
        activeTab === "files" && folder
          ? t("dialogTitleWithFolder", { name: folder.name })
          : t("dialogTitle")
      }
      open={open}
      onOpenChange={onOpenChange}
      // Conversation results arrive in last-updated order and files are ranked above.
      shouldFilter={false}
      // Not `autoFocus`: an input focused while mounting takes focus before
      // the focus trap starts listening, so the trap never records it and has
      // nothing to pull focus back to when the chat composer behind the dialog
      // refocuses itself at the end of a turn — the rest of the query would be
      // typed into the composer.
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        inputRef.current?.focus()
      }}
    >
      {/* Folder context header */}
      {activeTab !== "files" && (
        <div className="flex min-w-0 items-center gap-2 border-b py-2.5 pl-4 pr-16">
          <label
            htmlFor="conversation-search-scope"
            className="shrink-0 text-sm"
          >
            {t("dialogTitle")}
          </label>
          <FolderSelect
            id="conversation-search-scope"
            folders={(folders ?? []).filter((item) => item.kind !== "chat")}
            value={selectedFolderId}
            onChange={(folderId) => {
              setSelectedFolderId(folderId)
              setAgentFilter(null)
            }}
            allLabel={t("allFolders")}
            onSelectAll={() => {
              setSelectedFolderId(null)
              setAgentFilter(null)
            }}
            title={t("searchScope")}
            variant="field"
            className="rounded-md"
          />
        </div>
      )}
      {activeTab === "files" && folder && (
        <div className="flex min-w-0 items-center gap-2 border-b py-2.5 pl-4 pr-16">
          <Folder className="w-4 h-4 shrink-0 text-muted-foreground" />
          <span className="text-sm font-medium truncate">
            {t("dialogTitleWithFolder", { name: folder.name })}
          </span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-0 border-b px-3">
        <button
          onMouseDown={(e) => e.preventDefault()}
          aria-pressed={activeTab === "conversations"}
          onClick={() => switchTab("conversations")}
          className={cn(
            "relative h-9 px-3 text-sm font-medium transition-colors",
            activeTab === "conversations"
              ? "text-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          {t("tabConversations")}
          {activeTab === "conversations" && (
            <span className="absolute bottom-0 left-3 right-3 h-0.5 bg-foreground rounded-full" />
          )}
        </button>
        <button
          onMouseDown={(e) => e.preventDefault()}
          aria-pressed={activeTab === "messages"}
          onClick={() => switchTab("messages")}
          className={cn(
            "relative h-9 px-3 text-sm font-medium",
            activeTab !== "messages" &&
              "text-muted-foreground hover:text-foreground"
          )}
        >
          {t("tabMessages")}
          {activeTab === "messages" && (
            <span className="absolute bottom-0 left-3 right-3 h-0.5 bg-foreground rounded-full" />
          )}
        </button>
        <button
          onMouseDown={(e) => e.preventDefault()}
          aria-pressed={activeTab === "files"}
          onClick={() => switchTab("files")}
          className={cn(
            "relative h-9 px-3 text-sm font-medium transition-colors",
            activeTab === "files"
              ? "text-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          {t("tabFiles")}
          {activeTab === "files" && (
            <span className="absolute bottom-0 left-3 right-3 h-0.5 bg-foreground rounded-full" />
          )}
        </button>
      </div>

      <CommandInput
        ref={inputRef}
        placeholder={placeholder}
        value={query}
        onValueChange={setQuery}
      />

      {/* Agent filter (conversations tab only). Wraps: one chip per agent type
          present in the folder, each carrying a full name, so a workspace with
          a dozen enabled agents runs past the dialog — which is
          `overflow-hidden`, so the tail chips were clipped away and simply
          could not be clicked. Wrapping keeps every filter reachable and lets
          the block grow by a row instead of hiding options. */}
      {activeTab !== "files" && availableAgents.length > 1 && (
        <div className="flex flex-wrap items-center gap-1 px-3 py-2 border-b">
          <button
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAgentFilter(null)}
            className={cn(
              "h-6 shrink-0 text-xs px-2 rounded-md transition-colors",
              agentFilter === null
                ? "bg-secondary text-secondary-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {t("allAgents")}
          </button>
          {availableAgents.map((at) => (
            <button
              key={at}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setAgentFilter(at)}
              className={cn(
                "flex shrink-0 items-center gap-1.5 h-6 text-xs px-2 rounded-md transition-colors",
                agentFilter === at
                  ? "bg-secondary text-secondary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <AgentIcon agentType={at} className="w-3.5 h-3.5" />
              {getAgentLabel(at)}
            </button>
          ))}
        </div>
      )}

      <CommandList className="min-h-96">
        {/* Conversations tab */}
        {activeTab === "conversations" && (
          <>
            <CommandEmpty>
              {searching
                ? t("searching")
                : !query.trim() && !agentFilter
                  ? t("typeToSearch")
                  : t("noResults")}
            </CommandEmpty>
            {results.length > 0 && (
              <CommandGroup>
                {results.map((conv) => (
                  <CommandItem
                    key={conv.id}
                    value={`${conv.id}-${formatConversationTitle(conv.title)}`}
                    onSelect={() => handleSelectConversation(conv)}
                  >
                    {showStatus ? (
                      <ConversationStatusDot
                        status={
                          conversationDisplayStatus(conv) as ConversationStatus
                        }
                      />
                    ) : null}
                    <span className="flex-1 truncate">
                      {formatConversationTitle(conv.title) ||
                        t("untitledConversation")}
                    </span>
                    <span className="text-xs text-muted-foreground shrink-0">
                      {getAgentLabel(conv.agent_type)}
                    </span>
                    <span className="text-xs text-muted-foreground shrink-0">
                      {formatDistanceToNow(new Date(conv.updated_at), {
                        addSuffix: true,
                        locale: dateFnsLocale,
                      })}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </>
        )}

        {activeTab === "messages" && (
          <>
            <CommandGroup>
              {hits.map((hit) => {
                const conv = summaries.get(hit.conversationId)
                if (!conv) return null
                const key = `${hit.conversationId}:${hit.turnIndex}:${hit.blockIndex}`
                return (
                  <CommandItem
                    key={key}
                    value={key}
                    onSelect={() => handleSelectConversation(conv, hit)}
                    className="flex-col items-start gap-1"
                  >
                    <span className="w-full truncate text-xs text-muted-foreground">
                      {formatConversationTitle(conv.title) ||
                        t("untitledConversation")}{" "}
                      · {getAgentLabel(conv.agent_type)}
                    </span>
                    <span className="line-clamp-2 w-full break-words">
                      {hit.snippet}
                    </span>
                  </CommandItem>
                )
              })}
              {more && (
                <CommandItem value="search-more" onSelect={more}>
                  {t("searchOlder")}
                </CommandItem>
              )}
            </CommandGroup>
            <div
              role="status"
              className="px-3 py-2 text-center text-sm text-muted-foreground"
            >
              {failed
                ? t("messageError")
                : searching
                  ? t("searching")
                  : !query.trim()
                    ? t("typeToSearch")
                    : !hits.length && !more
                      ? t("noResults")
                      : null}
            </div>
          </>
        )}

        {/* Files tab */}
        {activeTab === "files" && (
          <>
            <CommandEmpty>
              {filesLoading
                ? t("searching")
                : !query.trim()
                  ? t("typeToSearchFiles")
                  : t("noResults")}
            </CommandEmpty>
            {filteredFiles.length > 0 && (
              <CommandGroup>
                {filteredFiles.map((entry) => (
                  <CommandItem
                    key={entry.relativePath}
                    value={entry.relativePath}
                    onSelect={() => handleSelectFile(entry)}
                  >
                    {entry.kind === "dir" ? (
                      <Folder className="w-4 h-4 shrink-0 text-blue-500" />
                    ) : (
                      <File className="w-4 h-4 shrink-0 text-muted-foreground" />
                    )}
                    <span className="flex-1 truncate">{entry.name}</span>
                    <span className="text-xs text-muted-foreground shrink-0 truncate max-w-48">
                      {entry.relativePath}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </>
        )}
      </CommandList>
    </CommandDialog>
  )
}
