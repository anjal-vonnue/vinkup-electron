import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import Header from './Header';

const calls: string[] = [];
const { mockLogout, mockSaveWorkspace, mockExitWorkspace } = vi.hoisted(() => ({
  mockLogout: vi.fn<() => Promise<void>>(),
  mockSaveWorkspace: vi.fn<() => Promise<boolean>>(),
  mockExitWorkspace: vi.fn<() => void>(),
}));

vi.mock('./useCheckpointNotifications', () => ({
  useCheckpointNotifications: () => ({ hasUnread: false }),
}));

vi.mock('../../context/Useauth', () => ({
  useAuth: () => ({
    user: { id: 'user-1', name: 'Rahul Sharma', email: 'rahul@example.com' },
    logout: mockLogout,
  }),
}));

vi.mock('../../context/WorkspaceSessionContext', () => ({
  useWorkspaceSession: () => ({
    activeTaskId: 't1',
    exitWorkspace: mockExitWorkspace,
    saveWorkspace: mockSaveWorkspace,
  }),
}));

beforeEach(() => {
  calls.length = 0;
  mockSaveWorkspace.mockImplementation(() => {
    calls.push('save');
    return Promise.resolve(true);
  });
  mockExitWorkspace.mockImplementation(() => {
    calls.push('exit workspace');
  });
  mockLogout.mockImplementation(() => {
    calls.push('logout');
    return Promise.resolve();
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

async function confirmLogout() {
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <Header />
    </MemoryRouter>
  );
  await user.click(screen.getByRole('button', { name: 'Log out' }));
  const dialog = screen.getByRole('alertdialog', { name: 'Log out?' });
  await user.click(within(dialog).getByRole('button', { name: 'Log out' }));
}

describe('Header logout', () => {
  it('saves the open editor, forgets the workspace, then logs out', async () => {
    await confirmLogout();

    await waitFor(() => expect(calls).toEqual(['save', 'exit workspace', 'logout']));
  });

  it('still logs out when the save fails, and logs the failure', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockSaveWorkspace.mockImplementation(() => {
      calls.push('save');
      return Promise.resolve(false);
    });

    await confirmLogout();

    await waitFor(() => expect(mockLogout).toHaveBeenCalledOnce());
    expect(calls).toEqual(['save', 'exit workspace', 'logout']);
    expect(consoleError).toHaveBeenCalledWith(
      '[logout] The latest code edits could not be saved before logout.'
    );
  });

  it('still logs out when saving throws, and logs the error', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('network down');
    mockSaveWorkspace.mockRejectedValue(failure);

    await confirmLogout();

    await waitFor(() => expect(mockLogout).toHaveBeenCalledOnce());
    expect(consoleError).toHaveBeenCalledWith(
      '[logout] Saving the code before logout failed',
      failure
    );
  });
});
