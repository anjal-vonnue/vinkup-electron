import type { DesktopAuthState } from './auth';
import type {
  ResourcesAllowlist,
  ResourcesBrowserBounds,
  ResourcesBrowserState,
  ResourcesFindResult,
} from './resources';

/** Desktop platforms the shell is built for. Linux is the only supported target for now. */
export type DesktopPlatform = 'linux' | 'darwin' | 'win32';

export interface DesktopAppInfo {
  version: string;
  platform: DesktopPlatform;
  isPackaged: boolean;
}

/** Console levels the preview bridge may report. */
export type WorkspaceConsoleLevel = 'log' | 'info' | 'warn' | 'error';

export type WorkspaceRunKind = 'install' | 'dev';

export type BrowserAvailability = {
  mainResourcesActive: boolean;
  secondaryResourcesActive: boolean;
};

/**
 * The secondary display shows a "good luck" screen instead of Resources and
 * References while the trainee is anywhere in the Checkpoints section.
 */
export type CheckpointDisplayState = {
  active: boolean;
  /** The trainee's name from their session, or null when it is not known. */
  traineeName: string | null;
};

export interface SecondaryDisplayResourcesApi {
  getAllowlist: () => Promise<ResourcesAllowlist>;
  getState: () => Promise<ResourcesBrowserState>;
  open: (bounds: ResourcesBrowserBounds) => Promise<ResourcesBrowserState>;
  setBounds: (bounds: ResourcesBrowserBounds) => Promise<void>;
  close: () => Promise<void>;
  home: () => Promise<void>;
  navigate: (input: string) => Promise<ResourcesBrowserState>;
  goBack: () => Promise<void>;
  goForward: () => Promise<void>;
  reload: () => Promise<void>;
  stop: () => Promise<void>;
  find: (query: string) => Promise<void>;
  findNext: (forward: boolean) => Promise<void>;
  stopFind: () => Promise<void>;
  zoomIn: () => Promise<void>;
  zoomOut: () => Promise<void>;
  zoomReset: () => Promise<void>;
  onChange: (listener: (state: ResourcesBrowserState) => void) => () => void;
  onFindResult: (listener: (result: ResourcesFindResult) => void) => () => void;
  onFocusAddress: (listener: () => void) => () => void;
  onOpenFind: (listener: () => void) => () => void;
  onEscape: (listener: () => void) => () => void;
}

/**
 * Events produced by the main-process workspace for one task. Everything carries the
 * task id so a runtime can ignore events from a workspace that was just closed.
 */
export type WorkspaceEvent =
  | {
      type: 'console';
      taskId: string;
      runId: string;
      level: WorkspaceConsoleLevel;
      args: string[];
      ts: number;
    }
  | { type: 'console-clear'; taskId: string; runId: string }
  | { type: 'preview-ready'; taskId: string; runId: string; url: string }
  | { type: 'file-changed'; taskId: string; path: string; content: string | null }
  | {
      type: 'run-output';
      taskId: string;
      kind: WorkspaceRunKind;
      stream: 'stdout' | 'stderr';
      data: string;
    }
  | { type: 'run-exited'; taskId: string; kind: WorkspaceRunKind; exitCode: number }
  | {
      type: 'server-ready';
      taskId: string;
      port: number;
      url: string;
      /** Terminal that printed the URL; absent for servers started by Run before a shell opened. */
      terminalId?: string;
    }
  | {
      type: 'server-closed';
      taskId: string;
      port: number;
      terminalId?: string;
    };

export type WorkspaceEnvironment = {
  /** e.g. "24.18.0"; null when Node is missing. */
  nodeVersion: string | null;
  /** A human-readable reason the host cannot run Node tasks, or null. */
  error: string | null;
};

export type WorkspaceOpenInput = {
  taskId: string;
  files: Record<string, string>;
  /** Hidden helpers written under .vinkup/ (Prisma support files). */
  supportFiles?: Record<string, string>;
  /**
   * Checkpoint SQL questions run in the terminal against PostgreSQL installed on the machine,
   * like the PostgreSQL course tasks.
   */
  requiresPostgres?: boolean;
  /** Checkpoint SQL: schema loaded once, the first time the database is opened. */
  setupSql?: string | null;
};

export type WorkspaceOpenResult = WorkspaceEnvironment & {
  /** Loopback URL of the workspace's preview HTTP server. */
  previewUrl: string;
  /** The task's PostgreSQL database, or null when it does not use one. */
  databaseName?: string | null;
};

