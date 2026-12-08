import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_TERMINALS_PER_TASK,
  type TerminalDataEvent,
  type TerminalExitEvent,
  type WorkspaceDatabaseResetResult,
  type WorkspaceEnvironment,
  type WorkspaceEvent,
  type WorkspaceOpenInput,
  type WorkspaceOpenResult,
} from '@itp/types';
import { hostProcessEnv, resolveHostEnvironment, type HostEnvironment } from './env';
import {
  defaultRuntimeVersion,
  DependencyCacheManager,
  readDependencyDefinitions,
  runtimeVersionForNode,
} from './dependencyCache';
import {
  cleanupWorkspace,
  materializeWorkspace,
  prepareWorkspace,
  reloadWorkspaceFromDisk,
  watchWorkspace,
  writeSupportFiles,
  writeWorkspaceFiles,
  type WorkspaceWatcher,
  type WorkspaceWriteState,
} from './files';
import { TASK_ID_PATTERN } from './paths';
import {
  createPortWatcher,
  isPortListening,
  splitCommand,
  spawnWorkspaceProcess,
  waitForPort,
  type PortWatcher,
  type ProcessStream,
  type WorkspaceProcess,
} from './process';
import { openTerminal, type TerminalProcess } from './pty';
import {
  applySetupSql,
  dropCheckpointDatabases,
  isCheckpointWorkspace,
  requiresPostgres,
  resetPostgresDatabase,
  resolvePostgresEnvironment,
  type PostgresEnvironment,
} from './postgres';
import { usesTrustedStaticPreview } from './preview';
import { prepareShellLaunch } from './shellPrompt';
import { startWorkspaceServer, type WorkspaceStaticServer } from './staticServer';

const MAX_COMMAND_CHARS = 500;
const MAX_TERMINAL_WRITE_CHARS = 16_384;
const PORT_TIMEOUT_MS = 10_000;
const PORT_POLL_MS = 2_000;
const COMMAND_DELAY_MS = 150;
/** The Prisma task's database survives reopening the task; everything else is rebuilt. */
const PRESERVED_WORKSPACE_PATHS = ['.vinkup/db'];
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g');

type TerminalEntry = {
  terminal: TerminalProcess;
  scan: PortWatcher;
  /** Stable, terminal-id-independent label shown in the renderer's tab bar. */
  name: string;
};

type ServerEntry = {
  url: string;
  /** null when the fallback Run process owns the server (no shell was open). */
  ownerId: string | null;
};

type WorkspaceRun = {
  process: WorkspaceProcess;
};

type WorkspaceSession = {
  taskId: string;
  root: string;
  written: WorkspaceWriteState;
  watcher: WorkspaceWatcher;
  server: WorkspaceStaticServer;
  /** Revokes this session's static-preview trust; null for non-browser courses. */
  staticPreviewDisposer: (() => void) | null;
  terminals: Map<string, TerminalEntry>;
  nextTerminalNumber: number;
  install: WorkspaceInstallProcess | null;
  /** Cache-locked install work; duplicated requests join the one already running. */
  installWork: Promise<void> | null;
  installAbort: AbortController | null;
  run: WorkspaceRun | null;
  /** localhost ports that currently accept connections, with the terminal that found them. */
  servers: Map<number, ServerEntry>;
  portMonitors: Map<number, ReturnType<typeof setInterval>>;
  pendingPorts: Set<number>;
  /** Set for Prisma tasks: the course database and the test database URLs. */
  database: PostgresEnvironment | null;
  /** Checkpoint SQL: schema loaded on open and reapplied after a database reset. */
  setupSql: string | null;
  closed: boolean;
};

/** Tests substitute a deterministic installer; production uses npm install. */
export type WorkspaceInstallProcess = Pick<WorkspaceProcess, 'exit' | 'stop'>;

export type WorkspaceInstaller = (options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  onOutput: (stream: ProcessStream, data: string) => void;
  onError: (message: string) => void;
}) => WorkspaceInstallProcess;

