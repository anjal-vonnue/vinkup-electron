import { useEffect, useState } from 'react';
import ConfirmDialog from '../ConfirmDialog';

/**
 * Main-process close requests (Alt+F4, the window close button) arrive here so
 * the person can cancel or confirm the exit with the app's own dialog.
 */
export default function AppExitDialog() {
  const [open, setOpen] = useState(false);
  const [isExiting, setIsExiting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const desktop = window.desktop;
    if (!desktop?.app.onExitRequested) return undefined;

    return desktop.app.onExitRequested(() => {
      setError(null);
      setOpen(true);
    });
  }, []);

  function handleCancel() {
    const desktop = window.desktop;
    setOpen(false);
    if (!desktop) return;
    void desktop.app.cancelExit().catch((cancelError: unknown) => {
      console.error('[desktop] Failed to cancel the exit', cancelError);
    });
  }

  async function handleConfirm() {
    const desktop = window.desktop;
    if (!desktop) return;

    setError(null);
    setIsExiting(true);
    try {
      await desktop.app.confirmExit();
    } catch (confirmError) {
      console.error('[desktop] Failed to exit the app', confirmError);
      setIsExiting(false);
      setError('VinkUp could not close. Please try again.');
    }
  }

  return (
    <ConfirmDialog
      open={open}
      title="Are you sure you want to exit?"
      confirmLabel="Exit Application"
      cancelLabel="Cancel"
      tone="danger"
      isConfirming={isExiting}
      error={error}
      onConfirm={() => void handleConfirm()}
      onCancel={handleCancel}
    >
      You are about to close VinkUp. Any unsaved work or ongoing activity may be interrupted. Do you
      want to continue?
    </ConfirmDialog>
  );
}
