import { getTransport } from "@/lib/transport"
import type { AgentType, WorkTask } from "@/lib/types"

export interface PersonalAssistantDraft {
  name: string
  brain: AgentType
  worker: AgentType
  persona: string
  rules: string
  memory: string
  workInstructions: string
}

export interface PersonalAssistant extends PersonalAssistantDraft {
  id: string
  conversationId: number | null
}

export function personalAssistantList(): Promise<PersonalAssistant[]> {
  return getTransport().call("personal_assistant_list", {})
}

export function personalAssistantCreate(
  draft: PersonalAssistantDraft
): Promise<PersonalAssistant> {
  return getTransport().call("personal_assistant_create", { draft })
}

export function personalAssistantUpdate(
  id: string,
  draft: PersonalAssistantDraft
): Promise<PersonalAssistant> {
  return getTransport().call("personal_assistant_update", { id, draft })
}

export function personalAssistantOpenChat(
  id: string
): Promise<PersonalAssistant> {
  return getTransport().call("personal_assistant_open_chat", { id })
}

export function personalAssistantTasks(id: string): Promise<WorkTask[]> {
  return getTransport().call("personal_assistant_tasks", { id })
}

export function personalAssistantDispatch(input: {
  id: string
  folderId: number
  title: string
  request: string
  requestId: string
}): Promise<WorkTask> {
  return getTransport().call("personal_assistant_dispatch", input)
}

export interface AssistantScheduleDraft {
  name: string
  prompt: string
  kind: "routine" | "reminder"
  cron: string | null
  timezone: string
  dueAt: string | null
  repeat: "daily" | "weekdays" | "weekly" | "monthly" | null
}

export interface AssistantScheduleRun {
  id: number
  scheduledAt: string
  outcome: "running" | "reported" | "quiet" | "failed" | "missed"
  completedAt: string | null
  detail: string | null
}

export interface AssistantSchedule extends AssistantScheduleDraft {
  id: number
  assistantId: string
  enabled: boolean
  nextRunAt: string | null
  queuedAt: string | null
  pausedReason: string | null
  runs: AssistantScheduleRun[]
}

export const ASSISTANT_SCHEDULE_CHANGED_EVENT =
  "app://personal-assistant-schedule-changed"
export const ASSISTANT_NOTICE_EVENT = "app://personal-assistant-notice"
export const ASSISTANT_SCHEDULE_MESSAGE_PREFIX = "assistant-schedule-"

export function personalAssistantScheduleList(
  assistantId: string
): Promise<AssistantSchedule[]> {
  return getTransport().call("personal_assistant_schedule_list", {
    assistantId,
  })
}

export function personalAssistantScheduleSave(
  assistantId: string,
  id: number | null,
  draft: AssistantScheduleDraft
): Promise<AssistantSchedule> {
  return getTransport().call("personal_assistant_schedule_save", {
    assistantId,
    id,
    draft,
  })
}

export function personalAssistantScheduleAct(
  assistantId: string,
  id: number,
  action: "runNow" | "pause" | "resume" | "delete" | "snooze"
): Promise<void> {
  return getTransport().call("personal_assistant_schedule_act", {
    assistantId,
    id,
    action,
  })
}