export type WorkspaceDatabaseResetResult = {
  /** The database that was dropped, recreated and had its setup SQL reapplied. */
  database: string;
};

export type WorkspaceSyncInput = WorkspaceOpenInput;

export type TerminalOpenInput = {
  taskId: string;
  cols: number;
  rows: number;
};

export type TerminalOpenResult = {
  terminalId: string;
  /** Stable display name assigned by main, independent of the generated terminal id. */
  name: string;
};

export type TerminalDataEvent = {
  taskId: string;
  terminalId: string;
  data: string;
};

export type TerminalExitEvent = {
  taskId: string;
  terminalId: string;
  exitCode: number;
};

/** Main enforces this limit; the renderer uses it to explain why a new tab is unavailable. */
export const MAX_TERMINALS_PER_TASK = 4;

export type LighthouseCategory = 'performance' | 'accessibility' | 'best-practices' | 'seo';

export type LighthouseAuditResult = {
  url: string;
  fetchedAt: string;
  scores: Record<LighthouseCategory, number | null>;
  audits: Array<{
    id: string;
    title: string;
    description: string;
    score: number | null;
    displayValue?: string;
    scoreDisplayMode: string;
  }>;
};

export interface AuditApi {
  run: (taskId: string, pagePath?: string) => Promise<LighthouseAuditResult>;
}
export interface WorkspaceApi {
  open: (input: WorkspaceOpenInput) => Promise<WorkspaceOpenResult>;
  sync: (input: WorkspaceSyncInput) => Promise<void>;
  /** Reads every editable text file back from disk. */
  reload: (taskId: string) => Promise<Record<string, string>>;
  close: (taskId: string) => Promise<void>;
  /** Removes a finalized checkpoint workspace and its isolated PostgreSQL databases. */
  cleanupCheckpointWorkspace: (
    taskId: string,
    requiresPostgresDatabase: boolean
  ) => Promise<boolean>;
  /** Drops and recreates the task's PostgreSQL database, then reapplies its setup SQL. */
  resetDatabase: (taskId: string) => Promise<WorkspaceDatabaseResetResult>;
  getEnvironment: () => Promise<WorkspaceEnvironment>;
  /** Returns an unsubscribe function. */
  onEvent: (listener: (event: WorkspaceEvent) => void) => () => void;
}

export interface TerminalApi {
  open: (input: TerminalOpenInput) => Promise<TerminalOpenResult>;
  /** All operations carry the task id so main can reject another workspace's terminal id. */
  write: (taskId: string, terminalId: string, data: string) => Promise<void>;
  resize: (taskId: string, terminalId: string, cols: number, rows: number) => Promise<void>;
  close: (taskId: string, terminalId: string) => Promise<void>;
  /** Returns an unsubscribe function. */
  onData: (listener: (event: TerminalDataEvent) => void) => () => void;
  /** Returns an unsubscribe function. */
  onExit: (listener: (event: TerminalExitEvent) => void) => () => void;
}

export interface RunApi {
  /** Runs `npm install` in the task workspace; output arrives as run-output events. */
  install: (taskId: string) => Promise<void>;
  /** Types the command into the selected shell (or spawns it when no shell is open). */
  dev: (taskId: string, command: string, terminalId?: string) => Promise<void>;
  /** Stops the dev server owned by the selected terminal (legacy: all when omitted). */
  stop: (taskId: string, terminalId?: string) => Promise<void>;
}

/**
 * The only surface the renderer gets from the Electron main process.
 * Exposed by `desktop/src/preload/index.ts` as `window.desktop`.
 */
