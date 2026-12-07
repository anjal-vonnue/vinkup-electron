import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { WorkspaceState } from '../types/workspaceTypes';
import { getWorkspaceApi } from '../runtimes/local/localWorkspace';
import { AuthContext } from './AuthContext';

type WorkspaceSession = {
  taskId: string;
  /** In-memory workspace state, including edits that have not reached the server yet. */
  state: WorkspaceState;
  /** Who was signed in: the snapshot is never given to anyone else. */
  userId: string | null;
};

/** Saves the open editor to the server; resolves false when the save failed. */
type SaveWorkspace = () => Promise<boolean>;

type WorkspaceSessionContextValue = {
  /** The task whose workspace should be restored when the trainee comes back Home. */
  activeTaskId: string | null;
  /** Registers or refreshes the active workspace snapshot. */
  rememberWorkspace: (taskId: string, state: WorkspaceState) => void;
  /** Snapshot to rehydrate a remounted workspace with, if one is preserved. */
  restoreWorkspace: (taskId: string) => WorkspaceState | null;
  /** Explicitly ends the session (workspace Home button / Back to tasks). */
  exitWorkspace: () => void;
  /** The open task workspace offers its save here (e.g. for logout). Returns an unregister. */
  registerSave: (save: SaveWorkspace) => () => void;
  /** Saves the open editor now. True when there was nothing to save or the save worked. */
  saveWorkspace: SaveWorkspace;
};

const WorkspaceSessionContext = createContext<WorkspaceSessionContextValue>({
  activeTaskId: null,
  rememberWorkspace: () => {},
  restoreWorkspace: () => null,
  exitWorkspace: () => {},
  registerSave: () => () => {},
  saveWorkspace: () => Promise.resolve(true),
});

/**
 * Keeps the active workspace across ordinary in-app section navigation. The snapshot
 * lives in a ref (not local/session storage): it must survive route unmounts but not
 * a page reload, and it must not duplicate the server as the source of saved files.
 * The desktop workspace folder stays open for the same reason; it is closed here when
 * the trainee explicitly leaves the workspace.
 */
export function WorkspaceSessionProvider({ children }: { children: ReactNode }) {
  const sessionRef = useRef<WorkspaceSession | null>(null);
  const saveRef = useRef<SaveWorkspace | null>(null);
  const [active, setActive] = useState<{ taskId: string; userId: string | null } | null>(null);
  // Read directly (not useAuth), so this provider also works without an AuthProvider.
  const userId = useContext(AuthContext)?.user?.id ?? null;

  const closeDesktopWorkspace = useCallback((taskId: string) => {
    const api = getWorkspaceApi();
    if (!api) return;
    // Closing removes the folder (and node_modules), so it only happens on an explicit exit.
    void api.close(taskId).catch(() => undefined);
  }, []);

  const rememberWorkspace = useCallback(
    (taskId: string, state: WorkspaceState) => {
      const previous = sessionRef.current?.taskId;
      if (previous && previous !== taskId) closeDesktopWorkspace(previous);
      sessionRef.current = { taskId, state, userId };
      setActive((current) =>
        current?.taskId === taskId && current.userId === userId ? current : { taskId, userId }
      );
    },
    [closeDesktopWorkspace, userId]
  );

  // Only for the same person: after a logout, the next one must never get this code.
  const restoreWorkspace = useCallback(
    (taskId: string) => {
      const session = sessionRef.current;
      return session?.taskId === taskId && session.userId === userId ? session.state : null;
    },
    [userId]
  );

  const exitWorkspace = useCallback(() => {
    const previous = sessionRef.current?.taskId;
    sessionRef.current = null;
    setActive(null);
    if (previous) closeDesktopWorkspace(previous);
  }, [closeDesktopWorkspace]);

  const registerSave = useCallback((save: SaveWorkspace) => {
    saveRef.current = save;
    return () => {
      if (saveRef.current === save) saveRef.current = null;
    };
  }, []);

  const saveWorkspace = useCallback(() => saveRef.current?.() ?? Promise.resolve(true), []);

  const activeTaskId = active?.userId === userId ? active.taskId : null;
  const value = useMemo(
    () => ({
      activeTaskId,
      rememberWorkspace,
      restoreWorkspace,
      exitWorkspace,
      registerSave,
      saveWorkspace,
    }),
    [activeTaskId, rememberWorkspace, restoreWorkspace, exitWorkspace, registerSave, saveWorkspace]
  );

  return (
    <WorkspaceSessionContext.Provider value={value}>{children}</WorkspaceSessionContext.Provider>
  );
}

export function useWorkspaceSession(): WorkspaceSessionContextValue {
  return useContext(WorkspaceSessionContext);
}
