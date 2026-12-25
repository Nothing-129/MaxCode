"use client"

import { useTranslations } from "next-intl"
import { SidebarNavButton } from "@/components/layout/sidebar-nav-button"
import { getNewConversationFolder } from "@/contexts/active-folder-context"
import type { FolderDetail } from "@/lib/types"

export const labTool =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-interaction-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"

export function LabComposeButton({
  start,
}: {
  start: (folder?: FolderDetail) => void
}) {
  const sidebar = useTranslations("Folder.sidebar")
  return (
    <SidebarNavButton
      icon="compose"
      variant="ghost"
      label={sidebar("newChat")}
      onClick={() => start(getNewConversationFolder())}
    />
  )
}
