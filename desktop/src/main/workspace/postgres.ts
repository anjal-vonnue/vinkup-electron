import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { courseFromTaskId } from './paths';

const execFileAsync = promisify(execFile);

const PSQL_TIMEOUT_MS = 5_000;
/** Schema and seed SQL can be larger than a version check. */
const SETUP_TIMEOUT_MS = 30_000;
/** Dropping a database can wait for open connections to close. */
const RESET_TIMEOUT_MS = 30_000;
/** Created inside the setup transaction, so a failed setup is retried on the next open. */
const SETUP_MARKER_TABLE = 'public.vinkup_checkpoint_setup';
const MAX_DATABASE_NAME = 63;
const DATABASE_PREFIX = 'vinkup';
/** psql connects to this database to run CREATE DATABASE and to check the server. */
const MAINTENANCE_DATABASE = 'postgres';
/** These are never a course database, so a reset must not target them. */
const RESERVED_DATABASES = new Set(['postgres', 'template0', 'template1']);

export type PostgresEnvironment = {
  /** The course's database, shared by every task in it. */
  database: string;
  /** A separate database for `npm test`, so tests never touch course data. */
  testDatabase: string;
  url: string;
  testUrl: string;
  /** e.g. "16.15". */
  serverVersion: string;
};

/** A setup problem the trainee has to fix. The message is shown in the Result pane. */
export class PostgresUnavailableError extends Error {}

/** psql itself is missing, so this machine never had any practice database. */
export class PostgresNotInstalledError extends PostgresUnavailableError {}

/** The PostgreSQL course always uses the local server, from the workspace terminal. */
const POSTGRES_COURSE = 'postgresql';
/** One database for the whole PostgreSQL course; day 1 creates it with `createdb`. */
const POSTGRES_COURSE_DATABASE = 'support_tickets';
/** Day 6 runs `npm test`, so its databases must exist before the task opens. */
const POSTGRES_COURSE_SETUP_DAY = 'postgresql-day-06';

export type PostgresPlan = {
  database: string;
  testDatabase: string;
  /** Create the databases when missing, before the task starts. */
  create: boolean;
};

/**
 * True when the task needs the machine's PostgreSQL: every PostgreSQL course task, and
 * Prisma tasks. Tasks saved before the Prisma switch still use prisma-pglite and keep
 * their PGlite database.
 */
export function requiresPostgres(taskId: string, files: Record<string, string>): boolean {
  if (courseFromTaskId(taskId) === POSTGRES_COURSE) return true;
  if (!('prisma/schema.prisma' in files)) return false;
  return !dependencyNames(files['package.json']).includes('prisma-pglite');
}

/** `prisma-day-03-t-1` -> `vinkup_prisma`, shared by the whole course. */
export function databaseNameFor(taskId: string): string {
  const sanitized = courseFromTaskId(taskId)
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_');
  return `${DATABASE_PREFIX}_${sanitized}`.slice(0, MAX_DATABASE_NAME);
}

export function databasePlanFor(taskId: string): PostgresPlan {
  if (courseFromTaskId(taskId) === POSTGRES_COURSE) {
    return {
      database: POSTGRES_COURSE_DATABASE,
      testDatabase: `${POSTGRES_COURSE_DATABASE}_test`,
      // Days 1-5 teach createdb: the workspace only sets DATABASE_URL for them.
      create: taskId.startsWith(POSTGRES_COURSE_SETUP_DAY),
    };
  }

  const database = databaseNameFor(taskId);
  return {
    database,
    testDatabase: `${database}_test`.slice(0, MAX_DATABASE_NAME),
    create: true,
  };
}

/** Checkpoint workspaces use a UUID-scoped id and own their generated databases. */
export function isCheckpointWorkspace(taskId: string): boolean {
  return /^cp-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-q\d+$/i.test(taskId);
}

/**
 * Drops only a checkpoint's generated databases. A database selected by
 * VINKUP_DATABASE_URL may be shared or user-managed, so it is never removed.
 * Returns false when that custom database is intentionally retained.
 */
