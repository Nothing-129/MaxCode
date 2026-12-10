"use client"

import { useId, useRef, useState, type FormEvent } from "react"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useAcpAgents } from "@/hooks/use-acp-agents"
import { toErrorMessage } from "@/lib/app-error"
import { getAgentLabel } from "@/lib/custom-agents"
import {
  MAINTAINED_AGENT_TYPES,
  isMaintainedAgent,
} from "@/lib/maintained-agents"
import {
  personalAssistantCreate,
  personalAssistantUpdate,
  type PersonalAssistant,
  type PersonalAssistantDraft,
} from "@/lib/personal-assistants-api"
import type { AgentType } from "@/lib/types"

export const assistantSelectClassName =
  "h-9 w-full rounded-xl border border-input bg-input/30 px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/25 disabled:opacity-50 md:text-sm"

const assistantTextFields = ["rules", "memory", "workInstructions"] as const

export function AssistantEditor({
  assistant,
  onCancel,
  onSaved,
}: {
  assistant: PersonalAssistant | null
  onCancel: () => void
  onSaved: (assistant: PersonalAssistant) => void
}) {
  const t = useTranslations("personalAssistants")
  const id = useId()
  const { agents } = useAcpAgents()
  const offeredAgents = agents.filter(
    (agent) => agent.enabled && isMaintainedAgent(agent.agent_type)
  )
  const [draft, setDraft] = useState<PersonalAssistantDraft>(() => {
    if (assistant) {
      const { name, brain, worker, persona, rules, memory, workInstructions } =
        assistant
      return { name, brain, worker, persona, rules, memory, workInstructions }
    }
    const firstAgent =
      offeredAgents.find((agent) => agent.available && agent.installed_version)
        ?.agent_type ??
      offeredAgents.find((agent) => agent.available)?.agent_type ??
      MAINTAINED_AGENT_TYPES[0]
    return {
      name: "",
      brain: firstAgent,
      worker: firstAgent,
      persona: "",
      rules: "",
      memory: "",
      workInstructions: "",
    }
  })
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const brainLocked = assistant?.conversationId != null
  const agentChoices: readonly AgentType[] =
    offeredAgents.length > 0
      ? offeredAgents.map((agent) => agent.agent_type)
      : MAINTAINED_AGENT_TYPES

  function update<K extends keyof PersonalAssistantDraft>(
    field: K,
    value: PersonalAssistantDraft[K]
  ) {
    setDraft((previous) => ({ ...previous, [field]: value }))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = draft.name.trim()
    if (savingRef.current || !name) return
    savingRef.current = true
    setSaving(true)
    setError(null)
    try {
      const next = { ...draft, name }
      onSaved(
        assistant
          ? await personalAssistantUpdate(assistant.id, next)
          : await personalAssistantCreate(next)
      )
    } catch (cause) {
      setError(toErrorMessage(cause))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !savingRef.current) onCancel()
      }}
    >
      <DialogContent aria-describedby={undefined} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {t(assistant ? "editAssistant" : "newAssistant")}
          </DialogTitle>
        </DialogHeader>
        <form className="grid gap-4" aria-busy={saving} onSubmit={save}>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-name`}>{t("name")}</Label>
            <Input
              id={`${id}-name`}
              required
              maxLength={40}
              disabled={saving}
              value={draft.name}
              onChange={(event) => update("name", event.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-persona`}>{t("purposeLabel")}</Label>
            <Textarea
              id={`${id}-persona`}
              aria-describedby={`${id}-purpose-example`}
              className="max-h-48 focus-visible:ring-1 focus-visible:ring-ring"
              disabled={saving}
              value={draft.persona}
              onChange={(event) => update("persona", event.target.value)}
            />
            <p
              id={`${id}-purpose-example`}
              className="text-sm text-muted-foreground"
            >
              {t("purposeExample")}
            </p>
          </div>
          <details className="border-t border-border pt-1">
            <summary className="cursor-pointer rounded-md py-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-1 focus-visible:outline-ring">
              {t("advancedSettings")}
            </summary>
            <div className="grid gap-4 pt-2">
              <div className="grid gap-4 sm:grid-cols-2">
                {(["brain", "worker"] as const).map((field) => {
                  const currentChoice = draft[field]
                  const choices = agentChoices.includes(currentChoice)
                    ? agentChoices
                    : [currentChoice, ...agentChoices]
                  const locked = field === "brain" && brainLocked
                  return (
                    <div key={field} className="grid content-start gap-2">
                      <Label htmlFor={`${id}-${field}`}>{t(field)}</Label>
                      <select
                        id={`${id}-${field}`}
                        className={assistantSelectClassName}
                        value={currentChoice}
                        disabled={locked || saving}
                        aria-describedby={
                          locked ? `${id}-brain-hint` : undefined
                        }
                        onChange={(event) => update(field, event.target.value)}
                      >
                        {choices.map((choice) => (
                          <option key={choice} value={choice}>
                            {getAgentLabel(choice)}
                          </option>
                        ))}
                      </select>
                      {locked && (
                        <p
                          id={`${id}-brain-hint`}
                          className="text-xs text-muted-foreground"
                        >
                          {t("brainLocked")}
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>
              {assistantTextFields.map((field) => (
                <div className="grid gap-2" key={field}>
                  <Label htmlFor={`${id}-${field}`}>{t(field)}</Label>
                  <Textarea
                    id={`${id}-${field}`}
                    className="max-h-48 focus-visible:ring-1 focus-visible:ring-ring"
                    disabled={saving}
                    value={draft[field]}
                    onChange={(event) => update(field, event.target.value)}
                  />
                </div>
              ))}
            </div>
          </details>
          {error && (
            <p className="text-sm text-destructive wrap-anywhere" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={onCancel}
            >
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={saving || !draft.name.trim()}>
              {t(saving ? "loading" : assistant ? "save" : "create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
