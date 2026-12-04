import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CACHE_METADATA_FILE,
  DEFAULT_RETENTION_MS,
  DependencyCacheManager,
  definitionHashes,
  defaultRuntimeVersion,
  linkTypeForPlatform,
  readDependencyDefinitions,
  type CacheMetadata,
} from './dependencyCache';
import { DependencyCacheCleanupScheduler } from './dependencyCacheCleanup';

const temporaryRoots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vinkup-dep-cache-'));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  );
});

function definitions(packageJson: string, lockfile: string) {
  return { packageJson, lockfile };
}

async function seedCache(
  cache: DependencyCacheManager,
  workspace: string,
  taskId: string,
  files = definitions(
    JSON.stringify({ dependencies: { 'left-pad': '1.0.0' } }),
    '{"lockfileVersion":3,"name":"left-pad"}'
  )
): Promise<void> {
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, 'package.json'), files.packageJson);
  await writeFile(path.join(workspace, 'package-lock.json'), files.lockfile);
  await cache.beginInstall(taskId);
  await mkdir(cache.nodeModulesDirFor(taskId), { recursive: true });
  await writeFile(path.join(cache.nodeModulesDirFor(taskId), 'marker.txt'), 'installed');
  await cache.finishInstall(taskId, workspace);
}

async function patchMetadata(
  cache: DependencyCacheManager,
  taskId: string,
  patch: Partial<CacheMetadata>
): Promise<void> {
  const file = cache.metadataPathFor(taskId);
  const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...(parsed as Record<string, unknown>), ...patch }));
}

