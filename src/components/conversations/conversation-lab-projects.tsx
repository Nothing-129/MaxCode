"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import { SidebarNavButton } from "@/components/layout/sidebar-nav-button"
import { FolderMenuContent } from "@/components/shared/folder-select"
import { Popover, PopoverTrigger } from "@/components/ui/popover"
import { isImeCompositionKey } from "@/lib/ime-composition"
import type { FolderDetail } from "@/lib/types"

export const labTool =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-interaction-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
export function LabComposeButton({
  composeProjects,
  start,
}: {
  composeProjects: FolderDetail[]
  start: (folder?: FolderDetail) => void
}) {
  const sidebar = useTranslations("Folder.sidebar")
  const t = useTranslations("Folder.conversationContextBar")
  const [composeOpen, setComposeOpen] = useState(false)
  function compose(f?: FolderDetail) {
    setComposeOpen(false)
    start(f)
  }
  return (
    <Popover open={composeOpen} onOpenChange={setComposeOpen}>
      <PopoverTrigger asChild>
        <SidebarNavButton
          icon="compose"
          variant="ghost"
          label={sidebar("newChat")}
        />
      </PopoverTrigger>
      <FolderMenuContent
        folders={composeProjects}
        value={null}
        labelSearch={t("searchFolder")}
        labelEmpty={t("noFolders")}
        onSelect={(id) => {
          const folder = composeProjects.find((project) => project.id === id)
          if (folder) compose(folder)
        }}
        actions={[
          {
            label: t("chatModeLabel"),
            description: t("chatModeDescription"),
            chat: true,
            onSelect: () => compose(),
          },
        ]}
        onKeyDownCapture={(e) => {
          if (isImeCompositionKey(e)) {
            e.stopPropagation()
            return
          }
        }}
      />
    </Popover>
  )
}
