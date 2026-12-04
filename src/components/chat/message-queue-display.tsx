"use client"

import { useCallback, useId, useRef, useState, type PointerEvent } from "react"
import { Reorder, useDragControls } from "motion/react"
import { CornerDownRight, ListPlus, Pencil, Trash2, Zap } from "lucide-react"
import { useTranslations } from "next-intl"
import { cn } from "@/lib/utils"
import type { QueuedMessage, QueueSaveStatus } from "@/hooks/use-message-queue"
import { Message, MessageContent } from "@/components/ai-elements/message"
import { CollapsibleUserMessage } from "@/components/message/collapsible-user-message"
import { UserImageAttachments } from "@/components/message/user-image-attachments"
import {
  extractUserImagesFromDraft,
  getPromptDraftMessageText,
} from "@/lib/prompt-draft"
import { QueueConnectionStatus } from "./queue-connection-status"

interface MessageQueueDisplayProps {
  inTranscript?: boolean
  renderedTurnIds?: ReadonlySet<string>
  saveStatus?: QueueSaveStatus
  queue: QueuedMessage[]
  onReorder: (items: QueuedMessage[]) => void
  onEdit: (id: string) => void
  onDelete: (id: string) => void
  onAdjustDirection?: (id: string) => void
  onSteerItem?: (id: string) => Promise<void>
  steering?: boolean
  editingItemId: string | null
}

interface QueueItemProps {
  inTranscript: boolean
  alreadyRendered: boolean
  item: QueuedMessage
  onAdjustDirection?: (id: string) => void
  onSteerItem?: (id: string) => Promise<void>
  steering?: boolean
  isEditing: boolean
  onEdit: (id: string) => void
  onDelete: (id: string) => void
}

function QueueItem({
  item,
  inTranscript,
  alreadyRendered,
  onAdjustDirection,
  onSteerItem,
  steering = false,
  isEditing,
  onEdit,
  onDelete,
}: QueueItemProps) {
  const t = useTranslations("Folder.chat.messageQueue")
  const sharedT = useTranslations("Folder.chat.shared")
  const messageId = useId()
  const messageText = inTranscript
    ? getPromptDraftMessageText(item.draft, sharedT("attachedResources"))
    : item.draft.displayText
  const needsReview = !steering && Boolean(item.attempt || item.flushBlocked)
  const dragControls = useDragControls()

  const startDrag = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      event.preventDefault()
      event.stopPropagation()
      if (!steering) dragControls.start(event)
    },
    [dragControls, steering]
  )

  return (
    <Reorder.Item
      as="div"
      value={item}
      dragListener={false}
      dragControls={dragControls}
      className={cn(
        "group flex items-center text-sm",
        inTranscript
          ? "flex-wrap justify-end gap-1 py-2"
          : "min-h-10 gap-2 border-b border-border/40 px-3 py-1.5 last:border-b-0",
        isEditing && "border-primary/50 bg-primary/5"
      )}
    >
      {inTranscript && !alreadyRendered && (
        <div id={messageId} className="w-full">
          <Message from="user">
            <UserImageAttachments
              images={extractUserImagesFromDraft(item.draft)}
              className="self-end"
            />
            {messageText && (
              <MessageContent>
                <CollapsibleUserMessage
                  parts={[{ type: "text", text: messageText }]}
                />
              </MessageContent>
            )}
          </Message>
        </div>
      )}
      <button
        type="button"
        className="shrink-0 cursor-grab touch-none rounded p-1 text-muted-foreground/60 outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        aria-label={t("reorderItem")}
        onPointerDown={startDrag}
      >
        <ListPlus className="size-3.5" />
      </button>
      {(!inTranscript || needsReview) && (
        <div className="min-w-0 flex-1">
          {!inTranscript && (
            <span
              className="block truncate font-medium text-foreground"
              title={item.draft.displayText}
            >
              {item.draft.displayText}
            </span>
          )}
          {needsReview && (
            <span
              id={alreadyRendered ? messageId : undefined}
              title={alreadyRendered ? messageText : undefined}
              className="block text-xs text-muted-foreground"
            >
              {t("checkDelivery")}
            </span>
          )}
        </div>
      )}
      {onSteerItem && !isEditing ? (
        <button
          type="button"
          onClick={() => void onSteerItem(item.id)}
          disabled={steering}
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-interaction-hover hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title={t("steerItemNowHint")}
        >
          <Zap className="size-3.5" />
          {t("adjustDirection")}
        </button>
      ) : onAdjustDirection ? (
        <button
          type="button"
          onClick={() => onAdjustDirection(item.id)}
          disabled={steering}
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-interaction-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title={t("adjustDirectionHint")}
        >
          <CornerDownRight className="size-3.5" />
          {t("adjustDirection")}
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => onEdit(item.id)}
        disabled={steering}
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-interaction-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        title={t("editItem")}
        aria-label={t("editItem")}
        aria-describedby={inTranscript ? messageId : undefined}
        aria-pressed={isEditing}
      >
        <Pencil className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={() => onDelete(item.id)}
        disabled={steering}
        className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-interaction-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        title={t("deleteItem")}
        aria-label={t("deleteItem")}
        aria-describedby={inTranscript ? messageId : undefined}
      >
        <Trash2 className="size-3.5" />
      </button>
    </Reorder.Item>
  )
}