describe('dependency cache metadata', () => {
  it('hashes dependency definitions deterministically', () => {
    const first = definitionHashes(
      definitions('{"a":"1","b":"2"}', '{"lockfileVersion":3,"packages":{}}')
    );
    const reordered = definitionHashes(
      definitions('{ "b": "2",\n "a": "1" }', '{"packages":{},"lockfileVersion":3}')
    );
    const changed = definitionHashes(
      definitions('{"a":"1","b":"3"}', '{"lockfileVersion":3,"packages":{}}')
    );

    expect(first).toEqual(reordered);
    expect(first.packageJsonHash).not.toBe(changed.packageJsonHash);
    expect(first.packageJsonHash).toMatch(/^[a-f0-9]{64}$/);
    expect(definitionHashes({ packageJson: null, lockfile: null })).toEqual({
      packageJsonHash: null,
      lockfileHash: null,
    });
  });

  it('writes ready metadata only after a successful install and reuses it after recreation', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const files = definitions(
      JSON.stringify({ dependencies: { 'left-pad': '1.0.0' } }),
      '{"lockfileVersion":3}'
    );
    const cache = new DependencyCacheManager({ cacheRoot });
    await seedCache(cache, workspace, 'task_ready', files);

    const metadata = await cache.readMetadata('task_ready');
    expect(metadata).toMatchObject({
      taskId: 'task_ready',
      status: 'ready',
      platform: process.platform,
      architecture: process.arch,
      runtimeVersion: defaultRuntimeVersion(),
      ...definitionHashes(files),
    });
    expect(metadata?.lastInstalledAt).toBeTruthy();
    expect(await readFile(path.join(cacheRoot, 'task_ready', 'package.json'), 'utf8')).toBe(
      files.packageJson
    );

    // A new manager simulates an application restart.
    const restarted = new DependencyCacheManager({ cacheRoot });
    expect(await restarted.isUpToDate('task_ready', files)).toBe(true);
    expect(
      await restarted.isUpToDate(
        'task_ready',
        definitions(JSON.stringify({ dependencies: { axios: '1.0.0' } }), files.lockfile)
      )
    ).toBe(false);
    expect(
      await restarted.isUpToDate(
        'task_ready',
        definitions(files.packageJson, '{"lockfileVersion":3,"changed":true}')
      )
    ).toBe(false);
  });

  it('checks platform, architecture and runtime compatibility', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const cache = new DependencyCacheManager({ cacheRoot, platform: 'linux', architecture: 'x64' });
    await seedCache(cache, workspace, 'task_native');

    const definitionsOnDisk = await readDependencyDefinitions(workspace);
    expect(await cache.isUpToDate('task_native', definitionsOnDisk)).toBe(true);

    const differentOs = new DependencyCacheManager({
      cacheRoot,
      platform: 'win32',
      architecture: 'x64',
    });
    const differentCpu = new DependencyCacheManager({
      cacheRoot,
      platform: 'linux',
      architecture: 'arm64',
    });
    const differentRuntime = new DependencyCacheManager({
      cacheRoot,
      platform: 'linux',
      architecture: 'x64',
      runtimeVersion: 'node-other-abi-999',
    });
    expect(await differentOs.isUpToDate('task_native', definitionsOnDisk)).toBe(false);
    expect(await differentCpu.isUpToDate('task_native', definitionsOnDisk)).toBe(false);
    expect(await differentRuntime.isUpToDate('task_native', definitionsOnDisk)).toBe(false);
  });

  it('does not treat installing, dirty or corrupted metadata as reusable', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const cache = new DependencyCacheManager({ cacheRoot });
    await seedCache(cache, workspace, 'task_state');
    const files = await readDependencyDefinitions(workspace);
    const original = await cache.readMetadata('task_state');

    await cache.beginInstall('task_state');
    expect((await cache.readMetadata('task_state'))?.status).toBe('installing');
    expect(await cache.isUpToDate('task_state', files)).toBe(false);

    await cache.failInstall('task_state');
    const failed = await cache.readMetadata('task_state');
    expect(failed).toMatchObject({
      status: 'dirty',
      packageJsonHash: original?.packageJsonHash,
      lockfileHash: original?.lockfileHash,
      lastInstalledAt: original?.lastInstalledAt,
    });
    expect(await cache.isUpToDate('task_state', files)).toBe(false);

    await writeFile(cache.metadataPathFor('task_state'), '{not json', 'utf8');
    expect(await cache.readMetadata('task_state')).toBeNull();
    expect(await cache.isUpToDate('task_state', files)).toBe(false);
  });

  it('ignores metadata whose task id does not match its cache directory', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const cache = new DependencyCacheManager({ cacheRoot });
    await seedCache(cache, workspace, 'task_copied');
    await patchMetadata(cache, 'task_copied', { taskId: 'task_other' });

    expect(await cache.readMetadata('task_copied')).toBeNull();
    expect(await cache.isUpToDate('task_copied', await readDependencyDefinitions(workspace))).toBe(
      false
    );
  });

  it('leaves the cache dirty when the manifest changes during an install', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const cache = new DependencyCacheManager({ cacheRoot });
    const definition = definitions(
      JSON.stringify({ dependencies: { 'left-pad': '1.0.0' } }),
      '{"lockfileVersion":3}'
    );
    await seedCache(cache, workspace, 'task_manifest_changed', definition);
    await cache.beginInstall('task_manifest_changed');
    await writeFile(
      path.join(workspace, 'package.json'),
      JSON.stringify({ dependencies: { axios: '1.0.0' } })
    );

    await expect(
      cache.finishInstall('task_manifest_changed', workspace, definition.packageJson)
    ).resolves.toBe(false);
    expect(await cache.readMetadata('task_manifest_changed')).toMatchObject({ status: 'dirty' });
  });

  it('removes cached definition files that no longer exist in the workspace', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const cache = new DependencyCacheManager({ cacheRoot });
    await seedCache(cache, workspace, 'task_removed_definitions');
    await rm(path.join(workspace, 'package.json'));
    await rm(path.join(workspace, 'package-lock.json'));

    await cache.beginInstall('task_removed_definitions');
    await expect(cache.finishInstall('task_removed_definitions', workspace)).resolves.toBe(true);
    await expect(
      readFile(path.join(cacheRoot, 'task_removed_definitions', 'package.json'), 'utf8')
    ).rejects.toThrow();
    await expect(
      readFile(path.join(cacheRoot, 'task_removed_definitions', 'package-lock.json'), 'utf8')
    ).rejects.toThrow();
    expect(await cache.readMetadata('task_removed_definitions')).toMatchObject({
      packageJsonHash: null,
      lockfileHash: null,
      status: 'ready',
    });
  });
});