export async function dropCheckpointDatabases(taskId: string, pathValue: string): Promise<boolean> {
  if (!isCheckpointWorkspace(taskId)) throw new Error('Invalid checkpoint workspace id.');

  const base = baseUrlFor();
  const configuredName = base.pathname.replace(/^\//, '');
  if (
    configuredName !== '' &&
    configuredName !== MAINTENANCE_DATABASE &&
    /^[A-Za-z0-9_]+$/.test(configuredName)
  ) {
    return false;
  }

  const plan = databasePlanFor(taskId);
  assertResettableDatabase(plan.testDatabase);
  assertResettableDatabase(plan.database);

  const maintenance = urlFor(MAINTENANCE_DATABASE, base);
  const serverVersion = await verifyServer(maintenance, pathValue);
  for (const database of [plan.testDatabase, plan.database]) {
    await dropDatabase(maintenance, database, serverVersion, pathValue);
  }
  return true;
}

/**
 * The connection URL the task's processes get. Without VINKUP_DATABASE_URL it uses
 * the local server over its Unix socket, where PostgreSQL's peer authentication
 * needs no password; the password in the URL is a placeholder.
 */
export function baseUrlFor(environment: NodeJS.ProcessEnv = process.env): URL {
  const configured = environment.VINKUP_DATABASE_URL?.trim();
  if (configured) {
    try {
      return new URL(configured);
    } catch {
      throw new PostgresUnavailableError(
        'VINKUP_DATABASE_URL is not a valid PostgreSQL connection URL.'
      );
    }
  }

  const user = encodeURIComponent(os.userInfo().username || 'postgres');
  // TCP on Windows: PostgreSQL does not use peer authentication there.
  const socket = process.platform === 'win32' ? '' : '?host=/var/run/postgresql';
  return new URL(`postgresql://${user}:vinkup@localhost/${MAINTENANCE_DATABASE}${socket}`);
}

export function urlFor(database: string, base: URL): string {
  const url = new URL(base.toString());
  url.pathname = `/${database}`;
  return url.toString();
}

/**
 * Resolves the course database, creates it when missing and returns the
 * environment the task's processes need. Throws PostgresUnavailableError with an
 * actionable message when the machine is not ready.
 */
export async function resolvePostgresEnvironment(
  taskId: string,
  pathValue: string
): Promise<PostgresEnvironment> {
  const base = baseUrlFor();
  const configuredName = base.pathname.replace(/^\//, '');
  const useConfiguredName =
    configuredName !== '' &&
    configuredName !== MAINTENANCE_DATABASE &&
    /^[A-Za-z0-9_]+$/.test(configuredName);
  const plan = databasePlanFor(taskId);
  const database = useConfiguredName ? configuredName : plan.database;
  const testDatabase = useConfiguredName
    ? `${database}_test`.slice(0, MAX_DATABASE_NAME)
    : plan.testDatabase;
  const maintenance = urlFor(MAINTENANCE_DATABASE, base);
  const serverVersion = await verifyServer(maintenance, pathValue);
  if (plan.create) {
    await ensureDatabase(maintenance, database, pathValue);
    await ensureDatabase(maintenance, testDatabase, pathValue);
  }

  return {
    database,
    testDatabase,
    url: urlFor(database, base),
    testUrl: urlFor(testDatabase, base),
    serverVersion,
  };
}

/**
 * The databases the practice tasks use: the PostgreSQL course's `support_tickets` and the
 * Prisma course's `vinkup_prisma`, each with its `_test` database. Same names as the tasks get.
 */
export function practiceDatabaseNames(): string[] {
  return ['postgresql-day-01-t-1', 'prisma-day-01-t-1'].flatMap((taskId) => {
    const plan = databasePlanFor(taskId);
    return [plan.database, plan.testDatabase];
  });
}

/**
 * Logout: drops the practice databases, so the next person to sign in starts clean.
 * They come back exactly like on a new machine: `resolvePostgresEnvironment` creates them
 * when a task needs them, and PostgreSQL day 1 has the trainee run `createdb`.
 * A database named in VINKUP_DATABASE_URL is a developer setting and is never dropped.
 * Returns false when psql is not installed (then no practice database can exist).
 */
export async function dropPracticeDatabases(
  pathValue: string,
  databases: string[] = practiceDatabaseNames()
): Promise<boolean> {
  const maintenance = urlFor(MAINTENANCE_DATABASE, baseUrlFor());
  try {
    await verifyServer(maintenance, pathValue);
  } catch (error) {
    if (error instanceof PostgresNotInstalledError) return false;
    throw error; // e.g. the server is stopped: the databases may still exist
  }

  for (const database of databases) {
    if (!/^[A-Za-z0-9_]+$/.test(database)) throw new Error(`Invalid database name "${database}".`);
    // FORCE also ends connections a task left open (PostgreSQL 13+; the app needs 16).
    await runPsql(
      maintenance,
      ['-v', 'ON_ERROR_STOP=1', '-c', `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`],
      pathValue
    );
  }
  return true;
}

async function verifyServer(maintenanceUrl: string, pathValue: string): Promise<string> {
  const { stdout } = await runPsql(
    maintenanceUrl,
    ['-Atqc', "select current_setting('server_version')"],
    pathValue
  );
  const version = stdout.trim();
  if (!version) throw new PostgresUnavailableError('Could not read the PostgreSQL version.');
  return version;
}

async function ensureDatabase(
  maintenanceUrl: string,
  database: string,
  pathValue: string
): Promise<void> {
  if (!/^[A-Za-z0-9_]+$/.test(database)) throw new Error(`Invalid database name "${database}".`);

  const { stdout } = await runPsql(
    maintenanceUrl,
    ['-Atqc', `select 1 from pg_database where datname = '${database}'`],
    pathValue
  );
  if (stdout.trim() === '1') return;

  try {
    await runPsql(
      maintenanceUrl,
      ['-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE "${database}"`],
      pathValue
    );
  } catch (error) {
    // Two tasks opened at once can both try to create it.
    if (!/already exists/i.test(messageOf(error))) throw error;
  }
}

async function runPsql(
  url: string,
  args: string[],
  pathValue: string,
  timeoutMs = PSQL_TIMEOUT_MS
): Promise<{ stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('psql', [url, ...args], {
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      env: { ...process.env, PATH: pathValue },
    });
    return { stdout, stderr };
  } catch (error) {
    throw describeFailure(error);
  }
}

/**
 * Loads a checkpoint question's setup SQL into the machine's database once. The marker table
 * is created in the same transaction, so a setup that fails halfway leaves nothing behind and
 * is retried the next time the workspace opens. A reset passes `force` because it has just
 * recreated the database and must apply the setup again.
 */
export async function applySetupSql(
  url: string,
  sql: string,
  pathValue: string,
  options: { force?: boolean } = {}
): Promise<void> {
  if (!options.force) {
    const marker = await runPsql(
      url,
      ['-Atqc', `select to_regclass('${SETUP_MARKER_TABLE}') is not null`],
      pathValue
    );
    if (marker.stdout.trim() === 't') return;
  }

  await runPsql(
    url,
    [
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `BEGIN;\n${sql}\nCREATE TABLE ${SETUP_MARKER_TABLE} ` +
        '(applied_at timestamptz not null default now());\nCOMMIT;',
    ],
    pathValue,
    SETUP_TIMEOUT_MS
  );
}

/** Refuses names that are not safe to interpolate into a database statement. */
export function assertResettableDatabase(database: string): void {
  if (!/^[A-Za-z0-9_]+$/.test(database) || database.length > MAX_DATABASE_NAME) {
    throw new PostgresUnavailableError(`Invalid database name "${database}".`);
  }
  if (RESERVED_DATABASES.has(database)) {
    throw new PostgresUnavailableError(
      `Refusing to reset the PostgreSQL system database "${database}".`
    );
  }
}

/**
 * Drops and recreates one course database through the maintenance connection, then reapplies
 * its setup SQL. The maintenance connection never points at the database being dropped.
 */
export async function resetPostgresDatabase(
  environment: PostgresEnvironment,
  setupSql: string | null,
  pathValue: string
): Promise<void> {
  const database = environment.database;
  assertResettableDatabase(database);

  const maintenance = urlFor(MAINTENANCE_DATABASE, baseUrlFor());
  try {
    await dropDatabase(maintenance, database, environment.serverVersion, pathValue);
  } catch (error) {
    throw resetFailure(database, 'drop', error);
  }

  try {
    await runPsql(
      maintenance,
      ['-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE "${database}"`],
      pathValue,
      RESET_TIMEOUT_MS
    );
  } catch (error) {
    throw new PostgresUnavailableError(
      `The "${database}" database was dropped but could not be recreated. ` +
        `Reopen the task or run createdb "${database}". ${messageOf(error).trim()}`
    );
  }

  if (setupSql?.trim()) {
    try {
      await applySetupSql(environment.url, setupSql, pathValue, { force: true });
    } catch (error) {
      throw new PostgresUnavailableError(
        `The "${database}" database was recreated, but its setup SQL failed. ` +
          `Reset the database again to retry. ${messageOf(error).trim()}`
      );
    }
  }
}

async function dropDatabase(
  maintenanceUrl: string,
  database: string,
  serverVersion: string,
  pathValue: string
): Promise<void> {
  if (serverSupportsForceDrop(serverVersion)) {
    try {
      await runPsql(
        maintenanceUrl,
        ['-v', 'ON_ERROR_STOP=1', '-c', `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`],
        pathValue,
        RESET_TIMEOUT_MS
      );
      return;
    } catch (error) {
      // PostgreSQL 13+ understands FORCE. A very old server rejects the syntax; fall back.
      if (!/syntax error|unrecognized/i.test(messageOf(error))) throw error;
    }
  }

  // Older servers have no FORCE option: disconnect the task's clients before dropping.
  await runPsql(
    maintenanceUrl,
    [
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity ` +
        `WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
    ],
    pathValue,
    RESET_TIMEOUT_MS
  );
  await runPsql(
    maintenanceUrl,
    ['-v', 'ON_ERROR_STOP=1', '-c', `DROP DATABASE IF EXISTS "${database}"`],
    pathValue,
    RESET_TIMEOUT_MS
  );
}

function serverSupportsForceDrop(serverVersion: string): boolean {
  const major = Number.parseInt(serverVersion.split('.')[0] ?? '', 10);
  return Number.isFinite(major) && major >= 13;
}

function resetFailure(database: string, action: 'drop', error: unknown): PostgresUnavailableError {
  const detail = messageOf(error).replace(/\s+/g, ' ').trim();
  return new PostgresUnavailableError(
    `Could not ${action} the "${database}" database.${detail ? ` ${detail.slice(0, 240)}` : ''}`
  );
}

/** Turns psql's output into a message a trainee can act on. */
function describeFailure(error: unknown): PostgresUnavailableError {
  const record = error as { code?: string; stderr?: string; message?: string };
  if (record.code === 'ENOENT') {
    return new PostgresNotInstalledError(
      'PostgreSQL was not found on this machine. Install PostgreSQL 16 or newer, start it, then reopen the task.'
    );
  }

  const text = `${record.stderr ?? ''} ${record.message ?? ''}`;
  if (
    /could not connect|connection refused|no such file or directory|is the server running/i.test(
      text
    )
  ) {
    return new PostgresUnavailableError(
      'PostgreSQL is installed but its server is not running. Start PostgreSQL, then reopen the task.'
    );
  }
  if (/permission denied to create database|must be superuser/i.test(text)) {
    return new PostgresUnavailableError(
      'Your PostgreSQL user cannot create databases. Run this once in psql, then reopen the task: ' +
        'ALTER ROLE "<your user>" CREATEDB;'
    );
  }
  if (/password authentication failed|no password supplied|authentication failed/i.test(text)) {
    return new PostgresUnavailableError(
      'PostgreSQL rejected the connection. Set VINKUP_DATABASE_URL to a working PostgreSQL URL, then restart the app.'
    );
  }

  const detail = text.replace(/\s+/g, ' ').trim();
  return new PostgresUnavailableError(
    `PostgreSQL could not be used${detail ? `: ${detail.slice(0, 240)}` : '.'}`
  );
}

function messageOf(error: unknown): string {
  const record = error as { stderr?: string; message?: string };
  return `${record.stderr ?? ''} ${record.message ?? ''}`;
}

function dependencyNames(packageJson: string | undefined): string[] {
  if (!packageJson) return [];
  try {
    const parsed = JSON.parse(packageJson) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return [
      ...Object.keys(parsed.dependencies ?? {}),
      ...Object.keys(parsed.devDependencies ?? {}),
    ];
  } catch {
    return [];
  }
}
