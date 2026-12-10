"use client"

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react"
import { ArrowUpRight, BriefcaseBusiness, Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { StatusChip } from "@/components/tasks/task-card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { toErrorMessage } from "@/lib/app-error"
import {
  personalAssistantDispatch,
  personalAssistantTasks,
} from "@/lib/personal-assistants-api"
import { onTransportReconnect, subscribe } from "@/lib/platform"
import type { WorkTask } from "@/lib/types"
import { randomUUID } from "@/lib/utils"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"
import { assistantSelectClassName } from "./assistant-editor"
import { AssistantTaskDetail } from "./assistant-task-detail"

interface TaskRequest {
  folderId: number
  title: string
  request: string
}

export function AssistantWork({ assistantId }: { assistantId: string }) {
  const t = useTranslations("personalAssistants")
  const id = useId()
  const folders = useAppWorkspaceStore((state) => state.folders)
  const projects = folders.filter(
    (folder) => folder.parent_id == null && folder.kind === "regular"
  )
  const [tasks, setTasks] = useState<WorkTask[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [notice, setNotice] = useState(false)
  const [folderId, setFolderId] = useState("")
  const [title, setTitle] = useState("")
  const [request, setRequest] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [viewingTaskId, setViewingTaskId] = useState<number | null>(null)
  const requestSequence = useRef({ version: 0 })
  const dispatching = useRef(false)
  const submission = useRef<(TaskRequest & { requestId: string }) | null>(null)
  const viewingTask = tasks?.find((task) => task.id === viewingTaskId) ?? null
  const project = projects.find((folder) => String(folder.id) === folderId)

  const refresh = useCallback(async () => {
    const version = ++requestSequence.current.version
    try {
      const linked = await personalAssistantTasks(assistantId)
      if (version !== requestSequence.current.version) return
      setTasks(linked)
      setLoadError(null)
    } catch (cause) {
      if (version === requestSequence.current.version)
        setLoadError(toErrorMessage(cause))
    }
  }, [assistantId])

  useEffect(() => {
    const sequence = requestSequence.current
    let disposed = false
    void refresh()
    const unsubscribe = subscribe("task://changed", () => {
      if (!disposed) void refresh()
    })
    const offReconnect = onTransportReconnect(() => void refresh())
    return () => {
      disposed = true
      ++sequence.version
      void unsubscribe.then((off) => off()).catch(() => {})
      offReconnect?.()
    }
  }, [refresh])

  async function dispatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (dispatching.current || !project || !title.trim() || !request.trim())
      return
    dispatching.current = true
    setSubmitting(true)
    setSubmitError(null)
    setNotice(false)
    const input = {
      folderId: project.id,
      title: title.trim(),
      request,
    }
    const previous = submission.current
    const same =
      previous &&
      previous.folderId === input.folderId &&
      previous.title === input.title &&
      previous.request === input.request
    const requestId = same ? previous.requestId : randomUUID()
    submission.current = { ...input, requestId }
    try {
      const task = await personalAssistantDispatch({
        id: assistantId,
        ...input,
        requestId,
      })
      submission.current = null
      setTasks((current) => [
        task,
        ...(current ?? []).filter((item) => item.id !== task.id),
      ])
      setTitle("")
      setRequest("")
      setNotice(true)
      void refresh()
    } catch (cause) {
      setSubmitError(toErrorMessage(cause))
    } finally {
      dispatching.current = false
      setSubmitting(false)
    }
  }

  return (
    <div className="h-full overflow-y-auto overscroll-contain">
      <div className="mx-auto grid max-w-3xl gap-8 px-4 py-5 sm:px-7 sm:py-7">
        <form className="grid gap-4" onSubmit={dispatch} aria-busy={submitting}>
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <BriefcaseBusiness
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
            {t("dispatch")}
          </h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor={`${id}-project`}>{t("project")}</Label>
              <select
                id={`${id}-project`}
                className={assistantSelectClassName}
                required
                value={project ? folderId : ""}
                disabled={submitting || !projects.length}
                onChange={(event) => setFolderId(event.target.value)}
              >
                <option value="">{t("selectProject")}</option>
                {projects.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.alias ?? folder.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`${id}-title`}>{t("taskTitle")}</Label>
              <Input
                id={`${id}-title`}
                required
                disabled={submitting}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
          </div>
          {projects.length === 0 && (
            <p className="text-xs text-muted-foreground">{t("noProjects")}</p>
          )}
          <div className="grid gap-2">
            <Label htmlFor={`${id}-request`}>{t("request")}</Label>
            <Textarea
              id={`${id}-request`}
              className="max-h-52 focus-visible:ring-1 focus-visible:ring-ring"
              required
              disabled={submitting}
              value={request}
              onChange={(event) => setRequest(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={
                submitting || !project || !title.trim() || !request.trim()
              }
            >
              {submitting && (
                <Loader2
                  className="size-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              )}
              {t("dispatch")}
            </Button>
            {notice && (
              <p role="status" className="text-sm text-muted-foreground">
                {t("dispatched")}
              </p>
            )}
          </div>
          {submitError && (
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              {submitError}
            </p>
          )}
        </form>
        <section
          className="grid gap-3 border-t border-border/70 pt-5"
          aria-labelledby={`${id}-tasks`}
        >
          <h3 id={`${id}-tasks`} className="text-sm font-semibold">
            {t("dispatchedTasks")}
          </h3>
          {loadError && (
            <div className="flex flex-wrap items-center gap-2">
              <p
                role="alert"
                className="text-sm text-destructive wrap-anywhere"
              >
                {loadError}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void refresh()}
              >
                {t("retry")}
              </Button>
            </div>
          )}
          {!loadError && tasks === null && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("loading")}
            </p>
          )}
          {tasks?.length === 0 && (
            <p className="text-sm text-muted-foreground">{t("noTasks")}</p>
          )}
          {tasks && tasks.length > 0 && (
            <ul className="divide-y divide-border/70">
              {tasks.map((task) => {
                const folder = folders.find(
                  (item) => item.id === task.folder_id
                )
                const note = task.last_error || task.result_summary
                return (
                  <li
                    key={task.id}
                    className="flex flex-wrap items-start justify-between gap-3 py-3"
                  >
                    <div className="min-w-0 flex-1 basis-40">
                      <p className="wrap-anywhere text-sm font-medium">
                        {task.title}
                      </p>
                      {folder && (
                        <p className="mt-1 break-all text-xs text-muted-foreground">
                          {folder.alias ?? folder.name}
                        </p>
                      )}
                      {note && (
                        <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-xs text-muted-foreground">
                          {note}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <StatusChip task={task} />
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setViewingTaskId(task.id)}
                        aria-label={`${t("taskDetails")} · ${task.title}`}
                      >
                        {t("taskDetails")}
                        <ArrowUpRight className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </div>
      {viewingTask && (
        <AssistantTaskDetail
          key={viewingTask.id}
          task={viewingTask}
          onClose={() => setViewingTaskId(null)}
          onChanged={refresh}
        />
      )}
    </div>
  )
}
