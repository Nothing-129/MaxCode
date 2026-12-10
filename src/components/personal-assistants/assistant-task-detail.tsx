"use client"

import { useState } from "react"
import { TaskCancelDialog } from "@/components/tasks/task-cancel-dialog"
import { TaskCompleteDialog } from "@/components/tasks/task-complete-dialog"
import { TaskDeliverPrDialog } from "@/components/tasks/task-deliver-pr-dialog"
import { TaskDetailSheet } from "@/components/tasks/task-detail-sheet"
import { TaskEditorDialog } from "@/components/tasks/task-editor-dialog"
import { TaskMergeDialog } from "@/components/tasks/task-merge-dialog"
import { TaskScheduleDialog } from "@/components/tasks/task-schedule-dialog"
import {
  isAnotherTaskMerging,
  isMergeQueued,
} from "@/components/tasks/task-acceptance"
import { workTaskList, workTaskUpdate } from "@/lib/api"
import type { WorkTask } from "@/lib/types"
import { useAppWorkspaceStore } from "@/stores/app-workspace-store"

type TaskAction =
  | "merge"
  | "complete"
  | "deliver"
  | "cancel"
  | "edit"
  | "schedule"

export function AssistantTaskDetail({
  task,
  onClose,
  onChanged,
}: {
  task: WorkTask
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const [action, setAction] = useState<TaskAction | null>(null)
  const [anotherMerging, setAnotherMerging] = useState(false)
  const folderName = useAppWorkspaceStore((state) => {
    const folder = state.allFolders.find((item) => item.id === task.folder_id)
    return folder?.alias ?? folder?.name ?? null
  })

  function closeAction(open: boolean) {
    if (open) return
    setAction(null)
    void onChanged()
  }

  function openMerge() {
    setAction("merge")
    setAnotherMerging(false)
    void workTaskList(task.folder_id).then(
      (tasks) => setAnotherMerging(isAnotherTaskMerging(tasks, task)),
      // The backend decides whether to queue on submit even if this read failed.
      () => {}
    )
  }

  return (
    <>
      <TaskDetailSheet
        open
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
        task={task}
        folderName={folderName}
        onMerge={openMerge}
        onComplete={() => setAction("complete")}
        onDeliverPr={() => setAction("deliver")}
        onCancel={() => setAction("cancel")}
        onEdit={() => setAction("edit")}
        onSchedule={() => setAction("schedule")}
      />
      {action === "merge" && (
        <TaskMergeDialog
          open
          task={task}
          onOpenChange={closeAction}
          anotherMerging={anotherMerging}
          alreadyQueued={isMergeQueued(task)}
        />
      )}
      {action === "complete" && (
        <TaskCompleteDialog open task={task} onOpenChange={closeAction} />
      )}
      {action === "deliver" && (
        <TaskDeliverPrDialog open task={task} onOpenChange={closeAction} />
      )}
      {action === "cancel" && (
        <TaskCancelDialog open task={task} onOpenChange={closeAction} />
      )}
      {action === "schedule" && (
        <TaskScheduleDialog open task={task} onOpenChange={closeAction} />
      )}
      {action === "edit" && (
        <TaskEditorDialog
          open
          task={task}
          defaultFolderId={task.folder_id}
          onOpenChange={closeAction}
          onSubmit={async (draft) => {
            await workTaskUpdate(task.id, draft)
            closeAction(false)
          }}
        />
      )}
    </>
  )
}
