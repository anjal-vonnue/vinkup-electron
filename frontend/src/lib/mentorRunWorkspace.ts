import type { AdminTaskCode, TaskFile, TaskResponse } from '@itp/types';
import { initWorkspace } from '../pages/TaskPage/state/initWorkspace';
import type { WorkspaceState } from '../types/workspaceTypes';

/**
 * Desktop workspaces are keyed by a task id that must match `[A-Za-z0-9_-]{1,64}`.
 * A mentor run gets its own key, so it opens its own folder and its own databases
 * (`vinkup_mentor_*`) and never touches the trainee's workspace.
 */
export function mentorRunWorkspaceId(taskId: string): string {
  const id = `mentor-${taskId}`;
  return id.length <= 64 ? id : id.slice(0, 64);
}

/**
 * PostgreSQL course tasks are the one runtime the desktop cannot infer for a mentor
 * workspace, because the course name in `vinkup_mentor_<course>` no longer matches
 * `postgresql`. Prisma tasks are still detected from `prisma/schema.prisma`.
 */
export function mentorRunNeedsPostgres(taskId: string): boolean {
  return taskId.startsWith('postgresql-day-');
}

/**
 * The submission as the runtimes expect it. Only the fields the run pane needs are
 * filled in; the review metadata stays on the admin panel itself.
 */
export function mentorRunTask(
  code: AdminTaskCode,
  workspaceId: string,
  dayId: string | null
): TaskResponse {
  return {
    id: workspaceId,
    title: code.title,
    instructionsMarkdown: code.instructionsMarkdown,
    isStretchGoal: false,
    sequenceOrder: code.sequenceOrder,
    estimatedMinutes: null,
    status: code.status,
    reviewStatus: code.reviewStatus,
    submissionCount: code.submissionCount,
    timeSpentSeconds: code.timeSpentSeconds,
    day: { id: dayId ?? 'review', dayNumber: 0, courseTitle: '' },
    runtime: code.runtime,
    runCommand: code.runCommand,
    setupSql: code.setupSql,
    requiresPostgres: mentorRunNeedsPostgres(code.taskId),
  };
}

/**
 * Opens every submitted file as a tab: the run pane has no Files sidebar to open one
 * later, so the mentor must be able to reach any file (SQL in particular) directly.
 */
export function mentorRunWorkspaceState(files: TaskFile[]): WorkspaceState {
  const state = initWorkspace({ files, updatedAt: null });
  const paths = files.map((file) => file.path).sort();

  return {
    ...state,
    openPaths: paths,
    activePath: state.activePath ?? paths[0] ?? null,
    visiblePanes: { sidebar: false, code: true, result: true },
  };
}
