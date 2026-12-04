"use client"

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react"
import {
  ConversationMessageQueue,
  conversationMessageQueue,
} from "@/lib/conversation-message-queue"
import { onTransportReconnect, subscribe } from "@/lib/platform"
import type { PromptDraft } from "@/lib/types"

export type {
  QueuedMessage,
  QueueSaveStatus,
} from "@/lib/conversation-message-queue"
export type UseMessageQueueReturn = ReturnType<typeof useMessageQueue>

const getServerSnapshot = new ConversationMessageQueue(null, null).getSnapshot

export function useMessageQueue(
  tabId?: string,
  conversationId: number | null = null,
  visible = true
) {
  const store = useMemo(
    () =>
      tabId && typeof window !== "undefined"
        ? conversationMessageQueue(tabId, conversationId)
        : new ConversationMessageQueue(null, null),
    [tabId, conversationId]
  )
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    getServerSnapshot
  )
  const [editingItemId, setEditingItemId] = useState<string | null>(null)
  useEffect(() => {
    if (!conversationId) return
    let live = true
    const refreshOpenQueue = () => {
      if (visible || store.hasLocalWork()) store.refresh()
    }
    const subscription = subscribe<number>(
      "conversation-queue://changed",
      (id) => {
        if (live && id === conversationId) store.refresh()
      }
    ).then((off) => {
      // Start the baseline read after the event listener is ready. An update
      // committed during that read will request another fresh snapshot.
      if (live) refreshOpenQueue()
      return off
    })
    const offReconnect = onTransportReconnect(refreshOpenQueue)
    return () => {
      live = false
      void subscription.then((off) => off())
      offReconnect?.()
    }
  }, [store, conversationId, visible])
  const beginSteering = useCallback(
    (id: string, edit = false) => {
      if (!editingItemId) return store.beginDelivery(id, edit)
    },
    [editingItemId, store]
  )
  const remove = useCallback(
    (id: string) => {
      const item = store.remove(id)
      if (item && id === editingItemId) setEditingItemId(null)
      return item
    },
    [editingItemId, store]
  )
  const updateItem = useCallback(
    (id: string, draft: PromptDraft) => {
      store.updateItem(id, draft)
      setEditingItemId(null)
    },
    [store]
  )
  return {
    ...state,
    editingItemId,
    startEditing: (id: string) => {
      if (id !== state.steeringItemId) setEditingItemId(id)
    },
    cancelEditing: useCallback(() => setEditingItemId(null), []),
    beginSteering,
    confirmDelivery: store.confirmDelivery,
    finishSteering: store.finishDelivery,
    bind: store.bind,
    enqueue: store.enqueue,
    requeueFront: store.requeueFront,
    getQueueLength: store.getQueueLength,
    peekSendable: store.peekSendable,
    dequeue: store.dequeue,
    remove,
    reorder: store.reorder,
    updateItem,
  }
}
