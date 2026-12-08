import type { TraineeCheckpointAttempt } from '@itp/types';
import type { ToastContextValue } from '../../components/Toast/ToastContext';
import { getWorkspaceApi } from '../../runtimes/local/localWorkspace';
import { checkpointWorkspaceId } from './practicalWorkspaceFiles';

export type CheckpointWorkspaceCleanupResult = {
  failures: Array<{ workspaceId: string; reason: unknown }>;
  retainedDatabaseIds: string[];
};

export async function cleanupCheckpointWorkspaces(
  attempt: Pick<TraineeCheckpointAttempt, 'id' | 'questions'>
): Promise<CheckpointWorkspaceCleanupResult> {
  const api = getWorkspaceApi();
  if (!api) return { failures: [], retainedDatabaseIds: [] };

  const workspaces = attempt.questions
    .filter((question) => question.type === 'PRACTICAL')
    .map((question) => ({
      id: checkpointWorkspaceId(attempt.id, question.orderIndex),
      requiresPostgresDatabase: question.runtime === 'sql',
    }));
  const results = await Promise.allSettled(
    workspaces.map((workspace) =>
      Promise.resolve().then(() =>
        api.cleanupCheckpointWorkspace(workspace.id, workspace.requiresPostgresDatabase)
      )
    )
  );

  const failures: CheckpointWorkspaceCleanupResult['failures'] = [];
  const retainedDatabaseIds: string[] = [];
  results.forEach((result, index) => {
    const workspace = workspaces[index];
    if (!workspace) return;
    if (result.status === 'rejected') {
      failures.push({ workspaceId: workspace.id, reason: result.reason as unknown });
    } else if (workspace.requiresPostgresDatabase && !result.value) {
      retainedDatabaseIds.push(workspace.id);
    }
  });

  return { failures, retainedDatabaseIds };
}

export function reportCheckpointWorkspaceCleanup(
  result: CheckpointWorkspaceCleanupResult,
  toast: ToastContextValue
): void {
  if (result.failures.length > 0) {
    console.error('[checkpoint] Failed to clean temporary workspace resources', result.failures);
    toast.show({
      message: `Could not fully remove ${result.failures.length} local checkpoint workspace${
        result.failures.length === 1 ? '' : 's'
      }.`,
      variant: 'error',
    });
  }
  if (result.retainedDatabaseIds.length > 0) {
    toast.show({
      message:
        'Local workspace files were removed, but a custom PostgreSQL database was retained because it may be shared.',
      variant: 'warning',
    });
  }
}
