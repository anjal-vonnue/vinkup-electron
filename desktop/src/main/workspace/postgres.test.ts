import { execFileSync, spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import {
  PostgresUnavailableError,
  assertResettableDatabase,
  baseUrlFor,
  databaseNameFor,
  databasePlanFor,
  dropCheckpointDatabases,
  dropPracticeDatabases,
  isCheckpointWorkspace,
  practiceDatabaseNames,
  requiresPostgres,
  resetPostgresDatabase,
  resolvePostgresEnvironment,
  urlFor,
} from './postgres';

const TEST_TASK_ID = 'it-course-day-01-t-1';
const TEST_DATABASE = databaseNameFor(TEST_TASK_ID);
const TEST_DATABASE_TEST = `${TEST_DATABASE}_test`;
/** Separate from the workspace tests, so the reset suite can run on its own. */
const RESET_TASK_ID = 'it-reset-course-day-01-t-1';
const RESET_DATABASE = databaseNameFor(RESET_TASK_ID);
const RESET_DATABASE_TEST = `${RESET_DATABASE}_test`;

const packageJson = (deps: Record<string, string>) => JSON.stringify({ dependencies: deps });

function maintenanceUrl(): string {
  return urlFor('postgres', baseUrlFor());
}

function psql(sql: string): void {
  execFileSync('psql', [maintenanceUrl(), '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    stdio: 'pipe',
    timeout: 5_000,
  });
}

function postgresAvailable(): boolean {
  try {
    execFileSync('psql', [maintenanceUrl(), '-Atqc', 'select 1'], {
      stdio: 'pipe',
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

function dropTestDatabases(): void {
  try {
    psql(`DROP DATABASE IF EXISTS "${TEST_DATABASE_TEST}"`);
    psql(`DROP DATABASE IF EXISTS "${TEST_DATABASE}"`);
  } catch {
    // Best effort: a leftover database does not fail the suite.
  }
}

function dropResetDatabases(): void {
  try {
    psql(`DROP DATABASE IF EXISTS "${RESET_DATABASE_TEST}"`);
    psql(`DROP DATABASE IF EXISTS "${RESET_DATABASE}"`);
  } catch {
    // Best effort: a leftover database does not fail the suite.
  }
}

function databaseUrl(database: string): string {
  return urlFor(database, baseUrlFor());
}

function query(database: string, sql: string): string {
  return execFileSync('psql', [databaseUrl(database), '-Atqc', sql], {
    encoding: 'utf8',
    timeout: 5_000,
  }).trim();
}

async function waitForActiveConnection(database: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const count = query(
      'postgres',
      `select count(*) from pg_stat_activity where datname = '${database}' and query like '%pg_sleep%'`
    );
    if (count !== '0') return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('psql did not connect in time.');
}

describe('databaseNameFor', () => {
  it('uses one database for a whole course', () => {
    expect(databaseNameFor('prisma-day-01-t-1')).toBe('vinkup_prisma');
    expect(databaseNameFor('prisma-day-08-t-2')).toBe('vinkup_prisma');
  });

  it('sanitizes ids and fits PostgreSQL name limits', () => {
    expect(databaseNameFor('Some-Course-day-01-t-1')).toBe('vinkup_some_course');
    expect(databaseNameFor('a'.repeat(80)).length).toBeLessThanOrEqual(63);
  });
});

describe('databasePlanFor', () => {
  it('gives the whole PostgreSQL course one database', () => {
    expect(databasePlanFor('postgresql-day-01-t-1')).toEqual({
      database: 'support_tickets',
      testDatabase: 'support_tickets_test',
      create: false,
    });
    expect(databasePlanFor('postgresql-day-04-t-2').create).toBe(false);
  });

  it('creates the PostgreSQL databases for day 6, which runs npm test', () => {
    expect(databasePlanFor('postgresql-day-06-t-1')).toEqual({
      database: 'support_tickets',
      testDatabase: 'support_tickets_test',
      create: true,
    });
  });

  it('creates one database per course for Prisma', () => {
    expect(databasePlanFor('prisma-day-01-t-1')).toEqual({
      database: 'vinkup_prisma',
      testDatabase: 'vinkup_prisma_test',
      create: true,
    });
  });
});

describe('checkpoint database cleanup', () => {
  const taskId = 'cp-a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11-q2';

  it('only accepts generated UUID-scoped checkpoint workspace ids', () => {
    expect(isCheckpointWorkspace(taskId)).toBe(true);
    expect(isCheckpointWorkspace('prisma-day-01-t-1')).toBe(false);
    expect(isCheckpointWorkspace('cp-user-data-q2')).toBe(false);
  });

  it('does not drop a custom configured database', async () => {
    vi.stubEnv('VINKUP_DATABASE_URL', 'postgresql://user:password@localhost/shared_db');
    try {
      await expect(dropCheckpointDatabases(taskId, '/nonexistent')).resolves.toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('rejects ids that are not checkpoint workspace ids', async () => {
    await expect(
      dropCheckpointDatabases('prisma-day-01-t-1', process.env.PATH ?? '')
    ).rejects.toThrow(/Invalid checkpoint workspace id/);
  });
});

describe('requiresPostgres', () => {
  it('is true for every PostgreSQL course task', () => {
    expect(requiresPostgres('postgresql-day-01-t-1', { 'schema.sql': 'create table t ();' })).toBe(
      true
    );
  });

  it('is true for the current Prisma starter', () => {
    expect(
      requiresPostgres('prisma-day-01-t-1', {
        'prisma/schema.prisma': 'model Ticket {}',
        'package.json': packageJson({ '@prisma/adapter-pg': '7.10.0' }),
      })
    ).toBe(true);
  });

  it('does not steal tasks saved with the old PGlite helpers', () => {
    expect(
      requiresPostgres('prisma-day-01-t-1', {
        'prisma/schema.prisma': 'model Ticket {}',
        'package.json': packageJson({ 'prisma-pglite': '^3.0.2' }),
      })
    ).toBe(false);
  });

  it('is false for other courses without a Prisma schema', () => {
    expect(requiresPostgres('node-day-01-t-1', { 'index.js': 'console.log(1)' })).toBe(false);
  });
});

describe('connection URLs', () => {
  it('defaults to the local Unix socket with peer authentication', () => {
    const url = baseUrlFor({});
    expect(url.protocol).toBe('postgresql:');
    expect(url.hostname).toBe('localhost');
    expect(url.searchParams.get('host')).toBe('/var/run/postgresql');
    expect(url.password).not.toBe('');
  });

  it('uses VINKUP_DATABASE_URL when it is set', () => {
    const url = baseUrlFor({ VINKUP_DATABASE_URL: 'postgresql://admin:secret@db:5432/course' });
    expect(url.hostname).toBe('db');
    expect(url.port).toBe('5432');
    expect(urlFor('other', url)).toBe('postgresql://admin:secret@db:5432/other');
  });

  it('rejects a malformed override instead of guessing', () => {
    expect(() => baseUrlFor({ VINKUP_DATABASE_URL: 'not a url' })).toThrow(
      PostgresUnavailableError
    );
  });
});

describe('resolvePostgresEnvironment', () => {
  it('reports a missing psql with an actionable message', async () => {
    await expect(resolvePostgresEnvironment(TEST_TASK_ID, '/nonexistent')).rejects.toThrow(
      /PostgreSQL was not found/
    );
  });

  const describePostgres = postgresAvailable() ? describe : describe.skip;

  describePostgres('with a running server', () => {
    it('creates the course and test databases and returns their URLs', async () => {
      dropTestDatabases();
      const environment = await resolvePostgresEnvironment(TEST_TASK_ID, process.env.PATH ?? '');

      expect(environment.database).toBe(TEST_DATABASE);
      expect(environment.testDatabase).toBe(TEST_DATABASE_TEST);
      expect(environment.url).toContain(`/${TEST_DATABASE}?`);
      expect(environment.testUrl).toContain(`/${TEST_DATABASE_TEST}?`);
      expect(environment.serverVersion).toMatch(/^\d+/);

      const existing = execFileSync(
        'psql',
        [
          maintenanceUrl(),
          '-Atqc',
          `select datname from pg_database where datname like 'vinkup_it_course%'`,
        ],
        { encoding: 'utf8', timeout: 5_000 }
      );
      expect(existing).toContain(TEST_DATABASE);
      expect(existing).toContain(TEST_DATABASE_TEST);

      dropTestDatabases();
    });

    it('is safe to call again for an open task', async () => {
      dropTestDatabases();
      const first = await resolvePostgresEnvironment(TEST_TASK_ID, process.env.PATH ?? '');
      const second = await resolvePostgresEnvironment(TEST_TASK_ID, process.env.PATH ?? '');
      expect(second.url).toBe(first.url);
      dropTestDatabases();
    });

    // Uses this suite's own databases, never the real practice ones on the developer's machine.
    it('dropPracticeDatabases removes the databases, and opening a task creates them again', async () => {
      const path = process.env.PATH ?? '';
      await resolvePostgresEnvironment(TEST_TASK_ID, path);

      await expect(dropPracticeDatabases(path, [TEST_DATABASE, TEST_DATABASE_TEST])).resolves.toBe(
        true
      );

      const remaining = execFileSync(
        'psql',
        [
          maintenanceUrl(),
          '-Atqc',
          `select datname from pg_database where datname like 'vinkup_it_course%'`,
        ],
        { encoding: 'utf8', timeout: 5_000 }
      );
      expect(remaining.trim()).toBe('');

      // The same code that creates them brings them back for the next task.
      const again = await resolvePostgresEnvironment(TEST_TASK_ID, path);
      expect(again.database).toBe(TEST_DATABASE);
      dropTestDatabases();
    });
  });
});

describe('practice databases on logout', () => {
  it('names the PostgreSQL and Prisma course databases and their test databases', () => {
    expect(practiceDatabaseNames()).toEqual([
      'support_tickets',
      'support_tickets_test',
      'vinkup_prisma',
      'vinkup_prisma_test',
    ]);
  });

  it('does nothing when PostgreSQL is not installed', async () => {
    await expect(dropPracticeDatabases('/nonexistent')).resolves.toBe(false);
  });

  it('rejects an unsafe database name instead of building SQL with it', async () => {
    if (!postgresAvailable()) return; // the name is only checked once the server answers
    await expect(dropPracticeDatabases(process.env.PATH ?? '', ['bad"; DROP'])).rejects.toThrow(
      /Invalid database name/
    );
  });
});

describe('assertResettableDatabase', () => {
  it('refuses system databases and unsafe names', () => {
    expect(() => assertResettableDatabase('postgres')).toThrow(/system database/);
    expect(() => assertResettableDatabase('template0')).toThrow(/system database/);
    expect(() => assertResettableDatabase('template1')).toThrow(/system database/);
    expect(() => assertResettableDatabase('bad-name')).toThrow(/Invalid database name/);
    expect(() => assertResettableDatabase('a'.repeat(64))).toThrow(/Invalid database name/);
  });
});

describe('resetPostgresDatabase', () => {
  const describePostgres = postgresAvailable() ? describe : describe.skip;

  describePostgres('with a running server', () => {
    it('drops and recreates the course database', async () => {
      dropResetDatabases();
      try {
        const environment = await resolvePostgresEnvironment(RESET_TASK_ID, process.env.PATH ?? '');
        query(RESET_DATABASE, 'create table customers (id int); insert into customers values (1);');

        await resetPostgresDatabase(environment, null, process.env.PATH ?? '');

        expect(query(RESET_DATABASE, "select to_regclass('public.customers') is null")).toBe('t');
      } finally {
        dropResetDatabases();
      }
    });

    it('reapplies setup SQL even though the marker existed before the reset', async () => {
      dropResetDatabases();
      try {
        const environment = await resolvePostgresEnvironment(RESET_TASK_ID, process.env.PATH ?? '');
        const setupSql = 'create table customers (id int); insert into customers values (1);';

        await resetPostgresDatabase(environment, setupSql, process.env.PATH ?? '');
        expect(query(RESET_DATABASE, 'select count(*) from customers')).toBe('1');
        expect(
          query(RESET_DATABASE, "select to_regclass('public.vinkup_checkpoint_setup') is not null")
        ).toBe('t');

        // The previous marker must not make the second reset skip its setup.
        await resetPostgresDatabase(environment, setupSql, process.env.PATH ?? '');
        expect(query(RESET_DATABASE, 'select count(*) from customers')).toBe('1');
      } finally {
        dropResetDatabases();
      }
    });

    it('does not touch another database', async () => {
      dropResetDatabases();
      const sentinel = 'vinkup_it_sentinel';
      try {
        psql(`DROP DATABASE IF EXISTS "${sentinel}"`);
        psql(`CREATE DATABASE "${sentinel}"`);
        query(sentinel, 'create table keep_me (id int); insert into keep_me values (1);');
        const environment = await resolvePostgresEnvironment(RESET_TASK_ID, process.env.PATH ?? '');

        await resetPostgresDatabase(environment, null, process.env.PATH ?? '');

        expect(query(sentinel, 'select count(*) from keep_me')).toBe('1');
      } finally {
        psql(`DROP DATABASE IF EXISTS "${sentinel}"`);
        dropResetDatabases();
      }
    });

    it('drops the database while a client is still connected', async () => {
      dropResetDatabases();
      let psqlProcess: ReturnType<typeof spawn> | null = null;
      try {
        const environment = await resolvePostgresEnvironment(RESET_TASK_ID, process.env.PATH ?? '');
        query(RESET_DATABASE, 'create table customers (id int);');
        psqlProcess = spawn('psql', [databaseUrl(RESET_DATABASE), '-c', 'select pg_sleep(30)'], {
          stdio: 'ignore',
        });
        await waitForActiveConnection(RESET_DATABASE);

        await resetPostgresDatabase(environment, null, process.env.PATH ?? '');

        expect(query(RESET_DATABASE, "select to_regclass('public.customers') is null")).toBe('t');
      } finally {
        psqlProcess?.kill('SIGKILL');
        dropResetDatabases();
      }
    }, 20_000);

    it('reports a setup failure after recreating the database', async () => {
      dropResetDatabases();
      try {
        const environment = await resolvePostgresEnvironment(RESET_TASK_ID, process.env.PATH ?? '');
        await expect(
          resetPostgresDatabase(environment, 'create table broken (', process.env.PATH ?? '')
        ).rejects.toThrow(/setup SQL failed/);

        expect(query(RESET_DATABASE, "select to_regclass('public.broken') is null")).toBe('t');
        expect(
          query(RESET_DATABASE, "select to_regclass('public.vinkup_checkpoint_setup') is null")
        ).toBe('t');
      } finally {
        dropResetDatabases();
      }
    });

    it('reports a missing psql while dropping', async () => {
      dropResetDatabases();
      try {
        const environment = await resolvePostgresEnvironment(RESET_TASK_ID, process.env.PATH ?? '');
        await expect(resetPostgresDatabase(environment, null, '/nonexistent')).rejects.toThrow(
          /PostgreSQL was not found/
        );
      } finally {
        dropResetDatabases();
      }
    });
  });
});