export function MessageQueueDisplay({
  queue,
  inTranscript = false,
  renderedTurnIds,
  onReorder,
  onEdit,
  onDelete,
  editingItemId,
  saveStatus,
  onAdjustDirection,
  onSteerItem,
  steering = false,
}: MessageQueueDisplayProps) {
  const t = useTranslations("Folder.chat.messageQueue")
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const handleSteer = useCallback(
    async (id: string) => {
      if (!onSteerItem || pendingRef.current || steering) return
      pendingRef.current = true
      setPending(true)
      try {
        await onSteerItem(id)
      } finally {
        pendingRef.current = false
        setPending(false)
      }
    },
    [onSteerItem, steering]
  )

  if (queue.length === 0) return null

  return (
    <div
      className={
        inTranscript
          ? undefined
          : "mx-3 -mb-3 max-h-40 overflow-y-auto rounded-t-2xl border border-b-0 border-border/60 bg-background/95 pb-3"
      }
    >
      {saveStatus && (
        <p role="status" className="px-3 pt-1.5 text-xs text-muted-foreground">
          {t(saveStatus)}
        </p>
      )}
      <Reorder.Group
        as="div"
        axis="y"
        values={queue}
        onReorder={onReorder}
        className="flex flex-col"
      >
        {queue.map((item) => (
          <QueueItem
            key={item.id}
            item={item}
            inTranscript={inTranscript}
            alreadyRendered={renderedTurnIds?.has(item.id) ?? false}
            isEditing={editingItemId === item.id}
            onEdit={onEdit}
            onDelete={onDelete}
            onAdjustDirection={
              editingItemId || item.attempt || item.flushBlocked
                ? undefined
                : onAdjustDirection
            }
            onSteerItem={
              editingItemId || item.attempt || item.flushBlocked || !onSteerItem
                ? undefined
                : handleSteer
            }
            steering={steering || pending}
          />
        ))}
      </Reorder.Group>
    </div>
  )
}

export type PendingSubmissionsProps = Omit<
  MessageQueueDisplayProps,
  "inTranscript" | "onAdjustDirection" | "onSteerItem"
> & {
  waiting: boolean
  failed: boolean
  onReconnect: () => Promise<void>
}

export function PendingSubmissions({
  waiting,
  failed,
  onReconnect,
  ...props
}: PendingSubmissionsProps) {
  return (
    <div data-slot="pending-submissions">
      <MessageQueueDisplay {...props} inTranscript />
      <QueueConnectionStatus
        waiting={
          waiting &&
          props.queue.some((item) => !item.attempt && !item.flushBlocked)
        }
        failed={failed}
        onReconnect={onReconnect}
      />
    </div>
  )
}
