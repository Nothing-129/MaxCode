"use client"

import { useEffect } from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { notifyDesktop } from "@/lib/desktop-notification"
import { ASSISTANT_NOTICE_EVENT } from "@/lib/personal-assistants-api"
import { subscribe } from "@/lib/platform"

interface AssistantNotice {
  runId: number
  title: string
  body: string
}

export function AssistantNotifications() {
  const t = useTranslations("personalAssistants")
  const redactedTitle = t("title")

  useEffect(() => {
    let active = true
    const subscription = subscribe<AssistantNotice>(
      ASSISTANT_NOTICE_EVENT,
      async ({ runId, title, body }) => {
        if (!active) return
        const delivered = await notifyDesktop("work_task", {
          title,
          body,
          redactedTitle,
          redactedBody: "",
        })
        if (active && !delivered) {
          toast.info(title, {
            id: `assistant-schedule-${runId}`,
            description: body,
            duration: Infinity,
            closeButton: true,
          })
        }
      }
    )
    void subscription.catch(() => {})
    return () => {
      active = false
      void subscription.then(
        (unsubscribe) => unsubscribe(),
        () => {}
      )
    }
  }, [redactedTitle])

  return null
}
