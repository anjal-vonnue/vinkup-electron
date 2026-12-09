// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminTaskCode, DesktopApi, TaskResponse } from '@itp/types';
import { ToastProvider } from '../Toast';
import MentorRunWorkspace from './MentorRunWorkspace';

const runSpy = vi.hoisted(() => vi.fn());

// The runtimes have their own suites; here we only prove the mentor host wires them up.
vi.mock('../../runtimes/RuntimeHost', async () => {
  const { useRegisterRunner } = await import('../../runtimes/runnerContext');

  return {
    default: function MockRuntimeHost({
      task,
      sqlStorageName,
    }: {
      task: TaskResponse;
      sqlStorageName?: string | null;
    }) {
      useRegisterRunner({
        canRun: true,
        label: 'Run it',
        title: 'Run it',
        isRunning: false,
        run: runSpy,
      });
      return (
        <div
          data-testid={`mentor-runtime-${task.runtime}`}
          data-id={task.id}
          data-sql-storage={sqlStorageName === null ? 'memory' : 'default'}
        />
      );
    },
  };
});

const code: AdminTaskCode = {
  taskId: 'html-day-01-t-1',
  title: 'Build a profile page',
  sequenceOrder: 1,
  instructionsMarkdown: 'Build it.',
  status: 'completed',
  isStarterCode: false,
  reviewStatus: 'pending',
  submissionCount: 3,
  timeSpentSeconds: 600,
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

function renderView(overrides: Partial<AdminTaskCode> = {}) {
  const onClose = vi.fn();
  const rendered = render(
    <ToastProvider>
      <MentorRunWorkspace
        code={{ ...code, ...overrides }}
        traineeId="trainee-1"
        dayId="html-day-01"
        onClose={onClose}
      />
    </ToastProvider>
  );

  return { ...rendered, onClose };
}

beforeEach(() => {
  runSpy.mockClear();
});

afterEach(() => {
  delete (window as { desktop?: DesktopApi }).desktop;
});

describe('MentorRunWorkspace', () => {
  it('shows the submission read-only next to the run pane', () => {
    renderView();

    expect(screen.getByTestId('mentor-code-pane')).toBeInTheDocument();
    expect(screen.getByTestId('mentor-result-pane')).toBeInTheDocument();
    expect(screen.getByTestId('mentor-runtime-browser')).toBeInTheDocument();

    // Every submitted file is a tab, and the editor cannot be typed into.
    expect(screen.getByRole('tab', { name: /app\.js/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /index\.html/ })).toBeInTheDocument();
    expect(screen.getByLabelText('index.html code editor')).toHaveAttribute(
      'data-readonly',
      'true'
    );
    expect(screen.queryByRole('button', { name: /^Close app\.js/ })).not.toBeInTheDocument();
  });

  it('labels the snapshot and the runtime', () => {
    renderView();

    expect(screen.getByText('Read-only copy of submission #3')).toBeInTheDocument();
    expect(screen.getByText('Browser workspace')).toBeInTheDocument();
  });

  it('runs the registered runtime and brings the result pane back', async () => {
    const user = userEvent.setup();
    renderView();

    // Hide the result pane, then Run must show it again before starting.
    await user.click(screen.getByRole('button', { name: 'Result' }));
    expect(screen.getByRole('button', { name: 'Result' })).toHaveAttribute('aria-pressed', 'false');

    await user.click(screen.getByRole('button', { name: 'Run it' }));

    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Result' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('gives SQL a throwaway database instead of the viewer’s saved one', () => {
    renderView({ runtime: 'sql', setupSql: 'create table t (id int);' });

    expect(screen.getByTestId('mentor-runtime-sql')).toHaveAttribute('data-sql-storage', 'memory');
  });

  it('closes the mentor workspace when the view goes away', async () => {
    const close = vi.fn(() => Promise.resolve());
    window.desktop = { workspace: { close } } as unknown as DesktopApi;

    const { unmount } = renderView();
    unmount();

    await waitFor(() => expect(close).toHaveBeenCalledWith('mentor-html-day-01-t-1'));
  });

  it('closes the run view from its own Close button', async () => {
    const user = userEvent.setup();
    const { onClose } = renderView();

    await user.click(screen.getByRole('button', { name: 'Close run view' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