describe('cache linking', () => {
  it('links the cached node_modules and restores the cached lockfile', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const cache = new DependencyCacheManager({ cacheRoot });
    await seedCache(cache, workspace, 'task_link');

    const link = path.join(workspace, 'node_modules');
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await realpath(link)).toBe(await realpath(cache.nodeModulesDirFor('task_link')));
    expect(linkTypeForPlatform('linux')).toBe('dir');
    expect(linkTypeForPlatform('darwin')).toBe('dir');
    expect(linkTypeForPlatform('win32')).toBe('junction');

    // The workspace is rebuilt on reopen, so the lockfile comes from the cache.
    await rm(path.join(workspace, 'package-lock.json'));
    const restored = await cache.restore('task_link', workspace);
    expect(restored).toMatchObject({ linked: true, upToDate: true, reason: 'ready' });
    expect(await readFile(path.join(workspace, 'package-lock.json'), 'utf8')).toContain(
      'lockfileVersion'
    );
  });

  it('does not reuse a ready cache whose node_modules directory is gone', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const cache = new DependencyCacheManager({ cacheRoot });
    await seedCache(cache, workspace, 'task_damaged');
    const files = await readDependencyDefinitions(workspace);

    await rm(cache.nodeModulesDirFor('task_damaged'), { recursive: true, force: true });
    const restored = await cache.restore('task_damaged', workspace, files);
    expect(restored).toMatchObject({ linked: true, upToDate: false, reason: 'changed' });
  });

  it('detaches the link without deleting cached dependencies', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const cache = new DependencyCacheManager({ cacheRoot });
    await seedCache(cache, workspace, 'task_detach');

    await cache.detach('task_detach', workspace);
    expect(await lstat(path.join(workspace, 'node_modules')).catch(() => null)).toBeNull();
    expect(
      await readFile(path.join(cache.nodeModulesDirFor('task_detach'), 'marker.txt'), 'utf8')
    ).toBe('installed');
  });

  it('repairs broken and stale links without touching workspace files', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const other = path.join(root, 'other');
    await mkdir(other, { recursive: true });
    const cache = new DependencyCacheManager({ cacheRoot });
    await seedCache(cache, workspace, 'task_repair');

    const link = path.join(workspace, 'node_modules');
    await rm(link, { recursive: true, force: true });
    await symlink(other, link, 'dir');
    await writeFile(path.join(workspace, 'package.json'), '{"dependencies":{}}');
    await patchMetadata(cache, 'task_repair', {
      packageJsonHash: definitionHashes({
        packageJson: '{"dependencies":{}}',
        lockfile: await readFile(path.join(workspace, 'package-lock.json'), 'utf8'),
      }).packageJsonHash,
    });

    const repaired = await cache.restore('task_repair', workspace);
    expect(repaired.linked).toBe(true);
    expect(await realpath(link)).toBe(await realpath(cache.nodeModulesDirFor('task_repair')));
    expect(await readFile(path.join(workspace, 'package.json'), 'utf8')).toBe(
      '{"dependencies":{}}'
    );
  });

  it('migrates a real node_modules folder into the cache before re-linking', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    const cache = new DependencyCacheManager({ cacheRoot });
    await seedCache(cache, workspace, 'task_migrate');
    const link = path.join(workspace, 'node_modules');

    await rm(link, { recursive: true, force: true });
    await mkdir(path.join(link, 'axios'), { recursive: true });
    await writeFile(path.join(link, 'axios', 'index.js'), 'module.exports = 1;');
    await writeFile(path.join(link, 'marker.txt'), 'from npm');

    expect((await cache.restore('task_migrate', workspace)).linked).toBe(true);
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(
      await readFile(path.join(cache.nodeModulesDirFor('task_migrate'), 'marker.txt'), 'utf8')
    ).toBe('from npm');
    expect(
      await readFile(
        path.join(cache.nodeModulesDirFor('task_migrate'), 'axios', 'index.js'),
        'utf8'
      )
    ).toBe('module.exports = 1;');
  });

  it('keeps workspace data intact when a link cannot be created', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const workspace = path.join(root, 'workspace');
    await mkdir(workspace, { recursive: true });
    await writeFile(path.join(workspace, 'package.json'), '{"dependencies":{}}');
    await writeFile(path.join(workspace, 'node_modules'), 'not a directory');
    const cache = new DependencyCacheManager({ cacheRoot });

    const result = await cache.restore('task_blocked', workspace);
    expect(result).toMatchObject({ linked: false, upToDate: false, reason: 'invalid' });
    expect(await readFile(path.join(workspace, 'node_modules'), 'utf8')).toBe('not a directory');
    expect(await readFile(path.join(workspace, 'package.json'), 'utf8')).toBe(
      '{"dependencies":{}}'
    );
  });

  it('uses junctions on Windows and directory links elsewhere', async () => {
    const root = await temporaryRoot();
    const workspace = path.join(root, 'workspace');
    await mkdir(workspace, { recursive: true });
    // Node treats 'junction' as a directory link on POSIX, so the strategy can
    // be exercised on every CI platform without elevation.
    const cache = new DependencyCacheManager({
      cacheRoot: path.join(root, 'cache'),
      platform: 'win32',
    });
    await seedCache(cache, workspace, 'task_windows');
    expect((await lstat(path.join(workspace, 'node_modules'))).isSymbolicLink()).toBe(true);
    expect((await cache.restore('task_windows', workspace)).linked).toBe(true);
  });
});