export type WorkspaceManagerCallbacks = {
  baseDir: string;
  emitEvent: (event: WorkspaceEvent) => void;
  emitTerminalData: (event: TerminalDataEvent) => void;
  emitTerminalExit: (event: TerminalExitEvent) => void;
  /** Trusts an app-managed static preview port; returns its exact revocation. */
  registerStaticPreview?: (taskId: string, port: number, isActive: () => boolean) => () => void;
  /** Injectable so tests can use a temporary root without Electron's app.getPath. */
  dependencyCache?: DependencyCacheManager;
  cacheRoot?: string;
  installer?: WorkspaceInstaller;
};

export function assertTaskId(value: unknown): string {
  if (typeof value !== 'string' || !TASK_ID_PATTERN.test(value)) {
    throw new Error('Invalid task id.');
  }
  return value;
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

function npmInstall(options: Parameters<WorkspaceInstaller>[0]): WorkspaceInstallProcess {
  return spawnWorkspaceProcess({
    ...options,
    command: 'npm',
    args: ['install', '--no-audit', '--no-fund'],
  });
}

function onInstallError(
  emitEvent: (event: WorkspaceEvent) => void,
  taskId: string,
  message: string
): void {
  emitEvent({
    type: 'run-output',
    taskId,
    kind: 'install',
    stream: 'stderr',
    data: `${message}\n`,
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Owns one on-disk workspace per open task: the mirrored files, the preview HTTP
 * server, the shell processes and the task's dev server. Everything the renderer
 * asks for is identified by a task id; paths and ports are resolved here.
 */
export class WorkspaceManager {
  private readonly callbacks: WorkspaceManagerCallbacks;
  private readonly dependencyCache: DependencyCacheManager;
  private readonly sessions = new Map<string, WorkspaceSession>();
  /** Opens that have not created their session yet, so cleanup cannot remove their cache. */
  private readonly opening = new Map<string, number>();
  /** Finalized checkpoint workspaces cannot be reopened during this app session. */
  private readonly cleanedCheckpointWorkspaces = new Set<string>();
  private readonly cleaningCheckpointWorkspaces = new Set<string>();
  /** Closes still removing their folder, so a second close waits instead of skipping it. */
  private readonly closing = new Map<string, Promise<void>>();
  /** Serializes lifecycle work per task so open/close races cannot leak folders. */
  private readonly chains = new Map<string, Promise<unknown>>();
  /** Rejects repeated reset clicks before they queue another drop. */
  private readonly pendingResets = new Set<string>();
  /** Rejects two tasks resetting the same shared course database at once. */
  private readonly resettingDatabases = new Set<string>();

  constructor(callbacks: WorkspaceManagerCallbacks) {
    this.callbacks = callbacks;
    this.dependencyCache =
      callbacks.dependencyCache ??
      new DependencyCacheManager({
        cacheRoot: callbacks.cacheRoot ?? path.join(callbacks.baseDir, '.dependency-cache'),
      });
  }

  /** Task ids whose workspace folder or cache must survive a dependency cache sweep. */
  activeTaskIds(): Set<string> {
    return new Set([
      ...this.sessions.keys(),
      ...this.opening.keys(),
      ...this.cleaningCheckpointWorkspaces,
      ...this.closing.keys(),
    ]);
  }

  private beginOpening(taskId: string): void {
    this.opening.set(taskId, (this.opening.get(taskId) ?? 0) + 1);
  }

  private endOpening(taskId: string): void {
    const count = (this.opening.get(taskId) ?? 0) - 1;
    if (count > 0) this.opening.set(taskId, count);
    else this.opening.delete(taskId);
  }

  getDependencyCache(): DependencyCacheManager {
    return this.dependencyCache;
  }

  getEnvironment(): Promise<WorkspaceEnvironment> {
    return resolveHostEnvironment().then((host) => ({
      nodeVersion: host.nodeVersion,
      error: host.error,
    }));
  }

  async open(input: WorkspaceOpenInput): Promise<WorkspaceOpenResult> {
    const taskId = assertTaskId(input.taskId);
    if (this.cleanedCheckpointWorkspaces.has(taskId)) {
      throw new Error('This checkpoint workspace has already been finalized.');
    }
    this.beginOpening(taskId);
    try {
      return await this.exclusive(taskId, async () => {
        if (this.cleanedCheckpointWorkspaces.has(taskId)) {
          throw new Error('This checkpoint workspace has already been finalized.');
        }
        const existing = this.sessions.get(taskId);
        if (existing) {
          await writeWorkspaceFiles(existing.root, input.files, existing.written);
          if (input.supportFiles) await writeSupportFiles(existing.root, input.supportFiles);
          const host = await resolveHostEnvironment();
          if (input.requiresPostgres && !existing.database) {
            existing.database = await resolvePostgresEnvironment(taskId, host.path);
          }
          if (input.setupSql?.trim() && input.setupSql !== existing.setupSql) {
            existing.setupSql = input.setupSql;
            if (existing.database) {
              await applySetupSql(existing.database.url, input.setupSql, host.path);
            }
          }
          return {
            previewUrl: existing.server.url,
            nodeVersion: host.nodeVersion,
            error: host.error,
            databaseName: existing.database?.database ?? null,
          };
        }

        const root = path.resolve(this.callbacks.baseDir, taskId);
        const relative = path.relative(path.resolve(this.callbacks.baseDir), root);
        if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
          throw new Error('Invalid workspace location.');
        }

        await prepareWorkspace(root, PRESERVED_WORKSPACE_PATHS);
        let session: WorkspaceSession | null = null;
        try {
          const written = await materializeWorkspace(root, input.files);
          if (input.supportFiles) await writeSupportFiles(root, input.supportFiles);

          // PostgreSQL and Prisma tasks need the machine's server; fail with a clear
          // message before anything is started when it is not ready. Checkpoint SQL
          // questions ask for the same server through `requiresPostgres`.
          const host = await resolveHostEnvironment();
          this.dependencyCache.setRuntimeVersion(
            host.nodeVersion === null
              ? defaultRuntimeVersion()
              : runtimeVersionForNode(host.nodeVersion)
          );
          // The workspace was just emptied: re-link its node_modules to the
          // persistent cache and restore the lockfile npm last wrote there.
          await this.dependencyCache.restore(taskId, root);

          const database =
            requiresPostgres(taskId, input.files) || input.requiresPostgres === true
              ? await resolvePostgresEnvironment(taskId, host.path)
              : null;
          if (database && input.setupSql?.trim()) {
            await applySetupSql(database.url, input.setupSql, host.path);
          }

          const watcher = watchWorkspace(root, written, (change) => {
            this.callbacks.emitEvent({
              type: 'file-changed',
              taskId,
              path: change.path,
              content: change.content,
            });
          });

          const server = await startWorkspaceServer({
            root,
            callbacks: {
              onEvent: (event) => {
                this.callbacks.emitEvent({ ...event, taskId });
              },
              onClose: () => {
                session?.staticPreviewDisposer?.();
                if (session) session.staticPreviewDisposer = null;
              },
            },
          });

          session = {
            taskId,
            root,
            written,
            watcher,
            server,
            staticPreviewDisposer: null,
            terminals: new Map(),
            nextTerminalNumber: 1,
            install: null,
            installWork: null,
            installAbort: null,
            run: null,
            servers: new Map(),
            portMonitors: new Map(),
            pendingPorts: new Set(),
            database,
            setupSql: input.setupSql ?? null,
            closed: false,
          };

          // Only HTML/CSS/JavaScript previews come from this app-managed server.
          // React and other Node courses keep their terminal-discovered dev servers.
          const register = this.callbacks.registerStaticPreview;
          if (usesTrustedStaticPreview(taskId) && register) {
            session.staticPreviewDisposer = register(taskId, server.port, () =>
              server.isListening()
            );
          }
          this.sessions.set(taskId, session);
        } catch (error) {
          if (session) await this.disposeSession(session);
          else await cleanupWorkspace(root, PRESERVED_WORKSPACE_PATHS).catch(() => undefined);
          throw error;
        }

        const host = await resolveHostEnvironment();
        return {
          previewUrl: session.server.url,
          nodeVersion: host.nodeVersion,
          error: host.error,
          databaseName: session.database?.database ?? null,
        };
      });
    } finally {
      this.endOpening(taskId);
    }
  }

  getPreviewUrl(taskIdValue: unknown): string {
    const taskId = assertTaskId(taskIdValue);
    const session = this.requireSession(taskId);

    if (session.closed) {
      throw new Error('The workspace is closed.');
    }

    return session.server.url;
  }

  async sync(
    taskIdValue: unknown,
    files: Record<string, string>,
    supportFiles?: Record<string, string>
  ): Promise<void> {
    const taskId = assertTaskId(taskIdValue);
    return this.exclusive(taskId, async () => {
      const session = this.requireSession(taskId);
      await writeWorkspaceFiles(session.root, files, session.written);
      if (supportFiles) await writeSupportFiles(session.root, supportFiles);
    });
  }

  async reload(taskIdValue: unknown): Promise<Record<string, string>> {
    const taskId = assertTaskId(taskIdValue);
    return this.exclusive(taskId, async () => {
      const session = this.requireSession(taskId);
      return reloadWorkspaceFromDisk(session.root);
    });
  }

  async resetDatabase(taskIdValue: unknown): Promise<WorkspaceDatabaseResetResult> {
    const taskId = assertTaskId(taskIdValue);
    if (this.pendingResets.has(taskId)) {
      throw new Error('A database reset is already in progress for this task.');
    }

    // Reserve the shared database before queueing so two tasks in one course cannot
    // both drop it, even when their per-task lifecycle chains run at the same time.
    const databaseName = this.sessions.get(taskId)?.database?.database ?? null;
    if (databaseName && this.resettingDatabases.has(databaseName)) {
      throw new Error(`A reset of the "${databaseName}" database is already in progress.`);
    }

    this.pendingResets.add(taskId);
    if (databaseName) this.resettingDatabases.add(databaseName);

    try {
      return await this.exclusive(taskId, async () => {
        const session = this.requireSession(taskId);
        if (session.closed) throw new Error('The workspace is closed.');

        const database = session.database;
        if (!database) throw new Error('This task does not use a PostgreSQL database.');

        const host = await resolveHostEnvironment();
        await resetPostgresDatabase(database, session.setupSql, host.path);
        return { database: database.database };
      });
    } finally {
      this.pendingResets.delete(taskId);
      if (databaseName) this.resettingDatabases.delete(databaseName);
    }
  }

  async close(taskIdValue: unknown): Promise<void> {
    const taskId = assertTaskId(taskIdValue);
    const inFlight = this.closing.get(taskId);
    if (inFlight) return inFlight;

    const work = this.exclusive(taskId, async () => {
      const session = this.sessions.get(taskId);
      if (!session) return;

      // Drop the session first so nothing can use it while the folder is removed.
      this.sessions.delete(taskId);
      await this.disposeSession(session);
      // fs.rm would only unlink the link, but detach makes the intent explicit
      // and works for Windows junctions too. The cache itself is never removed.
      await this.dependencyCache.detach(taskId, session.root).catch(() => undefined);
      await cleanupWorkspace(session.root, PRESERVED_WORKSPACE_PATHS).catch(() => undefined);
    }).finally(() => this.closing.delete(taskId));
    this.closing.set(taskId, work);
    return work;
  }

  async cleanupCheckpointWorkspace(
    taskIdValue: unknown,
    requiresPostgresDatabase: boolean
  ): Promise<boolean> {
    const taskId = assertTaskId(taskIdValue);
    if (!isCheckpointWorkspace(taskId)) throw new Error('Invalid checkpoint workspace id.');

    this.cleanedCheckpointWorkspaces.add(taskId);
    this.cleaningCheckpointWorkspaces.add(taskId);
    try {
      return await this.exclusive(taskId, async () => {
        const session = this.sessions.get(taskId);
        this.sessions.delete(taskId);
        const root = session?.root ?? path.resolve(this.callbacks.baseDir, taskId);
        const cleanupErrors: unknown[] = [];

        if (session) {
          try {
            await this.disposeSession(session);
          } catch (error) {
            cleanupErrors.push(error);
          }
        }

        try {
          await this.dependencyCache.detach(taskId, root);
        } catch (error) {
          cleanupErrors.push(error);
        }

        try {
          await cleanupWorkspace(root);
        } catch (error) {
          cleanupErrors.push(error);
        }

        try {
          await rm(`${root}.preserved`, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
        }

        let databaseRemoved = true;
        if (requiresPostgresDatabase) {
          try {
            const host = await resolveHostEnvironment();
            databaseRemoved = await dropCheckpointDatabases(taskId, host.path);
          } catch (error) {
            cleanupErrors.push(error);
          }
        }

        if (cleanupErrors.length === 1) throw cleanupErrors[0];
        if (cleanupErrors.length > 1) {
          throw new AggregateError(cleanupErrors, 'Checkpoint workspace cleanup was incomplete.');
        }
        return databaseRemoved;
      });
    } finally {
      this.cleaningCheckpointWorkspaces.delete(taskId);
    }
  }

  async closeAll(): Promise<void> {
    // Include closes already running: quitting must wait for those folders too.
    const ids = new Set([...this.sessions.keys(), ...this.opening.keys(), ...this.closing.keys()]);
    await Promise.allSettled([...ids].map((taskId) => this.close(taskId)));
  }

  /**
   * Logout: closes every workspace, then removes the whole workspaces folder. Unlike
   * `closeAll`, nothing survives, not even the preserved task databases (`.vinkup/db`)
   * of tasks closed earlier, so the next person to sign in starts clean.
   */
  async deleteAll(): Promise<void> {
    await this.closeAll();
    await rm(this.callbacks.baseDir, { recursive: true, force: true });
  }

  async install(taskIdValue: unknown): Promise<void> {
    const taskId = assertTaskId(taskIdValue);
    return this.exclusive(taskId, async () => {
      const session = this.requireSession(taskId);
      if (session.install || session.installWork) return;

      const host = await resolveHostEnvironment();
      const controller = new AbortController();
      session.installAbort = controller;
      const work = this.dependencyCache.withLock(
        taskId,
        async () => {
          if (session.closed) return;
          let started = false;
          try {
            // Re-read under the lock: another session may have installed while
            // this request waited, or the trainee may have edited files meanwhile.
            const definitions = await readDependencyDefinitions(session.root);
            // Re-link too: a terminal may have removed node_modules since open.
            const restored = await this.dependencyCache.restore(taskId, session.root, definitions);
            if (restored.upToDate) {
              // Reopened task with unchanged dependencies: no npm, works offline.
              this.emitInstallExited(session, 0);
              return;
            }

            await this.dependencyCache.beginInstall(taskId);
            started = true;
            const onOutput = (stream: ProcessStream, data: string): void => {
              if (!session.closed) {
                this.callbacks.emitEvent({
                  type: 'run-output',
                  taskId,
                  kind: 'install',
                  stream,
                  data,
                });
              }
            };
            const onError = (message: string): void => {
              onOutput('stderr', `${message}\n`);
            };
            const options = {
              cwd: session.root,
              env: this.environmentFor(session, host),
              onOutput,
              onError,
            };
            const process = this.callbacks.installer
              ? this.callbacks.installer(options)
              : npmInstall(options);
            session.install = process;
            if (controller.signal.aborted) process.stop();

            const { exitCode } = await process.exit;
            if (session.install === process) session.install = null;
            if (exitCode === 0) {
              // npm may have rewritten the lockfile; cache exactly what succeeded.
              await this.dependencyCache.finishInstall(
                taskId,
                session.root,
                definitions.packageJson
              );
            } else {
              await this.dependencyCache.failInstall(taskId);
            }
            this.emitInstallExited(session, exitCode);
          } catch (error) {
            if (started) await this.dependencyCache.failInstall(taskId).catch(() => undefined);
            throw error;
          }
        },
        controller.signal
      );
      session.installWork = work;
      void work
        .catch((error: unknown) => {
          if (session.closed) return;
          const message = error instanceof Error ? error.message : String(error);
          onInstallError(this.callbacks.emitEvent, taskId, message);
          this.emitInstallExited(session, 1);
        })
        .finally(() => {
          if (session.installWork === work) session.installWork = null;
        });
    });
  }

  private emitInstallExited(session: WorkspaceSession, exitCode: number): void {
    if (session.closed) return;
    this.callbacks.emitEvent({
      type: 'run-exited',
      taskId: session.taskId,
      kind: 'install',
      exitCode,
    });
  }

  async dev(taskIdValue: unknown, commandValue: unknown, terminalIdValue?: unknown): Promise<void> {
    const taskId = assertTaskId(taskIdValue);
    if (
      typeof commandValue !== 'string' ||
      commandValue.trim() === '' ||
      commandValue.length > MAX_COMMAND_CHARS ||
      /[\r\n\0]/.test(commandValue)
    ) {
      return Promise.reject(new Error('Invalid run command.'));
    }
    const command = commandValue.trim();

    return this.exclusive(taskId, async () => {
      const session = this.requireSession(taskId);
      // An explicit id must belong to this workspace; omitting it keeps the old first-shell
      // behaviour for callers that predate multiple sessions.
      const target =
        this.optionalTerminalFor(session, terminalIdValue) ??
        (terminalIdValue == null ? [...session.terminals.values()][0] : null);

      if (session.run) {
        session.run.process.stop();
        session.run = null;
      }

      if (target) {
        this.clearServers(session, target.terminal.id);
        target.scan = this.scannerFor(session, target.terminal.id);
        // Ctrl+C stops whatever is already running; the command then appears as if typed.
        target.terminal.write('\u0003');
        await delay(COMMAND_DELAY_MS);
        if (session.closed || !session.terminals.has(target.terminal.id)) return;
        target.terminal.write(`${command}\n`);
        return;
      }

      this.clearServers(session, null);
      const host = await resolveHostEnvironment();
      const { command: executable, args } = splitCommand(command);
      const scan = this.scannerFor(session, null);
      const process = spawnWorkspaceProcess({
        cwd: session.root,
        command: executable,
        args,
        env: this.environmentFor(session, host),
        onOutput: (stream, data) => {
          this.callbacks.emitEvent({ type: 'run-output', taskId, kind: 'dev', stream, data });
          scan(stripAnsi(data));
        },
        onError: (message) => {
          this.callbacks.emitEvent({
            type: 'run-output',
            taskId,
            kind: 'dev',
            stream: 'stderr',
            data: `${message}\n`,
          });
        },
      });
      session.run = { process };

      void process.exit.then(({ exitCode }) => {
        if (session.run?.process === process) session.run = null;
        if (session.closed) return;
        this.callbacks.emitEvent({ type: 'run-exited', taskId, kind: 'dev', exitCode });
      });
    });
  }

  async stop(taskIdValue: unknown, terminalIdValue?: unknown): Promise<void> {
    const taskId = assertTaskId(taskIdValue);
    return this.exclusive(taskId, () => {
      const session = this.sessions.get(taskId);
      if (!session) return;

      const target = this.optionalTerminalFor(session, terminalIdValue);
      if (target) {
        this.clearServers(session, target.terminal.id);
        target.scan = this.scannerFor(session, target.terminal.id);
        target.terminal.write('\u0003');
        return;
      }

      // Omitting the id keeps the original Stop-the-whole-workspace behaviour.
      if (session.run) {
        session.run.process.stop();
        session.run = null;
      }
      this.clearServers(session);
      this.resetScanners(session);
      for (const entry of session.terminals.values()) {
        entry.terminal.write('\u0003');
      }
    });
  }

  async openTerminal(input: unknown): Promise<{ terminalId: string; name: string }> {
    const parsed = parseTerminalInput(input);
    const taskId = assertTaskId(parsed.taskId);
    return this.exclusive(taskId, async () => {
      const session = this.requireSession(taskId);
      if (session.terminals.size >= MAX_TERMINALS_PER_TASK) {
        throw new Error(
          `Maximum of ${MAX_TERMINALS_PER_TASK} terminal sessions reached. Close one first.`
        );
      }

      const host = await resolveHostEnvironment();
      if (session.closed) throw new Error('The workspace is closed.');

      // Generated before the PTY starts so the first prompt is already minimal.
      const launch = await prepareShellLaunch({ shell: host.shell, root: session.root });
      if (session.closed) throw new Error('The workspace is closed.');

      const terminalId = randomUUID();
      const name = `T${session.nextTerminalNumber++}`;
      const entry: TerminalEntry = {
        terminal: openTerminal({
          id: terminalId,
          cwd: session.root,
          shell: host.shell,
          args: launch.args,
          env: { ...this.environmentFor(session, host), ...launch.env },
          cols: parsed.cols,
          rows: parsed.rows,
          onData: (data) => {
            if (session.closed) return;
            this.callbacks.emitTerminalData({ taskId, terminalId, data });
            entry.scan(stripAnsi(data));
          },
          onExit: (exitCode) => {
            session.terminals.delete(terminalId);
            if (session.closed) return;
            // A dev server started from this shell dies with it. Only its own ports close;
            // servers announced by other terminals keep their Preview state.
            this.clearServers(session, terminalId);
            this.callbacks.emitTerminalExit({ taskId, terminalId, exitCode });
          },
        }),
        scan: this.scannerFor(session, terminalId),
        name,
      };
      session.terminals.set(terminalId, entry);
      return { terminalId, name };
    });
  }

  async writeTerminal(
    taskIdValue: unknown,
    terminalIdValue: unknown,
    dataValue: unknown
  ): Promise<void> {
    const taskId = assertTaskId(taskIdValue);
    if (typeof dataValue !== 'string' || dataValue.length > MAX_TERMINAL_WRITE_CHARS) {
      throw new Error('Invalid terminal input.');
    }
    this.requireTerminal(this.requireSession(taskId), terminalIdValue).terminal.write(dataValue);
    return Promise.resolve();
  }

  async resizeTerminal(
    taskIdValue: unknown,
    terminalIdValue: unknown,
    colsValue: unknown,
    rowsValue: unknown
  ): Promise<void> {
    const taskId = assertTaskId(taskIdValue);
    const cols = parseDimension(colsValue);
    const rows = parseDimension(rowsValue);
    this.requireTerminal(this.requireSession(taskId), terminalIdValue).terminal.resize(cols, rows);
    return Promise.resolve();
  }

  async closeTerminal(taskIdValue: unknown, terminalIdValue: unknown): Promise<void> {
    const taskId = assertTaskId(taskIdValue);
    const session = this.requireSession(taskId);
    const terminalId = parseTerminalId(terminalIdValue);
    const entry = session.terminals.get(terminalId);
    if (!entry) throw new Error('Terminal is not open in this workspace.');

    session.terminals.delete(terminalId);
    entry.terminal.kill();
    // The kill callback also runs on exit; clearing here keeps the UI response immediate and
    // is idempotent because the owned port set has already been removed from the map.
    this.clearServers(session, terminalId);
    return Promise.resolve();
  }

  private requireTerminal(session: WorkspaceSession, terminalIdValue: unknown): TerminalEntry {
    const terminalId = parseTerminalId(terminalIdValue);
    const entry = session.terminals.get(terminalId);
    if (!entry) throw new Error('Terminal is not open in this workspace.');
    return entry;
  }

  private optionalTerminalFor(
    session: WorkspaceSession,
    terminalIdValue: unknown
  ): TerminalEntry | null {
    if (terminalIdValue === undefined || terminalIdValue === null) return null;
    return this.requireTerminal(session, terminalIdValue);
  }

  private requireSession(taskId: string): WorkspaceSession {
    const session = this.sessions.get(taskId);
    if (!session) throw new Error('Open the workspace before using it.');
    return session;
  }

  private scannerFor(session: WorkspaceSession, ownerId: string | null): PortWatcher {
    return createPortWatcher((port) => {
      void this.announcePort(session, port, ownerId);
    });
  }

  private resetScanners(session: WorkspaceSession): void {
    for (const entry of session.terminals.values()) {
      entry.scan = this.scannerFor(session, entry.terminal.id);
    }
  }

  private async announcePort(
    session: WorkspaceSession,
    port: number,
    ownerId: string | null
  ): Promise<void> {
    if (session.closed || session.servers.has(port) || session.pendingPorts.has(port)) return;
    session.pendingPorts.add(port);
    try {
      const listening = await waitForPort(port, PORT_TIMEOUT_MS);
      if (!listening || session.closed || session.servers.has(port)) return;

      const url = `http://localhost:${port}`;
      session.servers.set(port, { url, ownerId });
      this.callbacks.emitEvent({
        type: 'server-ready',
        taskId: session.taskId,
        port,
        url,
        terminalId: ownerId ?? undefined,
      });
      this.monitorPort(session, port);
    } finally {
      session.pendingPorts.delete(port);
    }
  }

  private monitorPort(session: WorkspaceSession, port: number): void {
    if (session.portMonitors.has(port)) return;
    let misses = 0;
    const timer = setInterval(() => {
      void isPortListening(port, 400).then((listening) => {
        if (session.closed) return;
        if (listening) {
          misses = 0;
          return;
        }
        misses += 1;
        if (misses < 2) return;
        clearInterval(timer);
        session.portMonitors.delete(port);
        const server = session.servers.get(port);
        if (!server) return;
        session.servers.delete(port);
        this.forgetPort(session, port);
        this.callbacks.emitEvent({
          type: 'server-closed',
          taskId: session.taskId,
          port,
          terminalId: server.ownerId ?? undefined,
        });
      });
    }, PORT_POLL_MS);
    timer.unref?.();
    session.portMonitors.set(port, timer);
  }

  /**
   * Closes servers owned by one terminal, the fallback Run process, or everything. A port is
   * forgotten by every terminal so a later server can reuse it and be announced again.
   */
  private clearServers(session: WorkspaceSession, ownerId?: string | null): void {
    if (ownerId === undefined) {
      for (const timer of session.portMonitors.values()) clearInterval(timer);
      session.portMonitors.clear();
    }

    const closing = [...session.servers.entries()].filter(
      ([, server]) => ownerId === undefined || server.ownerId === ownerId
    );
    for (const [port, server] of closing) {
      const timer = session.portMonitors.get(port);
      if (timer) clearInterval(timer);
      session.portMonitors.delete(port);
      session.servers.delete(port);
      this.forgetPort(session, port);
      this.callbacks.emitEvent({
        type: 'server-closed',
        taskId: session.taskId,
        port,
        terminalId: server.ownerId ?? undefined,
      });
    }
  }

  private forgetPort(session: WorkspaceSession, port: number): void {
    // The next server on this port may be started from a different terminal, so no scanner
    // may still remember the old URL.
    for (const entry of session.terminals.values()) entry.scan.forget(port);
  }

  /** The task's environment, plus its PostgreSQL URLs for Prisma tasks. */
  private environmentFor(session: WorkspaceSession, host: HostEnvironment): NodeJS.ProcessEnv {
    const env = hostProcessEnv(host);
    if (!session.database) return env;
    return {
      ...env,
      DATABASE_URL: session.database.url,
      VINKUP_TEST_DATABASE_URL: session.database.testUrl,
    };
  }

  private async disposeSession(session: WorkspaceSession): Promise<void> {
    if (session.closed) return;
    session.closed = true;
    this.clearServers(session);
    // A queued cache lock must not start npm after the workspace is gone.
    session.installAbort?.abort();
    session.installAbort = null;
    session.install?.stop();
    session.install = null;
    // Wait for cache metadata to settle before the workspace folder is removed.
    await session.installWork?.catch(() => undefined);
    session.run?.process.stop();
    session.run = null;
    for (const entry of session.terminals.values()) entry.terminal.kill();
    session.terminals.clear();
    session.watcher.close();
    // Revoke before the port can be reused by an unrelated process.
    session.staticPreviewDisposer?.();
    session.staticPreviewDisposer = null;
    await session.server.close().catch(() => undefined);
  }

  private exclusive<T>(taskId: string, work: () => T | Promise<T>): Promise<T> {
    const previous = this.chains.get(taskId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    this.chains.set(
      taskId,
      next.catch(() => undefined)
    );
    return next;
  }
}

function parseTerminalInput(value: unknown): { taskId: string; cols: number; rows: number } {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid terminal input.');
  const record = value as Record<string, unknown>;
  return {
    taskId: assertTaskId(record.taskId),
    cols: parseDimension(record.cols),
    rows: parseDimension(record.rows),
  };
}

function parseTerminalId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) {
    throw new Error('Invalid terminal id.');
  }
  return value;
}

function parseDimension(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error('Invalid terminal size.');
  return Math.min(400, Math.max(2, Math.round(value)));
}
