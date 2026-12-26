"use client"

import { useCallback, useSyncExternalStore } from "react"
import { shallow } from "zustand/shallow"

import { acpListAgentSkills } from "@/lib/api"
import { createSkillFocusSubscription } from "@/lib/skill-focus-refresh"
import type { AgentSkillItem, AgentType } from "@/lib/types"

const EMPTY: AgentSkillItem[] = []

// Tabs in the same project share a single disk scan and focus listener.
// Keep a small set of recent projects warm without evicting live composers.
const CACHE_LIMIT = 32
const lists = new Map<string, SkillList>()

class SkillList {
  readonly listeners = new Set<() => void>()
  skills = EMPTY
  private request: ReturnType<typeof acpListAgentSkills> | null = null
  private stale = true

  constructor(
    private agentType: AgentType,
    private workspacePath: string | null
  ) {}

  // A focus refresh may supersede a scan started before settings changed.
  private refresh = async () => {
    const request = acpListAgentSkills({
      agentType: this.agentType,
      workspacePath: this.workspacePath,
    })
    this.request = request
    try {
      const result = await request
      if (this.request !== request) return
      this.stale = false
      const next = result.supported ? result.skills : EMPTY
      if (
        next.length === this.skills.length &&
        next.every((skill, i) => shallow(skill, this.skills[i]))
      )
        return
      this.skills = next
      this.listeners.forEach((notify) => notify())
    } catch (err) {
      if (this.request === request)
        console.warn("[useAgentSkills] failed:", err)
    } finally {
      if (this.request === request) this.request = null
    }
  }

  private subscribeFocus = createSkillFocusSubscription(this.refresh)

  invalidate() {
    this.stale = true
    this.request = null
  }

  subscribe(notify: () => void) {
    const unsubscribeFocus = this.subscribeFocus()
    this.listeners.add(notify)
    if (this.stale && !this.request) void this.refresh()
    return () => {
      unsubscribeFocus()
      this.listeners.delete(notify)
      if (!this.listeners.size) trimCache()
    }
  }
}

function trimCache() {
  if (lists.size <= CACHE_LIMIT) return
  for (const [key, list] of lists) {
    if (!list.listeners.size) lists.delete(key)
    if (lists.size <= CACHE_LIMIT) break
  }
}

export function useAgentSkills(
  agentType: AgentType | null,
  workspacePath?: string | null
): AgentSkillItem[] {
  const path = workspacePath ?? null
  const key = agentType ? agentType + "|" + (path ?? "") : null
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!agentType || !key) return () => {}
      const list = lists.get(key) ?? new SkillList(agentType, path)
      lists.delete(key)
      lists.set(key, list)
      const unsubscribe = list.subscribe(notify)
      trimCache()
      return unsubscribe
    },
    [agentType, key, path]
  )

  return useSyncExternalStore(
    subscribe,
    () => (key ? (lists.get(key)?.skills ?? EMPTY) : EMPTY),
    () => EMPTY
  )
}

export function invalidateAgentSkillsCache(agentType?: AgentType) {
  for (const [key, list] of lists) {
    if (agentType && !key.startsWith(agentType + "|")) continue
    if (list.listeners.size) list.invalidate()
    else lists.delete(key)
  }
}