describe('cache locking', () => {
  it('serializes work for the same cache and releases the lock on success', async () => {
    const root = await temporaryRoot();
    const cache = new DependencyCacheManager({ cacheRoot: path.join(root, 'cache') });
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = cache.withLock('task_lock', async () => {
      order.push('first-start');
      await gate;
      order.push('first-end');
    });
    const second = cache.withLock('task_lock', () => {
      order.push('second');
      return Promise.resolve();
    });
    expect(cache.isLocked('task_lock')).toBe(true);
    release();
    await Promise.all([first, second]);

    expect(order).toEqual(['first-start', 'first-end', 'second']);
    expect(cache.isLocked('task_lock')).toBe(false);
  });

  it('releases the lock after errors and cancelled requests', async () => {
    const root = await temporaryRoot();
    const cache = new DependencyCacheManager({ cacheRoot: path.join(root, 'cache') });
    await expect(
      cache.withLock('task_error', () => Promise.reject(new Error('install failed')))
    ).rejects.toThrow('install failed');
    expect(cache.isLocked('task_error')).toBe(false);
    await expect(cache.withLock('task_error', () => Promise.resolve(42))).resolves.toBe(42);

    const aborted = new AbortController();
    aborted.abort();
    await expect(
      cache.withLock('task_cancel', () => Promise.resolve(), aborted.signal)
    ).rejects.toThrow(/cancelled/i);
    expect(cache.isLocked('task_cancel')).toBe(false);
    await expect(cache.withLock('task_cancel', () => Promise.resolve('ok'))).resolves.toBe('ok');
  });

  it('does not start a queued install that was cancelled', async () => {
    const root = await temporaryRoot();
    const cache = new DependencyCacheManager({ cacheRoot: path.join(root, 'cache') });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const controller = new AbortController();
    const first = cache.withLock('task_queued', async () => {
      await gate;
    });
    const queued = cache.withLock(
      'task_queued',
      () => Promise.resolve('should not run'),
      controller.signal
    );
    controller.abort();
    release();
    await first;
    await expect(queued).rejects.toThrow(/cancelled/i);
    await expect(cache.withLock('task_queued', () => Promise.resolve('ok'))).resolves.toBe('ok');
  });
});

async function agedCache(
  cacheRoot: string,
  taskId: string,
  ageMs: number,
  size = 1024
): Promise<string> {
  const workspace = path.join(cacheRoot, '..', `workspace-${taskId}`);
  const cache = new DependencyCacheManager({ cacheRoot });
  await seedCache(cache, workspace, taskId);
  await patchMetadata(cache, taskId, {
    lastUsedAt: new Date(Date.now() - ageMs).toISOString(),
  });
  await writeFile(path.join(cache.nodeModulesDirFor(taskId), 'payload.bin'), 'x'.repeat(size));
  return cache.metadataPathFor(taskId);
}

