"use client"

import { useCallback, useRef, useState, type PointerEvent } from "react"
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
  saveStatus?: QueueSaveStatus
  queue: QueuedMessage[]
  onReorder: (items: QueuedMessage[]) => void
  onEdit: (id: string) => void
  onDelete: (id: string) => void
  onAdjustDirection?: (id: string) => void
  onSteerItem?: (id: string) => Promise<void>
  steering?: boolean
  textOnlySteering?: boolean
  editingItemId: string | null
}

interface QueueItemProps {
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
  onAdjustDirection,
  onSteerItem,
  steering = false,
  isEditing,
  onEdit,
  onDelete,
}: QueueItemProps) {
  const t = useTranslations("Folder.chat.messageQueue")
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
        "min-h-10 gap-2 border-b border-border/40 px-3 py-1.5 last:border-b-0",
        isEditing && "border-primary/50 bg-primary/5"
      )}
    >
      <button
        type="button"
        className="shrink-0 cursor-grab touch-none rounded p-1 text-muted-foreground/60 outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        aria-label={t("reorderItem")}
        onPointerDown={startDrag}
      >
        <ListPlus className="size-3.5" />
      </button>

      <div className="min-w-0 flex-1">
        <span
          className="block truncate font-medium text-foreground"
          title={item.draft.displayText}
        >
          {item.draft.displayText}
        </span>
        {needsReview && (
          <span className="block text-xs text-muted-foreground">
            {t("checkDelivery")}
          </span>
        )}
      </div>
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
      >
        <Trash2 className="size-3.5" />
      </button>
    </Reorder.Item>
  )
}

export function MessageQueueDisplay({
  queue,
  onReorder,
  onEdit,
  onDelete,
  editingItemId,
  saveStatus,
  onAdjustDirection,
  onSteerItem,
  steering = false,
  textOnlySteering,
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
    <div className="mx-3 -mb-3 max-h-40 overflow-y-auto rounded-t-2xl border border-b-0 border-border/60 bg-background/95 pb-3">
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
        {queue.map((item) => {
          // Unsupported guides stay queued; never substitute stop-and-send.
          const blocked =
            editingItemId ||
            item.attempt ||
            item.flushBlocked ||
            (onSteerItem &&
              textOnlySteering &&
              item.draft.blocks.some((b) => b.type !== "text"))
          return (
            <QueueItem
              key={item.id}
              item={item}
              isEditing={editingItemId === item.id}
              onEdit={onEdit}
              onDelete={onDelete}
              onAdjustDirection={blocked ? undefined : onAdjustDirection}
              onSteerItem={blocked || !onSteerItem ? undefined : handleSteer}
              steering={steering || pending}
            />
          )
        })}
      </Reorder.Group>
    </div>
  )
}

export type PendingSubmissionsProps = Pick<
  MessageQueueDisplayProps,
  "queue" | "saveStatus"
> & {
  waiting: boolean
  failed: boolean
  onReconnect: () => Promise<void>
}

export function PendingSubmissions({
  waiting,
  failed,
  onReconnect,
  queue,
  saveStatus,
}: PendingSubmissionsProps) {
  const sharedT = useTranslations("Folder.chat.shared")
  const t = useTranslations("Folder.chat.messageQueue")
  const pending = queue.find((item) => !item.attempt && !item.flushBlocked)
  return (
    <div data-slot="pending-submissions">
      {saveStatus && (
        <p role="status" className="px-3 pt-1.5 text-xs text-muted-foreground">
          {t(saveStatus)}
        </p>
      )}
      {queue.map((item) => {
        const messageText = getPromptDraftMessageText(
          item.draft,
          sharedT("attachedResources")
        )
        return (
          <div key={item.id} className="w-full py-2">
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
        )
      })}
      <QueueConnectionStatus
        key={pending?.id}
        submittedAt={pending?.submittedAt}
        waiting={waiting && !!pending}
        failed={failed}
        onReconnect={onReconnect}
      />
    </div>
  )
}
