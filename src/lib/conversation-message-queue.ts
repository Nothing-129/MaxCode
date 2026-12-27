import { z } from "zod"
import type { PromptDraft } from "@/lib/types"
import { randomUUID } from "@/lib/utils"
import { getTransport } from "@/lib/transport"
import {
  buildConversationDraftStorageKey,
  buildNewConversationDraftStorageKey,
} from "@/lib/message-input-draft"

export type QueueSaveStatus = "saving" | "localOnly" | null

export interface QueuedMessage {
  id: string
  draft: PromptDraft
  modeId: string | null
  /** Time the user submitted this message to the transcript while connecting. */
  submittedAt?: string
  /** Drafts staged before modes were known adopt the mode at dispatch. */
  adoptSendTimeMode?: boolean
  /** Keep a failed prompt available for an explicit retry. */
  flushBlocked?: boolean
  /** Delivery started, but we have not received a definitive outcome. */
  attempt?: string
}

type Change =
  | { type: "add"; item: QueuedMessage; front: boolean; attempt?: string }
  | { type: "remove"; id: string; attempt?: string }
  | { type: "edit"; id: string; draft: PromptDraft; attempt?: string }
  | { type: "reorder"; ids: string[] }
  | {
      type: "settle"
      id: string
      attempt: string
      outcome: "delivered" | "retry" | "blocked"
    }
type Claim = {
  type: "claim" | "reserveEdit"
  id: string
  attempt: string
  previous?: string
  manual: boolean
}
type Operation = Change | Claim | { type: "read" }
interface Reply {
  applied: boolean
  items: QueuedMessage[]
}

const empty: QueuedMessage[] = []
const prefix = "maxcode:message-queue:v1:"
const stores = new Map<string, ConversationMessageQueue>()
const isReservation = (op: Change | Claim): op is Claim =>
  op.type === "claim" || op.type === "reserveEdit"
const hasAttempt = (item: QueuedMessage) => Boolean(item.attempt)

// Replay only outstanding local changes over the server's last confirmed list.
// The same item ids survive an offline enqueue, reload and duplicate HTTP retry.
function apply(items: QueuedMessage[], op: Change): QueuedMessage[] {
  if (op.type === "add") {
    if (items.some((item) => item.id === op.item.id)) return items
    const entry = { ...op.item, attempt: op.attempt }
    return op.front ? [entry, ...items] : [...items, entry]
  }
  if (op.type === "reorder") {
    const byId = new Map(items.map((item) => [item.id, item]))
    if (
      op.ids.length !== items.length ||
      new Set(op.ids).size !== items.length ||
      items.some(hasAttempt) ||
      !op.ids.every((id) => byId.has(id))
    )
      return items
    return op.ids.map((id) => byId.get(id)!)
  }
  const entry = items.find((item) => item.id === op.id)
  if (!entry || entry.attempt !== op.attempt) return items
  if (
    op.type === "remove" ||
    (op.type === "settle" && op.outcome === "delivered")
  ) {
    return items.filter((item) => item !== entry)
  }
  const replacement =
    op.type === "edit"
      ? { ...entry, draft: op.draft, flushBlocked: false, attempt: undefined }
      : { ...entry, flushBlocked: op.outcome === "blocked", attempt: undefined }
  return items.map((item) => (item === entry ? replacement : item))
}

