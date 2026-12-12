import type { DbConversationSummary } from "@/lib/types"
import type { SidebarSectionKey } from "@/lib/sidebar-view-mode-storage"

export type SidebarView =
  | "home"
  | "conversations"
  | "projects"
  | "tasks"
  | "lab"

export const SIDEBAR_VIEW_STORAGE_KEY = "workspace:sidebar-view"

// Only the sidebar destination changed. The workbench route is still "conversations".
export function migrateSidebarView(saved: string) {
  return saved === "conversations" ? "lab" : saved
}

const VIEW_SECTIONS: Record<SidebarView, readonly SidebarSectionKey[]> = {
  home: ["pinned", "folders", "chats", "recent", "todos"],
  conversations: ["pinned", "recent"],
  projects: ["folders"],
  tasks: ["todos"],
  lab: [],
}

export function sidebarViewSections(view: SidebarView) {
  return VIEW_SECTIONS[view]
}

/** Local calendar dates, including offset changes at daylight-saving boundaries. */
export function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

export const START_OF_DAY = "00:00:00"
export const END_OF_DAY = "23:59:59"

export function minuteBoundary(value: unknown, side: "start" | "end"): string {
  if (
    typeof value !== "string" ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)
  )
    return side === "start" ? START_OF_DAY : END_OF_DAY
  return `${value.slice(0, 5)}:${side === "start" ? "00" : "59"}`
}

export function updatedWithinDateRange(
  updatedAt: string,
  date: string,
  endDate: string,
  startTime: string,
  endTime: string
) {
  const updated = new Date(updatedAt)
  if (!Number.isFinite(updated.getTime())) return false
  const day = localDateKey(updated)
  if (day < date || day > endDate) return false
  // Compare wall-clock seconds so both occurrences of a repeated DST hour match.
  const clock = updated.toTimeString().slice(0, 8)
  return (
    (day !== date || clock >= startTime) &&
    (day !== endDate || clock <= endTime)
  )
}

export function conversationsOnDate(
  conversations: readonly DbConversationSummary[],
  date: string,
  endDate: string = date,
  startTime = START_OF_DAY,
  endTime = END_OF_DAY
): DbConversationSummary[] {
  // Imported/native sessions can retain a lazy zero message_count even after
  // many turns. Recency must not depend on that counter.
  return conversations
    .filter((conversation) => {
      if (
        conversation.pinned_at != null ||
        conversation.parent_id != null ||
        (conversation.kind !== "regular" && conversation.kind !== "chat")
      )
        return false
      return updatedWithinDateRange(
        conversation.updated_at,
        date,
        endDate,
        startTime,
        endTime
      )
    })
    .sort(
      (a, b) =>
        Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.id - a.id
    )
}

export const DATE_PRESETS = [
  "today",
  "yesterday",
  "last3",
  "last7",
  "last15",
  "week",
  "month",
] as const
export type DatePreset = (typeof DATE_PRESETS)[number]
export const ROLLING_DATE_PRESET_DAYS: Partial<Record<DatePreset, number>> = {
  last3: 3,
  last7: 7,
  last15: 15,
}
export type ConversationDateFilter =
  | { preset: DatePreset | "all" }
  | {
      preset: "custom"
      start: string
      end: string
      startTime: string
      endTime: string
      range: boolean
    }
export const DATE_FILTER_STORAGE_KEY = "workspace:conversation-date-filter"
export const LAB_DATE_FILTER_STORAGE_KEY = "workspace:lab-date-filter"

export function resolveDateFilter(
  filter: ConversationDateFilter,
  today: string
) {
  // An empty range leaves the lab's list and search unbounded.
  if (filter.preset === "all") return { start: "", end: "" }
  if (filter.preset === "custom")
    return {
      start: filter.start,
      end: filter.range ? filter.end : filter.start,
    }
  const [year, month, day] = today.split("-").map(Number)
  const start = new Date(year, month - 1, day)
  let end = today
  if (filter.preset === "yesterday") {
    start.setDate(start.getDate() - 1)
    end = localDateKey(start)
  }
  const rollingDays = ROLLING_DATE_PRESET_DAYS[filter.preset]
  if (rollingDays !== undefined) {
    start.setDate(start.getDate() - (rollingDays - 1))
  }
  if (filter.preset === "week")
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
  if (filter.preset === "month") start.setDate(1)
  return { start: localDateKey(start), end }
}

export function loadDateFilter(
  key = DATE_FILTER_STORAGE_KEY
): ConversationDateFilter {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null")
    if (key === LAB_DATE_FILTER_STORAGE_KEY && value?.preset === "all")
      return { preset: "all" }
    if (value && DATE_PRESETS.includes(value.preset))
      return { preset: value.preset }
    const valid = (date: unknown): date is string =>
      typeof date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      localDateKey(new Date(`${date}T12:00:00`)) === date
    if (
      value?.preset === "custom" &&
      valid(value.start) &&
      valid(value.end) &&
      value.start <= value.end &&
      typeof value.range === "boolean"
    ) {
      const startTime = minuteBoundary(value.startTime, "start")
      const endTime = minuteBoundary(value.endTime, "end")
      return {
        preset: "custom",
        start: value.start,
        end: value.end,
        range: value.range,
        startTime,
        endTime:
          (!value.range || value.start === value.end) && endTime < startTime
            ? END_OF_DAY
            : endTime,
      }
    }
  } catch {
    /* Unavailable or invalid browser storage uses today's default. */
  }
  // Before independent filters, both views used the conversation preference.
  return key === LAB_DATE_FILTER_STORAGE_KEY
    ? loadDateFilter()
    : { preset: "today" }
}

/** Dedicated conversation browsing can use longer batches than the Home overview. */
export function sidebarPageSize(view: SidebarView): number {
  return view === "conversations" ? 50 : 10
}
