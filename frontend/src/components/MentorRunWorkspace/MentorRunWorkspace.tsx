import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AdminTaskCode, TaskCodeResponse, TaskResponse } from '@itp/types';
import { Loader2, Play, X } from 'lucide-react';
import EditorPane from '../EditorPane';
import ViewToggleGroup from '../ViewToggleGroup';
import { EditorProvider } from '../../pages/TaskPage/state/EditorContext';
import {
  WorkspaceProvider,
  useWorkspaceDispatch,
  useWorkspaceState,
} from '../../pages/TaskPage/state/WorkspaceContext';
import {
  mentorRunTask,
  mentorRunWorkspaceId,
  mentorRunWorkspaceState,
} from '../../lib/mentorRunWorkspace';
import RuntimeHost from '../../runtimes/RuntimeHost';
import { getWorkspaceApi } from '../../runtimes/local/localWorkspace';
import { RunnerProvider, useRunner } from '../../runtimes/runnerContext';
import styles from './MentorRunWorkspace.module.css';

type MentorRunWorkspaceProps = {
  code: AdminTaskCode;
  traineeId: string;
  /** e.g. "postgresql-day-01"; only used for the runtime's day metadata. */
  dayId: string | null;
  onClose: () => void;
};

const RUNTIME_LABELS: Record<TaskResponse['runtime'], string> = {
  browser: 'Browser workspace',
  node: 'Node workspace',
  sql: 'SQL workspace',
};

const RUN_PANES = ['code', 'result'] as const;

/**
 * Runs a submitted snapshot with the trainee's own runtimes, in a workspace of its
 * own (`mentor-<taskId>`). Nothing here can edit or save: the editor is read-only and
 * the run pane only reads the files it was given.
 */
export default function MentorRunWorkspace({
  code,
  traineeId,
  dayId,
  onClose,
}: MentorRunWorkspaceProps) {
  const workspaceId = useMemo(() => mentorRunWorkspaceId(code.taskId), [code.taskId]);
  const task = useMemo(() => mentorRunTask(code, workspaceId, dayId), [code, workspaceId, dayId]);
  const [initialCode] = useState<TaskCodeResponse>(() => ({
    files: code.files,
    updatedAt: null,
  }));
  const [initialState] = useState(() => mentorRunWorkspaceState(code.files));

  // Unlike the trainee page, a mentor run is disposable: close it when the view goes
  // away so the folder and its processes do not outlive the review.
  useEffect(
    () => () => {
      void getWorkspaceApi()?.close(workspaceId);
    },
    [workspaceId]
  );

  return (
    <WorkspaceProvider code={initialCode} initialState={initialState}>
      <EditorProvider>
        <RunnerProvider>
          <MentorRunBody
            task={task}
            traineeId={traineeId}
            workspaceId={workspaceId}
            submissionCount={code.submissionCount}
            onClose={onClose}
          />
        </RunnerProvider>
      </EditorProvider>
    </WorkspaceProvider>
  );
}

type MentorRunBodyProps = {
  task: TaskResponse;
  traineeId: string;
  workspaceId: string;
  submissionCount: number;
  onClose: () => void;
};

function MentorRunBody({
  task,
  traineeId,
  workspaceId,
  submissionCount,
  onClose,
}: MentorRunBodyProps) {
  const state = useWorkspaceState();
  const dispatch = useWorkspaceDispatch();
  const runner = useRunner();

  const handleRun = useCallback(() => {
    if (!state.visiblePanes.result) {
      dispatch({ type: 'paneToggled', pane: 'result' });
    }
    runner.run();
  }, [dispatch, runner, state.visiblePanes.result]);

  const { code: showCode, result: showResult } = state.visiblePanes;
  const columns =
    [showCode ? 'minmax(0, 1fr)' : null, showResult ? 'minmax(0, 1fr)' : null]
      .filter(Boolean)
      .join(' ') || 'minmax(0, 1fr)';

  return (
    <div className={styles.shell}>
      <header className={styles.toolbar}>
        <div className={styles.toolbarMeta}>
          <span className={styles.runtimeBadge}>{RUNTIME_LABELS[task.runtime]}</span>
          <span className={styles.note} title="The trainee's workspace is never opened or changed">
            {submissionCount > 0
              ? `Read-only copy of submission #${submissionCount}`
              : 'Read-only copy of the saved files'}
          </span>
        </div>

        <ViewToggleGroup
          visiblePanes={state.visiblePanes}
          panes={[...RUN_PANES]}
          onToggle={(pane) => dispatch({ type: 'paneToggled', pane })}
        />

        <button
          type="button"
          className={styles.runButton}
          onClick={handleRun}
          disabled={!runner.canRun}
          title={runner.title}
        >
          {runner.isRunning ? (
            <Loader2 size={14} className={styles.spin} aria-hidden="true" />
          ) : (
            <Play size={14} aria-hidden="true" />
          )}
          {runner.label}
        </button>

        <button
          type="button"
          className={styles.close}
          onClick={onClose}
          aria-label="Close run view"
          title="Close run view"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <div
        className={styles.panes}
        style={{ gridTemplateColumns: columns }}
        data-trainee={traineeId}
      >
        <div
          className={showCode ? styles.pane : `${styles.pane} ${styles.paneHidden}`}
          data-testid="mentor-code-pane"
        >
          <EditorPane taskId={workspaceId} readOnly onSave={() => undefined} onRun={handleRun} />
        </div>

        <div
          className={showResult ? styles.pane : `${styles.pane} ${styles.paneHidden}`}
          data-testid="mentor-result-pane"
        >
          <RuntimeHost
            task={task}
            isVisible={showResult}
            sqlStorageName={task.runtime === 'sql' ? null : undefined}
          />
        </div>
      </div>
    </div>
  );
}