// Session storage is a best-effort journal. Discard malformed entries
// independently so a bad record cannot prevent opening the conversation.
const optionalString = z.string().nullish()
const draftSchema = z.object({
  displayText: z.string(),
  blocks: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string() }),
      z.object({
        type: z.literal("image"),
        data: z.string(),
        mime_type: z.string(),
        uri: optionalString,
      }),
      z.object({
        type: z.literal("resource"),
        uri: z.string(),
        mime_type: optionalString,
        text: optionalString,
        blob: optionalString,
      }),
      z.object({
        type: z.literal("resource_link"),
        uri: z.string(),
        name: z.string(),
        mime_type: optionalString,
        description: optionalString,
      }),
    ])
  ),
})
const optionalAttempt = z.string().optional()
const itemSchema = z.object({
  id: z.string(),
  draft: draftSchema,
  modeId: z.string().nullable(),
  submittedAt: z.string().optional(),
  adoptSendTimeMode: z.boolean().optional(),
  flushBlocked: z.boolean().optional(),
  attempt: optionalAttempt,
})
const changeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("add"),
    item: itemSchema,
    front: z.boolean(),
    attempt: optionalAttempt,
  }),
  z.object({
    type: z.literal("remove"),
    id: z.string(),
    attempt: optionalAttempt,
  }),
  z.object({
    type: z.literal("edit"),
    id: z.string(),
    draft: draftSchema,
    attempt: optionalAttempt,
  }),
  z.object({ type: z.literal("reorder"), ids: z.array(z.string()) }),
  z.object({
    type: z.literal("settle"),
    id: z.string(),
    attempt: z.string(),
    outcome: z.enum(["delivered", "retry", "blocked"]),
  }),
])

function validEntries<T>(values: unknown[], schema: z.ZodType<T>): T[] {
  return values.flatMap((value) => {
    const result = schema.safeParse(value)
    return result.success ? [result.data] : []
  })
}

interface Pending {
  op: Change | Claim
  result?: (reply?: Reply) => void
}

export class ConversationMessageQueue {
  private confirmed = empty
  private pending: Pending[] = []
  private listeners = new Set<() => void>()
  private reading = false
  private syncing = false
  private retry: ReturnType<typeof setTimeout> | undefined
  private retryDelay = 1000
  private reservation: {
    id: string
    attempt: string
    previous?: string
    localEdit: boolean
  } | null = null
  private scope: string | null
  private conversationId: number | null
  private needsSave = false
  private loaded: boolean
  private snapshot = {
    queue: empty,
    steeringItemId: null as string | null,
    ready: false,
    saveStatus: null as QueueSaveStatus,
  }