describe('cache cleanup', () => {
  it('retains young caches and removes caches past the retention window', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const young = await agedCache(cacheRoot, 'task_young', 1_000);
    const old = await agedCache(cacheRoot, 'task_old', DEFAULT_RETENTION_MS + 1_000);
    const cache = new DependencyCacheManager({ cacheRoot });

    const report = await cache.cleanup();
    expect(report.removed).toBe(1);
    expect(report.reclaimedBytes).toBeGreaterThan(0);
    await expect(statOrNull(young)).resolves.toMatch(/.+/);
    await expect(statOrNull(old)).resolves.toBeNull();
  });

  it('never deletes caches attached to an active workspace or held by a lock', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const active = await agedCache(cacheRoot, 'task_active', DEFAULT_RETENTION_MS * 2);
    const locked = await agedCache(cacheRoot, 'task_locked', DEFAULT_RETENTION_MS * 2);
    const cache = new DependencyCacheManager({ cacheRoot });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = cache.withLock('task_locked', async () => {
      await gate;
    });
    const report = await cache.cleanup(() => new Set(['task_active']));
    expect(report.removed).toBe(0);
    await expect(statOrNull(active)).resolves.toMatch(/.+/);
    await expect(statOrNull(locked)).resolves.toMatch(/.+/);
    release();
    await holding;
    expect((await cache.cleanup()).removed).toBe(2);
  });

  it('evicts the least-recently-used caches until the total fits the limit', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    await agedCache(cacheRoot, 'task_oldest', 3_000, 4_000);
    await agedCache(cacheRoot, 'task_middle', 2_000, 4_000);
    await agedCache(cacheRoot, 'task_newest', 1_000, 4_000);
    const cache = new DependencyCacheManager({ cacheRoot, maxCacheBytes: 9_000 });

    // All three are younger than the retention window; size pressure alone evicts.
    const report = await cache.cleanup();
    expect(report.removed).toBe(1);
    await expect(
      statOrNull(path.join(cacheRoot, 'task_oldest', CACHE_METADATA_FILE))
    ).resolves.toBeNull();
    await expect(
      statOrNull(path.join(cacheRoot, 'task_newest', CACHE_METADATA_FILE))
    ).resolves.toMatch(/.+/);
  });

  it('tolerates missing metadata and filesystem races', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    await agedCache(cacheRoot, 'task_orphan', 0);
    await rm(path.join(cacheRoot, 'task_orphan', CACHE_METADATA_FILE));
    await mkdir(path.join(cacheRoot, 'task_broken'), { recursive: true });
    await symlink(
      path.join(root, 'missing-target'),
      path.join(cacheRoot, 'task_broken', 'link'),
      'dir'
    );
    const cache = new DependencyCacheManager({ cacheRoot });

    await expect(cache.cleanup()).resolves.toMatchObject({ removed: 2 });
  });
});

describe('dependency cache cleanup scheduler', () => {
  it('sweeps on start, logs reclaimed space and stops cleanly', async () => {
    const root = await temporaryRoot();
    const cacheRoot = path.join(root, 'cache');
    const old = await agedCache(cacheRoot, 'task_scheduler', DEFAULT_RETENTION_MS * 2);
    const cache = new DependencyCacheManager({ cacheRoot });
    const scheduler = new DependencyCacheCleanupScheduler(cache, () => new Set(), 60_000);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      scheduler.start();
      await vi.waitFor(async () => expect(await statOrNull(old)).toBeNull());
      expect(info).toHaveBeenCalledWith(expect.stringContaining('reclaimed'));
    } finally {
      await scheduler.stop();
      info.mockRestore();
    }
  });
});

async function statOrNull(target: string): Promise<string | null> {
  try {
    return (await lstat(target)).isFile() ? target : target;
  } catch {
    return null;
  }
}

describe('platform helpers', () => {
  it('maps Windows to junctions and POSIX to directory symlinks', () => {
    expect(linkTypeForPlatform('win32')).toBe('junction');
    expect(linkTypeForPlatform('linux')).toBe('dir');
    expect(linkTypeForPlatform('darwin')).toBe('dir');
  });
});
