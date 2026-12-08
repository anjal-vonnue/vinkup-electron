import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CheckpointQuestion,
  DesktopApi,
  TraineeCheckpointAttempt,
  WorkspaceApi,
} from '@itp/types';
import { cleanupCheckpointWorkspaces } from './checkpointWorkspaceCleanup';

const attemptId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

function question(type: CheckpointQuestion['type'], orderIndex: number): CheckpointQuestion {
  return {
    id: `question-${orderIndex}`,
    orderIndex,
    title: `Question ${orderIndex}`,
    promptMarkdown: '',
    type,
    marks: 1,
    options: null,
    correctOption: null,
    codeLanguage: null,
    runtime: type === 'PRACTICAL' ? 'sql' : null,
    runCommand: null,
    setupSql: null,
    starterFiles: null,
  };
}

function attemptWithQuestions(questions: CheckpointQuestion[]) {
  return { id: attemptId, questions } satisfies Pick<TraineeCheckpointAttempt, 'id' | 'questions'>;
}

afterEach(() => {
  delete (window as { desktop?: DesktopApi }).desktop;
  vi.clearAllMocks();
});

describe('cleanupCheckpointWorkspaces', () => {
  it('cleans every practical workspace and requests a database drop only for SQL runtime', async () => {
    const cleanupCheckpointWorkspace = vi.fn(() => Promise.resolve(true));
    const workspace = {
      cleanupCheckpointWorkspace,
    } as unknown as WorkspaceApi;
    window.desktop = { workspace } as unknown as DesktopApi;

    await expect(
      cleanupCheckpointWorkspaces(
        attemptWithQuestions([
          { ...question('PRACTICAL', 0), runtime: 'node' },
          question('SQL', 1),
          question('PRACTICAL', 2),
        ])
      )
    ).resolves.toEqual({ failures: [], retainedDatabaseIds: [] });

    expect(cleanupCheckpointWorkspace).toHaveBeenCalledTimes(2);
    expect(cleanupCheckpointWorkspace).toHaveBeenNthCalledWith(1, `cp-${attemptId}-q0`, false);
    expect(cleanupCheckpointWorkspace).toHaveBeenNthCalledWith(2, `cp-${attemptId}-q2`, true);
  });

  it('collects failures and reports when a custom database was intentionally retained', async () => {
    const cleanupCheckpointWorkspace = vi
      .fn()
      .mockRejectedValueOnce(new Error('Workspace removal failed'))
      .mockResolvedValueOnce(false);
    window.desktop = {
      workspace: { cleanupCheckpointWorkspace } as unknown as WorkspaceApi,
    } as unknown as DesktopApi;

    const result = await cleanupCheckpointWorkspaces(
      attemptWithQuestions([question('PRACTICAL', 0), question('PRACTICAL', 1)])
    );

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.workspaceId).toBe(`cp-${attemptId}-q0`);
    expect(result.failures[0]?.reason).toBeInstanceOf(Error);
    expect(result.retainedDatabaseIds).toEqual([`cp-${attemptId}-q1`]);
  });

  it('does nothing outside the desktop app', async () => {
    await expect(
      cleanupCheckpointWorkspaces(attemptWithQuestions([question('PRACTICAL', 0)]))
    ).resolves.toEqual({ failures: [], retainedDatabaseIds: [] });
  });
});
