import { describe, expect, it } from 'vitest';
import type { AdminTaskCode } from '@itp/types';
import {
  mentorRunNeedsPostgres,
  mentorRunTask,
  mentorRunWorkspaceId,
  mentorRunWorkspaceState,
} from './mentorRunWorkspace';

const code: AdminTaskCode = {
  taskId: 'html-day-01-t-1',
  title: 'Build a profile page',
  sequenceOrder: 1,
  instructionsMarkdown: 'Build it.',
  status: 'completed',
  isStarterCode: false,
  reviewStatus: 'pending',
  submissionCount: 2,
  timeSpentSeconds: 900,
  files: [
    { path: 'app.js', content: 'console.log(1)' },
    { path: 'index.html', content: '<h1>Hi</h1>' },
  ],
  codeUpdatedAt: '2026-10-02T12:00:00.000Z',
  lastSubmittedAt: '2026-10-02T13:00:00.000Z',
  runtime: 'browser',
  runCommand: null,
  setupSql: null,
};

describe('mentorRunWorkspaceId', () => {
  it('prefixes the task id so the mentor gets a workspace of its own', () => {
    expect(mentorRunWorkspaceId('html-day-01-t-1')).toBe('mentor-html-day-01-t-1');
  });

  it('stays inside the 64-character workspace limit', () => {
    const long = 'a'.repeat(80);
    expect(mentorRunWorkspaceId(long)).toHaveLength(64);
    expect(mentorRunWorkspaceId(long)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });
});

describe('mentorRunNeedsPostgres', () => {
  it('asks for the machine server for PostgreSQL course tasks', () => {
    expect(mentorRunNeedsPostgres('postgresql-day-06-t-2')).toBe(true);
  });

  it('leaves Prisma and other courses to the desktop detection', () => {
    expect(mentorRunNeedsPostgres('prisma-day-03-t-1')).toBe(false);
    expect(mentorRunNeedsPostgres('html-day-01-t-1')).toBe(false);
  });
});

describe('mentorRunTask', () => {
  it('maps the submission to the runtime task shape', () => {
    const task = mentorRunTask(code, 'mentor-html-day-01-t-1', 'html-day-01');

    expect(task).toMatchObject({
      id: 'mentor-html-day-01-t-1',
      title: 'Build a profile page',
      instructionsMarkdown: 'Build it.',
      status: 'completed',
      reviewStatus: 'pending',
      submissionCount: 2,
      timeSpentSeconds: 900,
      runtime: 'browser',
      runCommand: null,
      setupSql: null,
      requiresPostgres: false,
      day: { id: 'html-day-01' },
    });
  });

  it('marks PostgreSQL course tasks as needing the machine server', () => {
    const sql = { ...code, taskId: 'postgresql-day-06-t-2', runtime: 'node' as const };
    expect(mentorRunTask(sql, 'mentor-postgresql-day-06-t-2', 'postgresql-day-06')).toMatchObject({
      runtime: 'node',
      requiresPostgres: true,
    });
  });
});

describe('mentorRunWorkspaceState', () => {
  it('opens every submitted file and hides the sidebar the mentor has no use for', () => {
    const state = mentorRunWorkspaceState(code.files);

    expect(state.openPaths).toEqual(['app.js', 'index.html']);
    // The HTML entry wins over the alphabetically first file, like the trainee editor.
    expect(state.activePath).toBe('index.html');
    expect(state.visiblePanes).toEqual({ sidebar: false, code: true, result: true });
    expect(state.savedFiles).toEqual({ 'app.js': 'console.log(1)', 'index.html': '<h1>Hi</h1>' });
  });

  it('falls back to the first file when the submission has no HTML entry', () => {
    const state = mentorRunWorkspaceState([{ path: 'queries.sql', content: 'select 1;' }]);

    expect(state.openPaths).toEqual(['queries.sql']);
    expect(state.activePath).toBe('queries.sql');
  });
});
