import { execFileSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createTcpServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TerminalExitEvent, WorkspaceEvent } from '@itp/types';
import { bundleModule, resolveWorkspacePath } from './bundler';
import { DependencyCacheManager } from './dependencyCache';
import { WorkspaceManager, type WorkspaceInstaller } from './manager';
import {
  isIgnoredPath,
  isSafeRelativePath,
  looksBinary,
  MAX_FILE_CHARS,
  resolveInsideRoot,
  shouldWriteFile,
} from './paths';
import { baseUrlFor, databaseNameFor, urlFor } from './postgres';
import { createPortWatcher, extractServerPort, splitCommand } from './process';
import {
  rewriteScripts,
  startWorkspaceServer,
  type WorkspaceServerCallbacks,
} from './staticServer';

const temporaryRoots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vinkup-workspace-'));
  temporaryRoots.push(root);
  return root;
}

/** Finds a port that is free right now, so the terminal's server can bind to it. */
async function freePort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function postgresReachable(): boolean {
  try {
    execFileSync('psql', [urlFor('postgres', baseUrlFor()), '-Atqc', 'select 1'], {
      stdio: 'pipe',
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

type TrackedRegistration = {
  taskId: string;
  port: number;
  isActive: () => boolean;
  dispose: ReturnType<typeof vi.fn>;
};

async function managerWithRegistration() {
  const baseDir = await temporaryRoot();
  const events: WorkspaceEvent[] = [];
  const registrations: TrackedRegistration[] = [];
  const manager = new WorkspaceManager({
    baseDir,
    emitEvent: (event) => events.push(event),
    emitTerminalData: () => undefined,
    emitTerminalExit: () => undefined,
    registerStaticPreview: (taskId, port, isActive) => {
      const dispose = vi.fn();
      registrations.push({ taskId, port, isActive, dispose });
      return dispose;
    },
  });
  return { manager, events, registrations };
}

/** A deterministic npm stand-in for dependency-cache tests. */
function countingInstaller(
  run: (cwd: string) => void | Promise<void> = () => undefined,
  exitCode: number | (() => number) = 0
) {
  let calls = 0;
  const installer: WorkspaceInstaller = ({ cwd }) => {
    calls += 1;
    let settle!: (result: { exitCode: number }) => void;
    const exit = new Promise<{ exitCode: number }>((resolve) => {
      settle = resolve;
    });
    void Promise.resolve()
      .then(() => run(cwd))
      .then(
        () => settle({ exitCode: typeof exitCode === 'function' ? exitCode() : exitCode }),
        () => settle({ exitCode: 1 })
      );
    return { exit, stop: () => settle({ exitCode: 137 }) };
  };
  return {
    installer,
    get calls(): number {
      return calls;
    },
  };
}

function dropDatabases(taskId: string): void {
  const name = databaseNameFor(taskId);
  for (const database of [`${name}_test`, name]) {
    try {
      execFileSync(
        'psql',
        [urlFor('postgres', baseUrlFor()), '-c', `DROP DATABASE IF EXISTS "${database}"`],
        { stdio: 'pipe', timeout: 5_000 }
      );
    } catch {
      // Best effort; a leftover database is harmless.
    }
  }
}

function queryDatabase(database: string, sql: string): string {
  return execFileSync('psql', [urlFor(database, baseUrlFor()), '-Atqc', sql], {
    encoding: 'utf8',
    timeout: 5_000,
  }).trim();
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  );
});

describe('workspace paths', () => {
  it('rejects traversal and absolute paths', () => {
    expect(isSafeRelativePath('src/index.ts')).toBe(true);
    expect(isSafeRelativePath('../secret')).toBe(false);
    expect(isSafeRelativePath('src/../../secret')).toBe(false);
    expect(isSafeRelativePath('/etc/passwd')).toBe(false);
    expect(isSafeRelativePath('src\\file.ts')).toBe(false);
    expect(() => resolveInsideRoot('/tmp/root', '../x')).toThrow();
  });

  it('applies the editor ignore rules and size limits', () => {
    expect(isIgnoredPath('node_modules/x/index.js')).toBe(true);
    expect(isIgnoredPath('.vinkup/prisma.js')).toBe(true);
    expect(isIgnoredPath('package-lock.json')).toBe(true);
    expect(isIgnoredPath('src/app.ts')).toBe(false);
    expect(shouldWriteFile('src/app.ts', 'const x = 1;')).toEqual({ ok: true });
    expect(shouldWriteFile('src/app.ts', 'a'.repeat(MAX_FILE_CHARS + 1))).toEqual({
      ok: false,
      reason: 'too-large',
    });
    expect(looksBinary('a\u0000b')).toBe(true);
  });
});

describe('process helpers', () => {
  it('splits trusted task commands', () => {
    expect(splitCommand('npm run dev')).toEqual({ command: 'npm', args: ['run', 'dev'] });
    expect(splitCommand(`node "my script.js"`)).toEqual({
      command: 'node',
      args: ['my script.js'],
    });
  });

  it('finds the last localhost port a dev server prints', () => {
    expect(extractServerPort('Local: http://localhost:5173/')).toBe(5173);
    expect(extractServerPort('http://127.0.0.1:3000 and http://localhost:8080')).toBe(8080);
    expect(extractServerPort('no server here')).toBeNull();
  });

  it('announces a port again after its server stopped', () => {
    const ports: number[] = [];
    const scan = createPortWatcher((port) => ports.push(port));

    scan('Prisma Studio is running at: http://localhost:51212');
    scan('Prisma Studio is running at: http://localhost:51212');
    expect(ports).toEqual([51212]);

    // The port monitor saw the server stop, so a new server on the same port is new again.
    scan.forget(51212);
    scan('Prisma Studio is running at: http://localhost:51212');
    expect(ports).toEqual([51212, 51212]);
  });
});

describe('bundler', () => {
  it('resolves workspace-relative imports', () => {
    expect(resolveWorkspacePath('src/app.js', './utils.ts')).toBe('src/utils.ts');
    expect(resolveWorkspacePath('index.html', 'pages/about.html')).toBe('pages/about.html');
    expect(resolveWorkspacePath('index.html', 'https://example.com/a.js')).toBeNull();
  });

  it('bundles a TypeScript module with its relative imports', async () => {
    const files = {
      'app.js': "import { add } from './math.ts';\nconsole.log(add(2, 3));",
      'math.ts': 'export function add(a: number, b: number): number { return a + b; }',
    };
    const result = await bundleModule(files, { path: 'app.js' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.js).toContain('function add');
      expect(result.js).not.toContain(': number');
    }
  });
});

describe('static preview server', () => {
  it('rewrites every script tag without treating $ patterns as replacements', async () => {
    const inline = '<script type="module">console.log("$&");</script>';
    const result = await rewriteScripts(`${inline}${inline}`, {}, 'index.html');
    expect(result.match(/console\.log/g)).toHaveLength(2);
    expect(result.match(/\$&/g)).toHaveLength(2);
  });

  it('serves modules and the bridge to the opaque-origin sandbox', async () => {
    const root = await temporaryRoot();
    await writeFile(
      path.join(root, 'index.html'),
      '<script type="module" src="./app.js"></script>'
    );
    await writeFile(path.join(root, 'app.js'), "console.log('ok')");
    const server = await startWorkspaceServer({ root, callbacks: { onEvent: () => undefined } });

    try {
      const html = await fetch(`${server.url}/index.html`);
      expect(html.headers.get('access-control-allow-origin')).toBe('*');
      const bundle = await fetch(`${server.url}/__vinkup/bundle.js?entry=app.js&mode=module`);
      expect(bundle.headers.get('access-control-allow-origin')).toBe('*');
      const bridge = await (await fetch(`${server.url}/__vinkup/bridge.js`)).text();
      expect(bridge).toContain('text/plain;charset=UTF-8');
      expect(bridge).not.toContain('application/json');
    } finally {
      await server.close();
    }
  });

  it('serves HTML with the bridge and bundles module scripts', async () => {
    const root = await temporaryRoot();
    await writeFile(
      path.join(root, 'index.html'),
      '<!doctype html><html><head></head><body><script type="module" src="./app.js"></script></body></html>'
    );
    await writeFile(
      path.join(root, 'app.js'),
      "import { add } from './math.ts';\nconsole.log(add(1, 2));"
    );
    await writeFile(
      path.join(root, 'math.ts'),
      'export const add = (a: number, b: number) => a + b;'
    );

    const events: Array<{ type: string }> = [];
    const callbacks: WorkspaceServerCallbacks = { onEvent: (event) => events.push(event) };
    const server = await startWorkspaceServer({ root, callbacks });

    try {
      const htmlResponse = await fetch(`${server.url}/index.html`);
      expect(htmlResponse.status).toBe(200);
      const html = await htmlResponse.text();
      expect(html).toContain('/__vinkup/bridge.js');
      expect(html).toContain('/__vinkup/bundle.js?entry=app.js&mode=module');

      const bundleResponse = await fetch(
        `${server.url}/__vinkup/bundle.js?entry=app.js&mode=module`
      );
      const bundle = await bundleResponse.text();
      expect(bundle).toContain('a + b');
      expect(bundle).not.toContain(': number');

      const bridgeResponse = await fetch(`${server.url}/__vinkup/bridge-event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'console',
          level: 'log',
          args: ['hi'],
          ts: 1,
          runId: 'run-1',
        }),
      });
      expect(bridgeResponse.status).toBe(204);
      expect(events).toContainEqual({
        type: 'console',
        runId: 'run-1',
        level: 'log',
        args: ['hi'],
        ts: 1,
      });
    } finally {
      await server.close();
    }
  });

  it('reports server shutdown once so owners can revoke its trust', async () => {
    const root = await temporaryRoot();
    await writeFile(path.join(root, 'index.html'), '<h1>ok</h1>');
    const onClose = vi.fn();
    const server = await startWorkspaceServer({
      root,
      callbacks: { onEvent: () => undefined, onClose },
    });
    expect(server.isListening()).toBe(true);

    await server.close();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(server.isListening()).toBe(false);
    await server.close();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('rejects path traversal with a raw request', async () => {
    const root = await temporaryRoot();
    await writeFile(path.join(root, 'index.html'), '<h1>ok</h1>');
    const server = await startWorkspaceServer({ root, callbacks: { onEvent: () => undefined } });

    try {
      const status = await new Promise<number>((resolve, reject) => {
        const request = httpRequest(
          { host: '127.0.0.1', port: server.port, path: '/%2e%2e%2f%2e%2e%2fetc%2fpasswd' },
          (response) => {
            response.resume();
            response.on('end', () => resolve(response.statusCode ?? 0));
          }
        );
        request.on('error', reject);
        request.end();
      });
      expect(status).toBe(403);
    } finally {
      await server.close();
    }
  });
});

describe('WorkspaceManager', () => {
  it('mirrors files, syncs edits and removes the folder on close', async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: (event) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });

    const opened = await manager.open({
      taskId: 'task_1',
      files: { 'index.html': '<h1>One</h1>', 'package-lock.json': 'ignored' },
    });

    const root = path.join(baseDir, 'task_1');
    expect(await readFile(path.join(root, 'index.html'), 'utf8')).toBe('<h1>One</h1>');
    await expect(readFile(path.join(root, 'package-lock.json'), 'utf8')).rejects.toThrow();

    await manager.sync('task_1', { 'index.html': '<h1>Two</h1>' });
    expect(await readFile(path.join(root, 'index.html'), 'utf8')).toBe('<h1>Two</h1>');

    await writeFile(path.join(root, 'notes.txt'), 'from the terminal\n');
    await vi.waitFor(
      () =>
        expect(events).toContainEqual({
          type: 'file-changed',
          taskId: 'task_1',
          path: 'notes.txt',
          content: 'from the terminal\n',
        }),
      { timeout: 4_000 }
    );

    expect(opened.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await manager.close('task_1');
    await expect(readFile(path.join(root, 'index.html'), 'utf8')).rejects.toThrow();
  });

  it('deleteAll closes open workspaces and removes everything, preserved databases too', async () => {
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });

    // A task closed earlier: its database is preserved for the next visit.
    await manager.open({ taskId: 'task_old', files: { 'index.html': 'old' } });
    await mkdir(path.join(baseDir, 'task_old', '.vinkup', 'db'), { recursive: true });
    await writeFile(path.join(baseDir, 'task_old', '.vinkup', 'db', 'data'), 'previous student');
    await manager.close('task_old');
    expect((await stat(path.join(baseDir, 'task_old.preserved'))).isDirectory()).toBe(true);

    // A task that is still open.
    await manager.open({ taskId: 'task_open', files: { 'index.html': 'open' } });
    const closeAll = vi.spyOn(manager, 'closeAll');

    await manager.deleteAll();

    expect(closeAll).toHaveBeenCalledOnce();
    await expect(stat(baseDir)).rejects.toThrow();
    // The closed session can't be used any more.
    await expect(manager.sync('task_open', { 'index.html': 'x' })).rejects.toThrow();
  });

  it('reuses npm-installed dependencies after the workspace session is recreated', async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    const recorder = countingInstaller(async (cwd) => {
      await mkdir(path.join(cwd, 'node_modules', 'axios'), { recursive: true });
      await writeFile(path.join(cwd, 'package-lock.json'), '{"lockfileVersion":3}');
    });
    const callbacks = {
      baseDir,
      emitEvent: (event: WorkspaceEvent) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
      installer: recorder.installer,
    };
    const files = {
      'package.json': JSON.stringify({ name: 'task-install', version: '1.0.0' }),
      'index.js': 'console.log(1)\n',
    };
    const exited = () =>
      events.filter((event) => event.type === 'run-exited' && event.kind === 'install');

    const first = new WorkspaceManager(callbacks);
    await first.open({ taskId: 'task_install', files });
    await first.install('task_install');
    await vi.waitFor(() => expect(exited()).toHaveLength(1), { timeout: 5_000 });
    expect(exited()[0]).toMatchObject({ exitCode: 0 });
    expect(recorder.calls).toBe(1);

    const cacheNodeModules = path.join(
      baseDir,
      '.dependency-cache',
      'task_install',
      'node_modules'
    );
    await expect(stat(path.join(cacheNodeModules, 'axios'))).resolves.toBeDefined();

    await first.close('task_install');
    const second = new WorkspaceManager(callbacks);
    await second.open({ taskId: 'task_install', files });
    await second.install('task_install');
    await vi.waitFor(() => expect(exited()).toHaveLength(2), { timeout: 5_000 });
    expect(exited()[1]).toMatchObject({ exitCode: 0 });
    // A fresh session and fresh workspace, but the persistent cache makes npm unnecessary.
    expect(recorder.calls).toBe(1);
    await second.close('task_install');
  });

  it('repairs a missing node_modules link before reusing the cache', async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    const recorder = countingInstaller(async (cwd) => {
      await writeFile(path.join(cwd, 'package-lock.json'), '{"lockfileVersion":3}');
    });
    const manager = new WorkspaceManager({
      baseDir,
      installer: recorder.installer,
      emitEvent: (event) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'task_relink';
    const exited = () =>
      events.filter((event) => event.type === 'run-exited' && event.kind === 'install');
    const link = path.join(baseDir, taskId, 'node_modules');

    await manager.open({ taskId, files: { 'package.json': packageJsonFor({}) } });
    await manager.install(taskId);
    await vi.waitFor(() => expect(exited()).toHaveLength(1));
    await rm(link, { recursive: true, force: true });

    // The cache is still ready, but the workspace link is gone. Install should
    // restore the link instead of reporting success with no node_modules.
    await manager.install(taskId);
    await vi.waitFor(() => expect(exited()).toHaveLength(2));
    expect(exited()[1]).toMatchObject({ exitCode: 0 });
    expect(recorder.calls).toBe(1);
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    await manager.close(taskId);
  });

  it('refuses to open the same task twice with a bad id', async () => {
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    await expect(manager.open({ taskId: '../escape', files: {} })).rejects.toThrow(
      'Invalid task id'
    );
  });

  it('keeps the legacy PGlite database across reopens but not the old code', async () => {
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const root = path.join(baseDir, 'task_2');

    await manager.open({ taskId: 'task_2', files: { 'index.js': 'old' } });
    await mkdir(path.join(root, '.vinkup', 'db'), { recursive: true });
    await writeFile(path.join(root, '.vinkup', 'db', 'data'), 'rows');
    await manager.close('task_2');

    await manager.open({ taskId: 'task_2', files: { 'index.js': 'new' } });
    expect(await readFile(path.join(root, 'index.js'), 'utf8')).toBe('new');
    expect(await readFile(path.join(root, '.vinkup', 'db', 'data'), 'utf8')).toBe('rows');
    await manager.close('task_2');
  });

  it('waits for a close already running before closing the same task again', async () => {
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    await manager.open({ taskId: 'task_close', files: { 'index.js': 'hello' } });
    const root = path.join(baseDir, 'task_close');

    // The second close must join the first, not return before the folder is gone.
    await Promise.all([manager.close('task_close'), manager.close('task_close')]);
    await expect(stat(root)).rejects.toThrow();
  });

  it('closeAll waits for closes that are already in flight', async () => {
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    await manager.open({ taskId: 'task_closeall', files: { 'index.js': 'hello' } });
    const root = path.join(baseDir, 'task_closeall');

    const closing = manager.close('task_closeall');
    await manager.closeAll();

    await expect(stat(root)).rejects.toThrow();
    await closing;
  });

  it('passes DATABASE_URL to a Prisma task', async () => {
    if (!postgresReachable()) return;
    const baseDir = await temporaryRoot();
    const output: string[] = [];
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: (event) => {
        if (event.type === 'run-output') output.push(event.data);
      },
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'it-course-day-01-t-1';
    dropDatabases(taskId);

    try {
      await manager.open({
        taskId,
        files: {
          'package.json': JSON.stringify({ dependencies: { '@prisma/adapter-pg': '7.10.0' } }),
          'prisma/schema.prisma': 'model Ticket {\n  id Int @id\n}\n',
        },
      });
      await manager.dev(taskId, `node -e "console.log(process.env.DATABASE_URL)"`);

      await vi.waitFor(() => expect(output.join('')).toContain('vinkup_it_course'), {
        timeout: 20_000,
      });

      await manager.close(taskId);
    } finally {
      dropDatabases(taskId);
    }
  });

  it('passes DATABASE_URL to a PostgreSQL course task without creating its database', async () => {
    if (!postgresReachable()) return;
    const baseDir = await temporaryRoot();
    const output: string[] = [];
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: (event) => {
        if (event.type === 'run-output') output.push(event.data);
      },
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'postgresql-day-01-t-1';

    // Day 1's database is created by the trainee with createdb, so opening must not make it.
    await manager.open({ taskId, files: { 'schema.sql': '-- design the schema' } });
    await manager.dev(taskId, `node -e "console.log(process.env.DATABASE_URL)"`);

    await vi.waitFor(() => expect(output.join('')).toContain('/support_tickets?'), {
      timeout: 20_000,
    });

    await manager.close(taskId);
  });

  it('runs a checkpoint SQL workspace on the machine database and loads setup once', async () => {
    if (!postgresReachable()) return;
    const baseDir = await temporaryRoot();
    const output: string[] = [];
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: (event) => {
        if (event.type === 'run-output') output.push(event.data);
      },
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'cp-11111111-1111-1111-1111-111111111111-q1';
    const databaseUrl = urlFor(databaseNameFor(taskId), baseUrlFor());
    const setupSql = 'create table customers (id int); insert into customers values (1);';
    dropDatabases(taskId);

    try {
      await manager.open({
        taskId,
        files: { 'answer.sql': 'select 1;' },
        requiresPostgres: true,
        setupSql,
      });
      await manager.dev(taskId, `psql '${databaseUrl}' -Atqc "select count(*) from customers"`);

      await vi.waitFor(() => expect(output.join('')).toContain('1'), { timeout: 20_000 });

      await manager.close(taskId);

      // The marker table means reopening must not run CREATE TABLE a second time.
      await manager.open({
        taskId,
        files: { 'answer.sql': 'select 2;' },
        requiresPostgres: true,
        setupSql,
      });
      await manager.close(taskId);
    } finally {
      dropDatabases(taskId);
    }
  }, 30_000);

  it('removes a finalized checkpoint workspace and its dedicated PostgreSQL databases', async () => {
    if (!postgresReachable()) return;
    const configuredDatabase = baseUrlFor().pathname.replace(/^\//, '');
    if (configuredDatabase && configuredDatabase !== 'postgres') return;
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'cp-a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11-q2';
    const database = databaseNameFor(taskId);
    const root = path.join(baseDir, taskId);
    dropDatabases(taskId);

    try {
      await manager.open({
        taskId,
        files: { 'answer.sql': 'select 1;' },
        requiresPostgres: true,
        setupSql: 'create table checkpoint_rows (id int);',
      });
      await writeFile(path.join(root, 'generated.txt'), 'checkpoint file');

      await expect(manager.cleanupCheckpointWorkspace(taskId, true)).resolves.toBe(true);

      await expect(stat(root)).rejects.toThrow();
      expect(
        queryDatabase(
          'postgres',
          `select count(*) from pg_database where datname in ('${database}', '${database}_test')`
        )
      ).toBe('0');
      await expect(
        manager.open({ taskId, files: { 'answer.sql': 'select 2;' }, requiresPostgres: true })
      ).rejects.toThrow(/already been finalized/);
    } finally {
      await manager.close(taskId);
      dropDatabases(taskId);
    }
  }, 30_000);

  it('reports the PostgreSQL database name for a task that uses one', async () => {
    if (!postgresReachable()) return;
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'it-course-day-01-t-1';
    dropDatabases(taskId);

    try {
      const opened = await manager.open({
        taskId,
        files: {
          'package.json': JSON.stringify({ dependencies: { '@prisma/adapter-pg': '7.10.0' } }),
          'prisma/schema.prisma': 'model Ticket {\n  id Int @id\n}\n',
        },
      });

      expect(opened.databaseName).toBe('vinkup_it_course');
    } finally {
      await manager.close(taskId);
      dropDatabases(taskId);
    }
  }, 20_000);

  it('applies setup SQL when an already-open workspace receives it later', async () => {
    if (!postgresReachable()) return;
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'cp-44444444-4444-4444-4444-444444444444-q1';
    const database = databaseNameFor(taskId);
    dropDatabases(taskId);

    try {
      await manager.open({
        taskId,
        files: { 'answer.sql': 'select 1;' },
        requiresPostgres: true,
      });
      expect(queryDatabase(database, "select to_regclass('customers') is null")).toBe('t');

      // Reopening without closing takes the existing-session path, which must
      // still apply newly supplied setup SQL and report the database name.
      const reopened = await manager.open({
        taskId,
        files: { 'answer.sql': 'select 2;' },
        requiresPostgres: true,
        setupSql: 'create table customers (id int);',
      });

      expect(reopened.databaseName).toBe(database);
      expect(queryDatabase(database, 'select count(*) from customers')).toBe('0');
    } finally {
      await manager.close(taskId);
      dropDatabases(taskId);
    }
  }, 30_000);

  it('resets a checkpoint database and reapplies its setup SQL', async () => {
    if (!postgresReachable()) return;
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'cp-22222222-2222-2222-2222-222222222222-q1';
    const database = databaseNameFor(taskId);
    const setupSql = 'create table customers (id int); insert into customers values (1);';
    dropDatabases(taskId);

    try {
      await manager.open({
        taskId,
        files: { 'answer.sql': 'select 1;' },
        requiresPostgres: true,
        setupSql,
      });
      expect(queryDatabase(database, 'select count(*) from customers')).toBe('1');
      queryDatabase(database, 'insert into customers values (2);');
      expect(queryDatabase(database, 'select count(*) from customers')).toBe('2');

      const result = await manager.resetDatabase(taskId);

      expect(result).toEqual({ database });
      expect(queryDatabase(database, 'select count(*) from customers')).toBe('1');
    } finally {
      await manager.close(taskId);
      dropDatabases(taskId);
    }
  }, 30_000);

  it('rejects a database reset for a task without PostgreSQL', async () => {
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    await manager.open({ taskId: 'task_reset_node', files: { 'index.js': 'console.log(1)' } });

    try {
      await expect(manager.resetDatabase('task_reset_node')).rejects.toThrow(
        /does not use a PostgreSQL database/
      );
    } finally {
      await manager.close('task_reset_node');
    }
  });

  it('rejects a database reset before the workspace opens', async () => {
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });

    await expect(manager.resetDatabase('task_reset_closed')).rejects.toThrow(/Open the workspace/);
  });

  it('rejects a repeated reset while the first is still running', async () => {
    if (!postgresReachable()) return;
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'cp-33333333-3333-3333-3333-333333333333-q1';
    dropDatabases(taskId);

    try {
      await manager.open({
        taskId,
        files: { 'answer.sql': 'select 1;' },
        requiresPostgres: true,
        setupSql: 'create table customers (id int);',
      });

      const first = manager.resetDatabase(taskId);
      await expect(manager.resetDatabase(taskId)).rejects.toThrow(/already in progress/);
      await first;
    } finally {
      await manager.close(taskId);
      dropDatabases(taskId);
    }
  }, 30_000);

  it('rejects a reset of the same course database from another task', async () => {
    if (!postgresReachable()) return;
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const firstTask = 'it-course-day-01-t-1';
    const secondTask = 'it-course-day-02-t-1';
    const files = {
      'package.json': JSON.stringify({ dependencies: { '@prisma/adapter-pg': '7.10.0' } }),
      'prisma/schema.prisma': 'model Ticket {\n  id Int @id\n}\n',
    };
    dropDatabases(firstTask);

    try {
      await manager.open({ taskId: firstTask, files });
      await manager.open({ taskId: secondTask, files });

      const first = manager.resetDatabase(firstTask);
      await expect(manager.resetDatabase(secondTask)).rejects.toThrow(/already in progress/);
      await first;
    } finally {
      await manager.close(firstTask);
      await manager.close(secondTask);
      dropDatabases(firstTask);
    }
  }, 30_000);

  it('writes terminal input to a real shell and streams its output back', async () => {
    const baseDir = await temporaryRoot();
    const output: string[] = [];
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: (event) => output.push(event.data),
      emitTerminalExit: () => undefined,
    });
    await manager.open({ taskId: 'task_term', files: { 'index.js': 'console.log(1)' } });

    const { terminalId } = await manager.openTerminal({ taskId: 'task_term', cols: 80, rows: 24 });
    // The shell must evaluate this, so seeing 42 proves the keys reached the PTY.
    await manager.writeTerminal('task_term', terminalId, 'echo $((6*7))\r');

    await vi.waitFor(() => expect(output.join('')).toContain('42'), { timeout: 15_000 });

    await manager.closeTerminal('task_term', terminalId);
    await manager.close('task_term');
  });

  it('announces a server port again after its server restarts in the terminal', async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: (event) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'task_ports';
    const port = await freePort();
    await manager.open({
      taskId,
      files: {
        'server.mjs': [
          "import { createServer } from 'node:http';",
          'const port = Number(process.argv[2]);',
          "createServer((request, response) => response.end('ok')).listen(port, '127.0.0.1', () => {",
          "  console.log('Server running at http://localhost:' + port);",
          '});',
          '',
        ].join('\n'),
      },
    });

    const { terminalId } = await manager.openTerminal({
      taskId,
      cols: 80,
      rows: 24,
    });
    const ready = () =>
      events.filter((event) => event.type === 'server-ready' && event.port === port);
    const closed = () =>
      events.filter((event) => event.type === 'server-closed' && event.port === port);

    await manager.writeTerminal(taskId, terminalId, `node server.mjs ${port}\r`);
    await vi.waitFor(() => expect(ready()).toHaveLength(1), { timeout: 20_000 });

    // Prisma Studio's usual stop: Ctrl+C in the terminal, which closes the port.
    await manager.writeTerminal(taskId, terminalId, '\u0003');
    await vi.waitFor(() => expect(closed()).toHaveLength(1), { timeout: 20_000 });

    // Restarting on the same port, as Prisma Studio does, must open the Preview tab again.
    await manager.writeTerminal(taskId, terminalId, `node server.mjs ${port}\r`);
    await vi.waitFor(() => expect(ready()).toHaveLength(2), { timeout: 20_000 });

    await manager.writeTerminal(taskId, terminalId, '\u0003');
    await manager.closeTerminal(taskId, terminalId);
    await manager.close(taskId);
  }, 45_000);

  it('assigns stable names, enforces the limit and rejects cross-workspace terminal ids', async () => {
    const baseDir = await temporaryRoot();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'task_multi';
    await manager.open({ taskId, files: { 'index.js': 'console.log(1)' } });

    const opened: Array<{ terminalId: string; name: string }> = [];
    for (let index = 0; index < 4; index += 1) {
      opened.push(await manager.openTerminal({ taskId, cols: 80, rows: 24 }));
    }
    expect(opened.map((session) => session.name)).toEqual(['T1', 'T2', 'T3', 'T4']);
    expect(new Set(opened.map((session) => session.terminalId)).size).toBe(4);

    await expect(manager.openTerminal({ taskId, cols: 80, rows: 24 })).rejects.toThrow(
      /Maximum of 4 terminal sessions/i
    );
    await expect(
      manager.writeTerminal('task_other', opened[0].terminalId, 'echo nope\r')
    ).rejects.toThrow(/Open the workspace/);
    await expect(
      manager.writeTerminal(taskId, '99999999-9999-4999-8999-999999999999', 'echo nope\r')
    ).rejects.toThrow(/not open in this workspace/i);
    await expect(
      manager.resizeTerminal(taskId, opened[0].terminalId, Number.NaN, 24)
    ).rejects.toThrow(/Invalid terminal size/);

    await manager.close(taskId);
  }, 20_000);

  it('types dev commands into the selected terminal, not the first one', async () => {
    const baseDir = await temporaryRoot();
    const output = new Map<string, string[]>();
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: () => undefined,
      emitTerminalData: (event) => {
        const list = output.get(event.terminalId) ?? [];
        list.push(event.data);
        output.set(event.terminalId, list);
      },
      emitTerminalExit: () => undefined,
    });
    const taskId = 'task_target';
    await manager.open({ taskId, files: { 'index.js': 'console.log(1)' } });
    const first = await manager.openTerminal({ taskId, cols: 80, rows: 24 });
    const second = await manager.openTerminal({ taskId, cols: 80, rows: 24 });
    // The shell sources the user's rc files before printing the first prompt.
    await vi.waitFor(() => expect(output.get(first.terminalId)?.join('')).toBeTruthy(), {
      timeout: 15_000,
    });
    await vi.waitFor(() => expect(output.get(second.terminalId)?.join('')).toBeTruthy(), {
      timeout: 15_000,
    });

    await manager.dev(taskId, 'echo DEV_IN_SECOND', second.terminalId);
    await vi.waitFor(
      () => expect(output.get(second.terminalId)?.join('')).toContain('DEV_IN_SECOND'),
      {
        timeout: 15_000,
      }
    );
    expect(output.get(first.terminalId)?.join('') ?? '').not.toContain('DEV_IN_SECOND');

    await manager.dev(taskId, 'echo DEV_IN_FIRST', first.terminalId);
    await vi.waitFor(
      () => expect(output.get(first.terminalId)?.join('')).toContain('DEV_IN_FIRST'),
      {
        timeout: 15_000,
      }
    );
    expect(output.get(second.terminalId)?.join('') ?? '').not.toContain('DEV_IN_FIRST');

    await manager.close(taskId);
  }, 30_000);

  it('closes only the preview server owned by the terminal being closed', async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: (event) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'task_owners';
    const firstPort = await freePort();
    const secondPort = await freePort();
    await manager.open({
      taskId,
      files: {
        'server.mjs': [
          "import { createServer } from 'node:http';",
          'const port = Number(process.argv[2]);',
          "createServer((request, response) => response.end('ok')).listen(port, '127.0.0.1', () => {",
          "  console.log('Server running at http://localhost:' + port);",
          '});',
          '',
        ].join('\n'),
      },
    });
    const first = await manager.openTerminal({ taskId, cols: 80, rows: 24 });
    const second = await manager.openTerminal({ taskId, cols: 80, rows: 24 });

    await manager.writeTerminal(taskId, first.terminalId, `node server.mjs ${firstPort}\r`);
    await manager.writeTerminal(taskId, second.terminalId, `node server.mjs ${secondPort}\r`);
    await vi.waitFor(
      () =>
        expect(
          events.some((event) => event.type === 'server-ready' && event.port === firstPort)
        ).toBe(true),
      { timeout: 20_000 }
    );
    await vi.waitFor(
      () =>
        expect(
          events.some((event) => event.type === 'server-ready' && event.port === secondPort)
        ).toBe(true),
      { timeout: 20_000 }
    );

    await manager.closeTerminal(taskId, first.terminalId);
    await vi.waitFor(
      () =>
        expect(
          events.some((event) => event.type === 'server-closed' && event.port === firstPort)
        ).toBe(true),
      { timeout: 20_000 }
    );
    expect(
      events.some((event) => event.type === 'server-closed' && event.port === secondPort)
    ).toBe(false);

    const stillServing = await fetch(`http://127.0.0.1:${secondPort}`);
    expect(stillServing.ok).toBe(true);

    await manager.closeTerminal(taskId, second.terminalId);
    await manager.close(taskId);
  }, 60_000);

  it("clears a terminated terminal's server and reports its exit code", async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    const exits: TerminalExitEvent[] = [];
    const manager = new WorkspaceManager({
      baseDir,
      emitEvent: (event) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: (event) => exits.push(event),
    });
    const taskId = 'task_exit';
    const port = await freePort();
    await manager.open({
      taskId,
      files: {
        'server.mjs': [
          "import { createServer } from 'node:http';",
          `const port = ${port};`,
          "createServer((request, response) => response.end('ok')).listen(port, '127.0.0.1', () => {",
          "  console.log('Server running at http://localhost:' + port);",
          '});',
          '',
        ].join('\n'),
      },
    });
    const terminal = await manager.openTerminal({ taskId, cols: 80, rows: 24 });
    await manager.writeTerminal(taskId, terminal.terminalId, `node server.mjs ${port}\r`);
    await vi.waitFor(
      () =>
        expect(events.some((event) => event.type === 'server-ready' && event.port === port)).toBe(
          true
        ),
      { timeout: 20_000 }
    );

    await manager.writeTerminal(taskId, terminal.terminalId, '\u0003');
    await manager.writeTerminal(taskId, terminal.terminalId, 'exit 7\r');
    await vi.waitFor(() => expect(exits).toHaveLength(1), { timeout: 20_000 });
    expect(exits[0]).toMatchObject({ terminalId: terminal.terminalId, exitCode: 7 });
    await vi.waitFor(
      () =>
        expect(events.some((event) => event.type === 'server-closed' && event.port === port)).toBe(
          true
        ),
      { timeout: 20_000 }
    );

    await manager.close(taskId);
  }, 45_000);

  it('registers the exact static-server port for HTML, CSS and JS workspaces', async () => {
    for (const taskId of ['html-day-01-t-1', 'css-day-01-t-1', 'js-day-01-t-1']) {
      const { manager, events, registrations } = await managerWithRegistration();
      const opened = await manager.open({ taskId, files: { 'index.html': '<h1>ok</h1>' } });

      const port = Number(new URL(opened.previewUrl).port);
      expect(registrations).toHaveLength(1);
      expect(registrations[0]).toMatchObject({ taskId, port });
      expect(registrations[0].isActive()).toBe(true);
      // The static server must not masquerade as a terminal-discovered dev server.
      expect(events.some((event) => event.type === 'server-ready')).toBe(false);

      await manager.close(taskId);
      expect(registrations[0].dispose).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps separate workspaces and their registrations independent', async () => {
    const { manager, registrations } = await managerWithRegistration();
    const first = await manager.open({
      taskId: 'html-day-01-t-1',
      files: { 'index.html': '<h1>first</h1>' },
    });
    const second = await manager.open({
      taskId: 'css-day-01-t-1',
      files: { 'index.html': '<h1>second</h1>' },
    });
    const firstPort = Number(new URL(first.previewUrl).port);
    const secondPort = Number(new URL(second.previewUrl).port);
    expect(firstPort).not.toBe(secondPort);
    expect(registrations.map((entry) => entry.port)).toEqual([firstPort, secondPort]);

    await manager.close('html-day-01-t-1');
    expect(registrations[0].dispose).toHaveBeenCalledTimes(1);
    expect(registrations[1].dispose).not.toHaveBeenCalled();
    expect((await fetch(second.previewUrl)).ok).toBe(true);

    await manager.close('css-day-01-t-1');
    expect(registrations[1].dispose).toHaveBeenCalledTimes(1);
  });

  it('does not register a static preview port for any other course', async () => {
    const excluded = ['ts-day-01-t-1', 'react-day-01-t-1', 'prisma-day-01-t-1', 'node-day-01-t-1'];
    // A PostgreSQL workspace needs the machine's database to open at all.
    if (postgresReachable()) excluded.push('postgresql-day-01-t-1');

    for (const taskId of excluded) {
      const { manager, registrations } = await managerWithRegistration();
      await manager.open({ taskId, files: { 'index.html': '<h1>ok</h1>' } });
      expect(registrations).toEqual([]);
      await manager.close(taskId);
    }
  });
});

function packageJsonFor(dependencies: Record<string, string>): string {
  return JSON.stringify({ name: 'cache-task', version: '1.0.0', dependencies });
}

async function cacheMetadata(baseDir: string, taskId: string): Promise<Record<string, unknown>> {
  const raw = await readFile(
    path.join(baseDir, '.dependency-cache', taskId, 'metadata.json'),
    'utf8'
  );
  const parsed: unknown = JSON.parse(raw);
  return parsed as Record<string, unknown>;
}

describe('workspace dependency cache integration', () => {
  it('adds and removes dependencies incrementally in the existing cache', async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    const recorder = countingInstaller(async (cwd) => {
      await mkdir(path.join(cwd, 'node_modules', 'left-pad'), { recursive: true });
      await writeFile(
        path.join(cwd, 'package-lock.json'),
        `{"lockfileVersion":3,"install":${recorder.calls}}`
      );
      if (recorder.calls === 2) {
        await mkdir(path.join(cwd, 'node_modules', 'axios'), { recursive: true });
      }
      if (recorder.calls >= 3) {
        await rm(path.join(cwd, 'node_modules', 'axios'), { recursive: true, force: true });
      }
    });
    const callbacks = {
      baseDir,
      installer: recorder.installer,
      emitEvent: (event: WorkspaceEvent) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    };
    const cacheDir = path.join(baseDir, '.dependency-cache', 'task_incremental', 'node_modules');
    const exited = () =>
      events.filter((event) => event.type === 'run-exited' && event.kind === 'install');

    const withAxios = packageJsonFor({ 'left-pad': '1.0.0', axios: '1.0.0' });
    const withoutAxios = packageJsonFor({ 'left-pad': '1.0.0' });

    const first = new WorkspaceManager(callbacks);
    await first.open({ taskId: 'task_incremental', files: { 'package.json': withoutAxios } });
    await first.install('task_incremental');
    await vi.waitFor(() => expect(exited()).toHaveLength(1));
    await first.close('task_incremental');
    expect(recorder.calls).toBe(1);

    const second = new WorkspaceManager(callbacks);
    await second.open({ taskId: 'task_incremental', files: { 'package.json': withAxios } });
    await second.install('task_incremental');
    await vi.waitFor(() => expect(exited()).toHaveLength(2));
    await second.close('task_incremental');
    expect(recorder.calls).toBe(2);
    await expect(stat(path.join(cacheDir, 'left-pad'))).resolves.toBeDefined();
    await expect(stat(path.join(cacheDir, 'axios'))).resolves.toBeDefined();

    const third = new WorkspaceManager(callbacks);
    await third.open({ taskId: 'task_incremental', files: { 'package.json': withoutAxios } });
    await third.install('task_incremental');
    await vi.waitFor(() => expect(exited()).toHaveLength(3));
    await third.close('task_incremental');
    expect(recorder.calls).toBe(3);
    await expect(stat(path.join(cacheDir, 'left-pad'))).resolves.toBeDefined();
    await expect(stat(path.join(cacheDir, 'axios'))).rejects.toThrow();
  });

  it('reconciles when either package.json or the lockfile changes', async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    const recorder = countingInstaller(async (cwd) => {
      await writeFile(path.join(cwd, 'package-lock.json'), `{"install":${recorder.calls}}`);
    });
    const manager = new WorkspaceManager({
      baseDir,
      installer: recorder.installer,
      emitEvent: (event) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'task_reconcile';
    const exited = () =>
      events.filter((event) => event.type === 'run-exited' && event.kind === 'install');
    await manager.open({ taskId, files: { 'package.json': packageJsonFor({}) } });

    await manager.install(taskId);
    await vi.waitFor(() => expect(exited()).toHaveLength(1));
    await manager.install(taskId);
    await vi.waitFor(() => expect(exited()).toHaveLength(2));
    expect(recorder.calls).toBe(1); // unchanged definitions skip npm

    await manager.sync(taskId, { 'package.json': packageJsonFor({ axios: '1.0.0' }) });
    await manager.install(taskId);
    await vi.waitFor(() => expect(exited()).toHaveLength(3));
    expect(recorder.calls).toBe(2);

    await writeFile(path.join(baseDir, taskId, 'package-lock.json'), '{"install":"hand-edited"}');
    await manager.install(taskId);
    await vi.waitFor(() => expect(exited()).toHaveLength(4));
    expect(recorder.calls).toBe(3);
    await manager.close(taskId);
  });

  it('does not mark a cache ready when package.json changes during install', async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const recorder = countingInstaller(async (cwd) => {
      await writeFile(path.join(cwd, 'package-lock.json'), '{"lockfileVersion":3}');
      markStarted();
      await gate;
    });
    const manager = new WorkspaceManager({
      baseDir,
      installer: recorder.installer,
      emitEvent: (event) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'task_install_race';
    const exited = () =>
      events.filter((event) => event.type === 'run-exited' && event.kind === 'install');

    await manager.open({ taskId, files: { 'package.json': packageJsonFor({}) } });
    await manager.install(taskId);
    await started;
    await manager.sync(taskId, { 'package.json': packageJsonFor({ axios: '1.0.0' }) });
    release();
    await vi.waitFor(() => expect(exited()).toHaveLength(1));
    expect(exited()[0]).toMatchObject({ exitCode: 0 });
    expect((await cacheMetadata(baseDir, taskId)).status).toBe('dirty');

    // The next request must run npm again because the completed install no
    // longer describes the manifest on disk.
    await manager.install(taskId);
    await vi.waitFor(() => expect(exited()).toHaveLength(2));
    expect(recorder.calls).toBe(2);
    expect((await cacheMetadata(baseDir, taskId)).status).toBe('ready');
    await manager.close(taskId);
  });

  it('keeps the last successful metadata when an install fails', async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    let fail = false;
    const recorder = countingInstaller(
      async (cwd) => {
        await writeFile(path.join(cwd, 'package-lock.json'), `{"install":${recorder.calls}}`);
      },
      () => (fail ? 1 : 0)
    );
    const callbacks = {
      baseDir,
      installer: recorder.installer,
      emitEvent: (event: WorkspaceEvent) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    };
    const taskId = 'task_failed_install';
    const exited = () =>
      events.filter((event) => event.type === 'run-exited' && event.kind === 'install');
    const original = packageJsonFor({ 'left-pad': '1.0.0' });

    const first = new WorkspaceManager(callbacks);
    await first.open({ taskId, files: { 'package.json': original } });
    await first.install(taskId);
    await vi.waitFor(() => expect(exited()).toHaveLength(1));
    const successful = await cacheMetadata(baseDir, taskId);
    expect(successful.status).toBe('ready');
    await first.sync(taskId, { 'package.json': packageJsonFor({ axios: '1.0.0' }) });
    fail = true;
    await first.install(taskId);
    await vi.waitFor(() => expect(exited()).toHaveLength(2));
    expect(exited()[1]).toMatchObject({ exitCode: 1 });
    const afterFailure = await cacheMetadata(baseDir, taskId);
    expect(afterFailure.status).toBe('dirty');
    expect(afterFailure.packageJsonHash).toBe(successful.packageJsonHash);
    expect(afterFailure.lastInstalledAt).toBe(successful.lastInstalledAt);
    await first.close(taskId);

    // Definitions match the last successful install again, but the cache is dirty.
    fail = false;
    const second = new WorkspaceManager(callbacks);
    await second.open({ taskId, files: { 'package.json': original } });
    await second.install(taskId);
    await vi.waitFor(() => expect(exited()).toHaveLength(3));
    expect(recorder.calls).toBe(3);
    expect((await cacheMetadata(baseDir, taskId)).status).toBe('ready');
    await second.close(taskId);
  });

  it('serializes installs that share one cache', async () => {
    const firstBaseDir = await temporaryRoot();
    const secondBaseDir = await temporaryRoot();
    const sharedCache = new DependencyCacheManager({
      cacheRoot: path.join(firstBaseDir, '.dependency-cache'),
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let active = 0;
    let maxActive = 0;
    let calls = 0;
    const installer: WorkspaceInstaller = () => {
      calls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      let settle!: (result: { exitCode: number }) => void;
      const exit = new Promise<{ exitCode: number }>((resolve) => {
        settle = resolve;
      });
      void gate.then(() => {
        active -= 1;
        settle({ exitCode: 0 });
      });
      return { exit, stop: () => settle({ exitCode: 137 }) };
    };
    const callbacks = (baseDir: string) => ({
      baseDir,
      dependencyCache: sharedCache,
      installer,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const first = new WorkspaceManager(callbacks(firstBaseDir));
    const second = new WorkspaceManager(callbacks(secondBaseDir));
    await first.open({ taskId: 'task_shared', files: { 'package.json': packageJsonFor({}) } });
    await second.open({
      taskId: 'task_shared',
      files: { 'package.json': packageJsonFor({ axios: '1.0.0' }) },
    });

    const firstInstall = first.install('task_shared');
    const secondInstall = second.install('task_shared');
    await vi.waitFor(() => expect(calls).toBe(1));
    expect(active).toBe(1);
    release();
    await Promise.all([firstInstall, secondInstall]);
    await vi.waitFor(() => expect(calls).toBe(2));
    expect(maxActive).toBe(1);
    await first.close('task_shared');
    await second.close('task_shared');
  });

  it('excludes an open workspace from dependency cache cleanup', async () => {
    const baseDir = await temporaryRoot();
    const events: WorkspaceEvent[] = [];
    const manager = new WorkspaceManager({
      baseDir,
      installer: countingInstaller().installer,
      emitEvent: (event) => events.push(event),
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });
    const taskId = 'task_active_cleanup';
    await manager.open({ taskId, files: { 'package.json': packageJsonFor({}) } });
    await manager.install(taskId);
    await vi.waitFor(() =>
      expect(
        events.some(
          (event) => event.type === 'run-exited' && event.kind === 'install' && event.exitCode === 0
        )
      ).toBe(true)
    );

    const cache = manager.getDependencyCache();
    const metadataPath = cache.metadataPathFor(taskId);
    const metadata: unknown = JSON.parse(await readFile(metadataPath, 'utf8'));
    await writeFile(
      metadataPath,
      JSON.stringify({
        ...(metadata as Record<string, unknown>),
        lastUsedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
      })
    );

    expect((await cache.cleanup(() => manager.activeTaskIds())).removed).toBe(0);
    await expect(stat(metadataPath)).resolves.toBeDefined();
    await manager.close(taskId);
    expect((await cache.cleanup()).removed).toBe(1);
    await expect(stat(metadataPath)).rejects.toThrow();
  });

  it('excludes a task that is still opening from dependency cache cleanup', async () => {
    const baseDir = await temporaryRoot();
    const cache = new DependencyCacheManager({
      cacheRoot: path.join(baseDir, '.dependency-cache'),
    });
    const taskId = 'task_opening_cleanup';
    const seedDir = path.join(baseDir, 'seed');
    await mkdir(seedDir, { recursive: true });
    await writeFile(path.join(seedDir, 'package.json'), packageJsonFor({}));
    await cache.beginInstall(taskId);
    await mkdir(cache.nodeModulesDirFor(taskId), { recursive: true });
    await cache.finishInstall(taskId, seedDir);

    const metadataPath = cache.metadataPathFor(taskId);
    const metadata: unknown = JSON.parse(await readFile(metadataPath, 'utf8'));
    await writeFile(
      metadataPath,
      JSON.stringify({
        ...(metadata as Record<string, unknown>),
        lastUsedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
      })
    );

    let releaseRestore!: () => void;
    const restoreGate = new Promise<void>((resolve) => {
      releaseRestore = resolve;
    });
    let markRestoreStarted!: () => void;
    const restoreStarted = new Promise<void>((resolve) => {
      markRestoreStarted = resolve;
    });
    const originalRestore = cache.restore.bind(cache);
    const restore = vi
      .spyOn(cache, 'restore')
      .mockImplementation(async (taskIdValue, root, definitions) => {
        markRestoreStarted();
        await restoreGate;
        return originalRestore(taskIdValue, root, definitions);
      });
    const manager = new WorkspaceManager({
      baseDir,
      dependencyCache: cache,
      emitEvent: () => undefined,
      emitTerminalData: () => undefined,
      emitTerminalExit: () => undefined,
    });

    const opening = manager.open({ taskId, files: { 'package.json': packageJsonFor({}) } });
    try {
      await restoreStarted;
      expect(manager.activeTaskIds().has(taskId)).toBe(true);
      await expect(cache.cleanup(() => manager.activeTaskIds())).resolves.toMatchObject({
        removed: 0,
      });
      await expect(stat(metadataPath)).resolves.toBeDefined();
    } finally {
      releaseRestore();
      await opening;
      restore.mockRestore();
    }
    await manager.close(taskId);
  });
});
