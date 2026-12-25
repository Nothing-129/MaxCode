"use client"

import { useShallow } from "zustand/react/shallow"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { loadLastNewConversationContext } from "@/lib/last-new-conversation-context-storage"
import type { FolderDetail } from "@/lib/types"

/** Read at click time: creating a draft need not change the active folder. */
export function getNewConversationFolder(): FolderDetail | undefined {
  const context = loadLastNewConversationContext()
  if (context?.kind === "chat") return undefined
  const { allFolders, activeFolderId } = useAppWorkspaceStore.getState()
  const remembered =
    context && allFolders.find((f) => f.id === context.folderId)
  const folder = remembered ?? allFolders.find((f) => f.id === activeFolderId)
  return folder?.kind === "chat" ? undefined : folder
}

interface ActiveFolderValue {
  activeFolderId: number | null
  activeFolder: FolderDetail | null
}

/**
 * Derived view over the app-workspace store: the active folder id (driven by
 * the active tab) plus its resolved `FolderDetail`. `useShallow` keeps the
 * returned pair stable, so consumers only re-render when the id or the folder
 * object itself changes — not on unrelated folder-list churn.
 */
export function useActiveFolder(): ActiveFolderValue {
  return useAppWorkspaceStore(
    useShallow((s) => ({
      activeFolderId: s.activeFolderId,
      activeFolder:
        s.activeFolderId != null
          ? (s.allFolders.find((f) => f.id === s.activeFolderId) ?? null)
          : null,
    }))
  )
}
