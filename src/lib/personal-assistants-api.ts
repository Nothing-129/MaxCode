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
