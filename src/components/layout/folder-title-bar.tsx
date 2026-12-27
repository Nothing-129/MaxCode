"use client"

import { useCallback } from "react"
import {
  Ellipsis,
  PanelRight,
  Search,
  Settings,
  Share2,
  SquarePen,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useActiveFolder } from "@/contexts/active-folder-context"
import { useCollapseSidebarOnNavigate } from "@/hooks/use-collapse-sidebar-on-navigate"
import { useIsActiveChatMode } from "@/hooks/use-is-active-chat-mode"
import { Button } from "@/components/ui/button"
import { DrawerTrigger } from "@/components/ui/drawer"
import { DesktopChromeIcon } from "./desktop-chrome-icon"
import { useSearchDialog } from "@/contexts/search-dialog-context"
import { useAuxPanelContext } from "@/contexts/aux-panel-context"
import { useTabActions, useTabStore } from "@/contexts/tab-context"
import { openSettingsWindow } from "@/lib/api"
import { openConversationShare } from "@/lib/conversation-share-events"
import { useWorkbenchRoute } from "@/contexts/workbench-route-context"
import { WorkbenchRouteChromeActions } from "@/components/workbench/workbench-content"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  MobileHeaderTarget,
  useMobileHeaderActions,
} from "./mobile-header-slot"
import {
  MobileFrontendRefresh,
  MobileFrontendRefreshItem,
} from "./mobile-frontend-refresh"

/** Mobile navigation shares one canvas-colored row with the active title. */
export function FolderTitleBar() {
  const conversationActions = useMobileHeaderActions()
  const tTitleBar = useTranslations("Folder.folderTitleBar")
  const tCard = useTranslations("Folder.conversationCard")
  const { toggle: toggleAuxPanel } = useAuxPanelContext()
  const { setOpen: setSearchOpen } = useSearchDialog()
  const { activeFolder } = useActiveFolder()
  const isChatMode = useIsActiveChatMode()
  const { openNewConversationTab, openChatModeTab } = useTabActions()
  const collapseSidebarOnNavigate = useCollapseSidebarOnNavigate()
  const { isConversations, openConversations } = useWorkbenchRoute()
  const shareTabId = useTabStore((s) => {
    const tab = s.tabs.find((tab) => tab.id === s.activeTabId)
    return tab?.conversationId != null ? tab.id : null
  })

  // Mirror the sidebar's "New chat": return to the conversation workspace, then
  // start a new conversation in the active folder — or folderless chat mode when
  // there's none, so this entry point is never a dead end. On touch the sidebar
  // collapses first so the fresh conversation is visible (the sidebar's own
  // "new chat" rows do the same).
  const handleNewConversation = useCallback(() => {
    collapseSidebarOnNavigate()
    openConversations()
    if (!activeFolder) {
      openChatModeTab()
      return
    }
    openNewConversationTab(activeFolder.id, activeFolder.path)
  }, [
    activeFolder,
    collapseSidebarOnNavigate,
    openChatModeTab,
    openNewConversationTab,
    openConversations,
  ])

  return (
    <header
      data-mobile-workspace-header=""
      className="flex h-14 shrink-0 items-center gap-0.5 bg-background text-foreground select-none"
    >
      {/* A square target keeps touch adjustment from redirecting bottom-corner
          taps to the transcript. Clip it to the existing column so the title
          keeps its full hit area. Only the press feedback is circular. */}
      <div className="flex h-full w-12 shrink-0 overflow-clip">
        <DrawerTrigger
          render={(props, { open }) => (
            <Button
              {...props}
              variant="ghost"
              size="icon"
              className="size-14 shrink-0 touch-manipulation justify-start rounded-none border-0 hover:bg-transparent focus-visible:ring-0 aria-expanded:bg-transparent dark:hover:bg-transparent"
              aria-label={tTitleBar(open ? "hideSidebar" : "showSidebar")}
            />
          )}
        >
          <span className="pointer-events-none flex size-12 items-center justify-center rounded-full transition-colors group-hover/button:bg-interaction-hover group-active/button:bg-foreground/5 group-focus-visible/button:ring-1 group-focus-visible/button:ring-ring group-focus-visible/button:ring-inset">
            <DesktopChromeIcon name="sidebar" className="size-5.5" />
          </span>
        </DrawerTrigger>
      </div>
      <MobileHeaderTarget hidden={!isConversations} />
      {!isConversations && <div className="min-w-0 flex-1" />}
      <WorkbenchRouteChromeActions
        buttonClassName="size-11 shrink-0 rounded-xl"
        iconClassName="size-5"
      />
      <MobileFrontendRefresh />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-12 shrink-0 rounded-full active:bg-foreground/5"
            aria-label={tTitleBar("workspaceTools")}
          >
            <Ellipsis className="size-5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="min-w-52 [&_[role=menuitem]]:min-h-11"
        >
          {isConversations && conversationActions}
          {!(isConversations && conversationActions) && (
            <DropdownMenuItem
              className="min-h-11"
              onSelect={handleNewConversation}
            >
              <SquarePen />
              {tCard("newConversation")}
            </DropdownMenuItem>
          )}
          {isConversations && !conversationActions && (
            <DropdownMenuItem
              className="min-h-11"
              disabled={shareTabId == null}
              onSelect={() => {
                if (shareTabId != null) openConversationShare(shareTabId)
              }}
            >
              <Share2 />
              {tCard("shareConversation")}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="min-h-11"
            onSelect={() => setSearchOpen(true)}
          >
            <Search />
            {tTitleBar("search")}
          </DropdownMenuItem>
          {isConversations && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="min-h-11"
                onSelect={toggleAuxPanel}
                disabled={!activeFolder && !isChatMode}
              >
                <PanelRight />
                {tTitleBar("toggleAuxPanel")}
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="min-h-11"
            onSelect={() => void openSettingsWindow().catch(console.error)}
          >
            <Settings />
            {tTitleBar("openSettings")}
          </DropdownMenuItem>
          <MobileFrontendRefreshItem />
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  )
}
