import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { DesktopApi } from '@itp/types';
import AppExitDialog from './AppExitDialog';

let exitListener: (() => void) | null = null;
let cancelExit: Mock;
let confirmExit: Mock;

beforeEach(() => {
  exitListener = null;
  cancelExit = vi.fn().mockResolvedValue(undefined);
  confirmExit = vi.fn().mockResolvedValue(undefined);

  window.desktop = {
    app: {
      onExitRequested: (listener: () => void) => {
        exitListener = listener;
        return () => {
          exitListener = null;
        };
      },
      cancelExit,
      confirmExit,
    },
  } as unknown as DesktopApi;
});

afterEach(() => {
  delete (window as { desktop?: DesktopApi }).desktop;
});

function requestExit() {
  act(() => {
    exitListener?.();
  });
}

describe('AppExitDialog', () => {
  it('stays closed until main asks to confirm the exit', () => {
    render(<AppExitDialog />);

    expect(screen.getByRole('dialog', { hidden: true })).not.toHaveAttribute('open');
  });

  it('shows the exit confirmation with Cancel and the destructive exit action', () => {
    render(<AppExitDialog />);
    requestExit();

    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(dialog).toHaveAttribute('open');
    expect(screen.getByText('Are you sure you want to exit?')).toBeInTheDocument();
    expect(screen.getByText(/You are about to close VinkUp/i)).toHaveTextContent(
      'You are about to close VinkUp. Any unsaved work or ongoing activity may be interrupted. Do you want to continue?'
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Exit Application' })).toBeInTheDocument();
  });

  it('keeps the app open and tells main when the exit is cancelled', async () => {
    const user = userEvent.setup();
    render(<AppExitDialog />);
    requestExit();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(cancelExit).toHaveBeenCalledTimes(1);
    expect(confirmExit).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { hidden: true })).not.toHaveAttribute('open');
  });

  it('cancels the exit on Escape', () => {
    render(<AppExitDialog />);
    requestExit();

    const dialog = screen.getByRole('dialog', { hidden: true });
    act(() => {
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    });

    expect(cancelExit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { hidden: true })).not.toHaveAttribute('open');
  });

  it('asks main to close the app when the exit is confirmed', async () => {
    const user = userEvent.setup();
    render(<AppExitDialog />);
    requestExit();

    await user.click(screen.getByRole('button', { name: 'Exit Application' }));

    expect(confirmExit).toHaveBeenCalledTimes(1);
    expect(cancelExit).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Exit Application' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('shows a single dialog when main repeats the exit request', () => {
    render(<AppExitDialog />);
    requestExit();
    requestExit();

    expect(screen.getAllByRole('dialog', { hidden: true })).toHaveLength(1);
  });

  it('shows an error and re-enables the dialog when exiting fails', async () => {
    confirmExit.mockRejectedValueOnce(new Error('IPC unavailable'));
    const user = userEvent.setup();
    render(<AppExitDialog />);
    requestExit();

    await user.click(screen.getByRole('button', { name: 'Exit Application' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'VinkUp could not close. Please try again.'
    );
    expect(screen.getByRole('button', { name: 'Exit Application' })).toBeEnabled();
  });

  it('does nothing outside the desktop app', () => {
    delete (window as { desktop?: DesktopApi }).desktop;
    render(<AppExitDialog />);

    expect(screen.getByRole('dialog', { hidden: true })).not.toHaveAttribute('open');
  });
});
