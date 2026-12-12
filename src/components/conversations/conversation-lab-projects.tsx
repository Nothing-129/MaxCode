"use client"

import { useState } from "react"
import { SquarePen } from "lucide-react"
import { useTranslations } from "next-intl"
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
  const l = useTranslations("Folder.sidebar.lab")
  const t = useTranslations("Folder.conversationContextBar")
  const [composeOpen, setComposeOpen] = useState(false)
  function compose(f?: FolderDetail) {
    setComposeOpen(false)
    start(f)
  }
  return (
    <Popover open={composeOpen} onOpenChange={setComposeOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-sm text-sidebar-foreground hover:bg-interaction-hover focus-visible:ring-2 focus-visible:ring-ring"
          title={l("compose")}
          aria-label={l("compose")}
        >
          <SquarePen aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{l("compose")}</span>
        </button>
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
