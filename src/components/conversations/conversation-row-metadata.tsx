import type { ReactNode } from "react"

export function ConversationRowMetadata({
  project,
  hasProject,
  time,
  dateTime,
  children,
}: {
  project?: string
  hasProject: boolean
  time?: string
  dateTime: string
  children?: ReactNode
}) {
  return (
    <span
      data-mobile-conversation-meta
      className="flex min-w-0 items-center gap-1.5 overflow-hidden text-xs leading-4 text-muted-foreground"
    >
      {project && (hasProject || !time) && (
        <span className="truncate" title={project}>
          {project}
        </span>
      )}
      {hasProject && time && <span aria-hidden="true">·</span>}
      {time && (
        <time dateTime={dateTime} className="shrink-0 tabular-nums">
          {time}
        </time>
      )}
      {children}
    </span>
  )
}
