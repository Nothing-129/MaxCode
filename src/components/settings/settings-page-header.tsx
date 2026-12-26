import type { ReactNode } from "react"
import { SettingsHelp } from "@/components/shared/settings-help"

export function SettingsPageHeader({
  title,
  help,
  children,
}: {
  title: string
  help?: string
  children?: ReactNode
}) {
  return (
    <header
      data-settings-header=""
      className="flex shrink-0 flex-wrap items-center justify-between gap-2"
    >
      <div className="settings-help-heading flex min-w-0 items-center gap-1">
        <h1 data-settings-page-title="">{title}</h1>
        {help && <SettingsHelp label={title}>{help}</SettingsHelp>}
      </div>
      {children}
    </header>
  )
}