export interface DesktopApi {
  app: {
    getInfo: () => Promise<DesktopAppInfo>;
    /**
     * Sent when the user tries to close the main window (for example with Alt+F4).
     * The window stays open until the renderer confirms or cancels the exit.
     * Returns an unsubscribe function.
     */
    onExitRequested: (listener: () => void) => () => void;
    /** Closes the app through the normal shutdown and cleanup path. */
    confirmExit: () => Promise<void>;
    /** Keeps the app running and dismisses the exit confirmation. */
    cancelExit: () => Promise<void>;
  };
  /**
   * Google sign-in runs in the system browser. The renderer only receives the
   * resulting user (never a token) and asks main to start, refresh or end the
   * session.
   */
  auth: {
    getState: () => Promise<DesktopAuthState>;
    login: () => Promise<DesktopAuthState>;
    cancel: () => Promise<void>;
    refresh: () => Promise<DesktopAuthState>;
    logout: () => Promise<void>;
    /** Returns an unsubscribe function. */
    onChange: (listener: (state: DesktopAuthState) => void) => () => void;
  };
  window: {
    setFullscreen: (value: boolean) => Promise<boolean>;
    isFullscreen: () => Promise<boolean>;
    setDisplayTheme: (theme: 'light' | 'dark') => Promise<void>;
    isAllowedOverlayContentFocused: () => Promise<boolean>;
    /** Returns an unsubscribe function. */
    onAllowedOverlayContentFocusChange: (listener: (isFocused: boolean) => void) => () => void;
    getBrowserAvailability: () => Promise<BrowserAvailability>;
    /** Returns an unsubscribe function. */
    onBrowserAvailabilityChange: (
      listener: (availability: BrowserAvailability) => void
    ) => () => void;
    /** Returns an unsubscribe function. */
    onFullscreenChange: (listener: (isFullscreen: boolean) => void) => () => void;
    /**
     * The trainee used our own second-screen window (key, click, scroll or mouse move),
     * even without focusing it. Sent at most every few seconds. Returns an unsubscribe function.
     */
    onOwnWindowActivity?: (listener: () => void) => () => void;
    /**
     * The screen was locked or the computer went to sleep (true), or is back (false).
     * Returns an unsubscribe function.
     */
    onScreenLockChange?: (listener: (locked: boolean) => void) => () => void;
  };

  /**
   * The secondary display is locked to a good-luck screen while the trainee is
   * anywhere in the Checkpoints section, so references and resources cannot be
   * used during a checkpoint.
   */
  checkpoint: {
    /** Shows "Good luck, <name>" on the secondary display, or clears it with null. */
    setActive: (name: string | null) => void;
  };

  certificate: {
    savePdf: (fileName: string) => Promise<{ fileName: string; location: string }>;
  };

  /** Host execution for task runtimes (files, preview server, shells, dev servers). */
  workspace: WorkspaceApi;
  terminal: TerminalApi;
  audit: AuditApi;
  run: RunApi;

  /**
   * The in-app browser used by the Resources page. Navigation is validated
   * against the allowlist in the main process, so the renderer cannot bypass it.
   */
  resources: {
    getAllowlist: () => Promise<ResourcesAllowlist>;
    getState: () => Promise<ResourcesBrowserState>;
    /** Positions and shows the embedded browser over the given rectangle. */
    open: (bounds: ResourcesBrowserBounds) => Promise<ResourcesBrowserState>;
    setBounds: (bounds: ResourcesBrowserBounds) => Promise<void>;
    /** Hides the browser but keeps the current page alive for the next visit. */
    close: () => Promise<void>;
    /** Returns to the approved-sites start page without clearing history. */
    home: () => Promise<void>;
    /** Accepts a URL or a search query; resolves it in the main process. */
    navigate: (input: string) => Promise<ResourcesBrowserState>;
    goBack: () => Promise<void>;
    goForward: () => Promise<void>;
    reload: () => Promise<void>;
    stop: () => Promise<void>;
    /** Highlights matches for the query in the current page. */
    find: (query: string) => Promise<void>;
    findNext: (forward: boolean) => Promise<void>;
    /** Clears find highlights and the match counter. */
    stopFind: () => Promise<void>;
    zoomIn: () => Promise<void>;
    zoomOut: () => Promise<void>;
    zoomReset: () => Promise<void>;
    /** Returns an unsubscribe function. */
    onChange: (listener: (state: ResourcesBrowserState) => void) => () => void;
    /** Returns an unsubscribe function. Ctrl+L from inside the page. */
    onFocusAddress: (listener: () => void) => () => void;

    /** Returns an unsubscribe function. Ctrl+F from inside the page. */
    onOpenFind: (listener: () => void) => () => void;
    /** Returns an unsubscribe function. Match updates from the find bar. */
    onFindResult: (listener: (result: ResourcesFindResult) => void) => () => void;
    /** Returns an unsubscribe function. Esc from inside the page. */
    onEscape: (listener: () => void) => () => void;

    onActivity: (listener: () => void) => () => void;
  };
  /** Saves the printable trainee report as an A4 portrait PDF. */
  report: {
    savePdf: (fileName: string) => Promise<boolean>;
  };
}