  constructor(scope: string | null, conversationId: number | null) {
    this.scope = scope
    this.conversationId = conversationId
    this.loaded = conversationId === null
    if (scope && typeof window !== "undefined") {
      try {
        const raw = sessionStorage.getItem(prefix + scope)
        if (raw) {
          const cached = JSON.parse(raw)
          if (Array.isArray(cached.items) && Array.isArray(cached.changes)) {
            this.confirmed = validEntries(cached.items, itemSchema)
            this.pending = validEntries(cached.changes, changeSchema).map(
              (op) => ({ op })
            )
          }
        }
      } catch {
        // The workspace copy is authoritative for a bound conversation.
      }
    }
    this.publish(false)
  }

  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => {
    if (this.scope) stores.set(this.scope, this)
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      this.releaseIfIdle()
    }
  }

  private releaseIfIdle() {
    if (
      this.listeners.size ||
      this.syncing ||
      this.pending.length ||
      this.reservation
    )
      return
    clearTimeout(this.retry)
    this.retry = undefined
    if (this.scope && stores.get(this.scope) === this && !this.needsSave)
      stores.delete(this.scope)
  }

  private publish(save = true) {
    const queue = this.pending.reduce(
      (rows, { op }) => (isReservation(op) ? rows : apply(rows, op)),
      this.confirmed
    )
    if (save && this.scope) {
      // Each window owns its unacknowledged changes. Confirmed items can be
      // read back from SQLite if large attachments exhaust the browser quota.
      const key = prefix + this.scope
      const changes = this.pending
        .map(({ op }) => op)
        .filter((op) => !isReservation(op))
      try {
        if (this.confirmed.length || changes.length) {
          sessionStorage.setItem(
            key,
            JSON.stringify({ items: this.confirmed, changes })
          )
        } else sessionStorage.removeItem(key)
        this.needsSave = false
      } catch {
        this.needsSave = true
        if (this.conversationId) {
          try {
            if (changes.length)
              sessionStorage.setItem(
                key,
                JSON.stringify({ items: [], changes })
              )
            else sessionStorage.removeItem(key)
            this.needsSave = false
          } catch {
            /* Keep the live copy until the server acknowledges it. */
          }
        }
      }
    }
    this.snapshot = {
      queue,
      steeringItemId: this.reservation?.id ?? null,
      ready: this.loaded,
      saveStatus:
        this.needsSave && (!this.conversationId || this.pending.length > 0)
          ? "localOnly"
          : this.pending.some(({ op }) => op.type === "add")
            ? "saving"
            : null,
    }
    for (const listener of this.listeners) listener()
  }

  /** Promote an unbound tab, including a first prompt already claimed locally. */
  bind = (id: number): Promise<boolean> => {
    if (this.conversationId === id) return Promise.resolve(true)
    const oldScope = this.scope
    this.conversationId = id
    this.scope = buildConversationDraftStorageKey(id)
    this.loaded = false
    let bound = Promise.resolve(true)
    this.pending = this.snapshot.queue.map((item) => {
      const entry: Pending = {
        op: { type: "add", item, attempt: item.attempt, front: false },
      }
      if (item.attempt && item.attempt === this.reservation?.attempt) {
        bound = new Promise<boolean>((resolve) => {
          entry.result = (reply) =>
            resolve(
              Boolean(
                reply?.items.some(
                  (row) => row.id === item.id && row.attempt === item.attempt
                )
              )
            )
        })
      }
      return entry
    })
    this.confirmed = empty
    stores.set(this.scope, this)
    this.publish()
    if (oldScope) {
      if (stores.get(oldScope) === this) stores.delete(oldScope)
      try {
        if (!this.needsSave) sessionStorage.removeItem(prefix + oldScope)
      } catch {
        /* Keep the old journal. */
      }
    }
    // The bound tab subscribes and reads its queue on mount. Only drafts
    // already waiting for this ID need an immediate write before dispatch.
    if (this.pending.length) this.refresh()
    return bound
  }

  private change(op: Change) {
    if (this.conversationId !== null) this.pending.push({ op })
    else this.confirmed = apply(this.confirmed, op)
    this.publish()
    void this.sync()
  }

  refresh = () => {
    this.reading = true
    clearTimeout(this.retry)
    this.retry = undefined
    void this.sync()
  }

  private async sync() {
    if (this.syncing || !this.conversationId || this.retry) return
    this.syncing = true
    try {
      while (this.pending.length || this.reading) {
        const next = this.pending[0]
        const operation: Operation = next?.op ?? { type: "read" }
        this.reading = false
        const reply = await getTransport().call<Reply>(
          "conversation_message_queue",
          {
            conversationId: this.conversationId,
            operation,
          }
        )
        const items = reply.items.map((item) => ({
          ...item,
          attempt: item.attempt ?? undefined,
        }))
        // A malformed response must back off like a failed request. Reset
        // only after decoding, then skip unchanged, already-saved empty reads.
        this.retryDelay = 1000
        if (
          !next &&
          !this.pending.length &&
          this.loaded &&
          !this.needsSave &&
          !this.confirmed.length &&
          !items.length
        )
          continue
        this.loaded = true
        this.confirmed = items
        if (next) this.pending.shift()
        this.publish()
        next?.result?.(reply)
      }
    } catch {
      this.reading = true
      this.loaded = false
      // A claim whose response was lost never reached the prompt dispatcher.
      // Undo only our own token. Never replay the claim itself on recovery.
      this.pending = this.pending.flatMap((entry): Pending[] => {
        entry.result?.()
        entry.result = undefined
        if (!isReservation(entry.op)) return [entry]
        const { id, attempt } = entry.op
        return [
          {
            op: {
              type: "settle",
              id,
              attempt,
              outcome: entry.op.type === "reserveEdit" ? "blocked" : "retry",
            },
          },
        ]
      })
      this.publish()
      const delay = this.retryDelay
      this.retryDelay = Math.min(delay * 2, 30000)
      this.retry = setTimeout(this.refresh, delay)
    } finally {
      this.syncing = false
      this.releaseIfIdle()
    }
  }

  enqueue = (
    draft: PromptDraft,
    modeId: string | null,
    opts?: Pick<
      QueuedMessage,
      "adoptSendTimeMode" | "submittedAt" | "flushBlocked"
    > & { id?: string }
  ) => {
    this.change({
      type: "add",
      item: { draft, modeId, ...opts, id: opts?.id ?? randomUUID() },
      front: false,
    })
  }
  requeueFront = (
    draft: PromptDraft,
    modeId: string | null,
    opts?: Pick<
      QueuedMessage,
      "flushBlocked" | "adoptSendTimeMode" | "submittedAt"
    >
  ) => {
    this.change({
      type: "add",
      item: { id: randomUUID(), draft, modeId, ...opts },
      front: true,
    })
  }
  hasLocalWork = () => this.pending.length > 0 || this.snapshot.queue.length > 0
  getQueueLength = () => this.snapshot.queue.length
  peekSendable = () => {
    if (
      !this.loaded ||
      this.reservation ||
      this.snapshot.queue.some(hasAttempt)
    )
      return undefined
    return this.snapshot.queue.find((item) => !item.flushBlocked)
  }
  remove = (id: string) => {
    if (this.reservation?.id === id) return
    const item = this.snapshot.queue.find((row) => row.id === id)
    if (item) this.change({ type: "remove", id, attempt: item.attempt })
    return item
  }
  dequeue = () => {
    if (this.reservation) return
    const item = this.snapshot.queue[0]
    if (item) return this.remove(item.id)
  }
  reorder = (items: QueuedMessage[]) => {
    const op: Change = { type: "reorder", ids: items.map((item) => item.id) }
    if (apply(this.snapshot.queue, op) !== this.snapshot.queue) this.change(op)
  }
  updateItem = (id: string, draft: PromptDraft) => {
    if (this.reservation?.id === id) return
    const item = this.snapshot.queue.find((entry) => entry.id === id)
    if (item) this.change({ type: "edit", id, draft, attempt: item.attempt })
  }

  beginDelivery = (id: string, edit = false) => {
    if (this.reservation || (!edit && this.snapshot.queue.some(hasAttempt)))
      return
    const item = this.snapshot.queue.find((entry) => entry.id === id)
    if (!item) return
    const localEdit =
      edit &&
      this.conversationId !== null &&
      !this.loaded &&
      this.pending.some(({ op }) => op.type === "add" && op.item.id === id)
    this.reservation = {
      id,
      attempt: randomUUID(),
      previous: item.attempt,
      localEdit,
    }
    if (!this.conversationId) {
      const { attempt } = this.reservation
      this.confirmed = this.confirmed.map((entry) =>
        entry.id === id ? { ...entry, attempt } : entry
      )
    }
    this.publish()
    return item
  }

  confirmDelivery = async (id: string, manual: boolean, edit = false) => {
    const reservation = this.reservation
    if (reservation?.id !== id) return
    if (!this.conversationId || reservation.localEdit)
      return this.snapshot.queue.find((item) => item.id === id)
    const reply = await new Promise<Reply | undefined>((result) => {
      this.pending.push({
        op: {
          type: edit ? "reserveEdit" : "claim",
          id,
          attempt: reservation.attempt,
          previous: reservation.previous,
          manual,
        },
        result,
      })
      void this.sync()
    })
    if (reply?.applied) return reply.items.find((item) => item.id === id)
    if (this.reservation === reservation) {
      this.reservation = null
      this.publish()
    }
  }

  finishDelivery = (
    id: string,
    delivered: boolean,
    opts?: { flushBlocked?: boolean }
  ) => {
    if (this.reservation?.id !== id) return
    const { attempt, previous, localEdit } = this.reservation
    this.reservation = null
    if (localEdit) {
      if (delivered) this.change({ type: "remove", id, attempt: previous })
      else this.publish()
      return
    }
    this.change({
      type: "settle",
      id,
      attempt,
      outcome: delivered
        ? "delivered"
        : opts?.flushBlocked
          ? "blocked"
          : "retry",
    })
  }
}

export function conversationMessageQueue(
  tabId: string,
  conversationId: number | null
) {
  const key =
    conversationId === null
      ? buildNewConversationDraftStorageKey(tabId)
      : buildConversationDraftStorageKey(conversationId)
  const cached = stores.get(key)
  if (cached) return cached
  const store = new ConversationMessageQueue(key, conversationId)
  stores.set(key, store)
  return store
}
