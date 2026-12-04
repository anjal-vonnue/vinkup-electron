import { createHash } from 'node:crypto';
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import { workspaceDirectorySize, writeFileAtomic } from './files';
import { TASK_ID_PATTERN } from './paths';

export const DEPENDENCY_CACHE_DIR = 'dependency-cache';
export const CACHE_METADATA_FILE = 'metadata.json';

export const DEFAULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_CACHE_BYTES = 5 * 1024 * 1024 * 1024;
export const DEFAULT_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** `ready` is the only state that may be reused without running npm again. */
export type CacheStatus = 'empty' | 'installing' | 'ready' | 'dirty';

export type CacheMetadata = {
  taskId: string;
  /** null means the task has no such definition file. */
  packageJsonHash: string | null;
  lockfileHash: string | null;
  platform: string;
  architecture: string;
  /** Node ABI (and Electron version, when present) that native modules were built for. */
  runtimeVersion: string;
  lastUsedAt: string;
  /** null until an install has actually completed. */
  lastInstalledAt: string | null;
  status: CacheStatus;
};

/** The two files npm reads to decide what belongs in `node_modules`. */
export type DependencyDefinitions = {
  packageJson: string | null;
  lockfile: string | null;
};

export type DependencyCacheOptions = {
  /** Absolute root, normally `<userData>/dependency-cache`. */
  cacheRoot: string;
  platform?: NodeJS.Platform;
  architecture?: string;
  runtimeVersion?: string;
  now?: () => Date;
  retentionMs?: number;
  maxCacheBytes?: number;
};

export type CleanupReport = {
  removed: number;
  reclaimedBytes: number;
};

/** The workspace only holds a link; this is how the link itself is made. */
export type CacheRestoreResult = {
  linked: boolean;
  upToDate: boolean;
  metadata: CacheMetadata | null;
  reason: 'ready' | 'changed' | 'invalid';
};

const STATUSES: readonly CacheStatus[] = ['empty', 'installing', 'ready', 'dirty'];

/** Node's ABI is what actually decides whether a native module can be reused. */
export function runtimeVersionForNode(nodeVersion: string): string {
  const electron = process.versions.electron ? `-electron-${process.versions.electron}` : '';
  return `node-${nodeVersion}-abi-${process.versions.modules}${electron}`;
}

export function defaultRuntimeVersion(): string {
  return runtimeVersionForNode(process.version);
}

/** Windows junctions need no elevation; POSIX uses a normal directory symlink. */
export function linkTypeForPlatform(platform: NodeJS.Platform): 'junction' | 'dir' {
  return platform === 'win32' ? 'junction' : 'dir';
}

/** Reads the files npm consults, tolerating a task with no package manifest. */
export async function readDependencyDefinitions(
  workspaceRoot: string
): Promise<DependencyDefinitions> {
  const packageJson = await readFile(path.join(workspaceRoot, 'package.json'), 'utf8').catch(
    () => null
  );
  const lockfile = await readFile(path.join(workspaceRoot, 'package-lock.json'), 'utf8').catch(
    () => null
  );
  return { packageJson, lockfile };
}

/**
 * Canonical JSON: key order and whitespace never change a hash, while array order
 * (which npm cares about) is preserved. Unparseable files fall back to raw text so
 * npm is the one that reports the syntax error.
 */
function canonicalize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalize(entry)).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalize(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function hashDefinition(kind: string, content: string): string {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    // npm will report the syntax error; the hash just has to change.
  }
  const body = parsed === null ? content : canonicalize(parsed);
  return createHash('sha256').update(`${kind}\0${body}`).digest('hex');
}

export function definitionHashes(definitions: DependencyDefinitions): {
  packageJsonHash: string | null;
  lockfileHash: string | null;
} {
  return {
    packageJsonHash:
      definitions.packageJson === null
        ? null
        : hashDefinition('package.json', definitions.packageJson),
    lockfileHash:
      definitions.lockfile === null
        ? null
        : hashDefinition('package-lock.json', definitions.lockfile),
  };
}

function isCacheMetadata(value: unknown): value is CacheMetadata {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.taskId === 'string' &&
    TASK_ID_PATTERN.test(record.taskId) &&
    (record.packageJsonHash === null || typeof record.packageJsonHash === 'string') &&
    (record.lockfileHash === null || typeof record.lockfileHash === 'string') &&
    typeof record.platform === 'string' &&
    typeof record.architecture === 'string' &&
    typeof record.runtimeVersion === 'string' &&
    typeof record.lastUsedAt === 'string' &&
    (record.lastInstalledAt === null || typeof record.lastInstalledAt === 'string') &&
    STATUSES.includes(record.status as CacheStatus)
  );
}

const CANCELLED = 'Dependency cache operation was cancelled.';

/**
 * Owns the persistent, per-task npm dependency cache. The temporary workspace
 * only ever contains a link to `nodeModulesDirFor(taskId)`, so closing a task
 * never discards installed packages.
 */
export class DependencyCacheManager {
  private readonly cacheRoot: string;
  private readonly platform: NodeJS.Platform;
  private readonly architecture: string;
  private runtimeVersion: string;
  private readonly now: () => Date;
  private readonly retentionMs: number;
  private readonly maxCacheBytes: number;
  /** One chain per cache: installs for the same task never overlap. */
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly active = new Set<string>();

  constructor(options: DependencyCacheOptions) {
    this.cacheRoot = path.resolve(options.cacheRoot);
    this.platform = options.platform ?? process.platform;
    this.architecture = options.architecture ?? process.arch;
    this.runtimeVersion = options.runtimeVersion ?? defaultRuntimeVersion();
    this.now = options.now ?? (() => new Date());
    this.retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
    this.maxCacheBytes = options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES;
  }

  /** Pins compatibility to the Node that the trainee's npm actually uses. */
  setRuntimeVersion(runtimeVersion: string): void {
    this.runtimeVersion = runtimeVersion;
  }

  cacheDirFor(taskIdValue: unknown): string {
    const taskId = assertTaskIdValue(taskIdValue);
    return path.join(this.cacheRoot, taskId);
  }

  nodeModulesDirFor(taskId: string): string {
    return path.join(this.cacheDirFor(taskId), 'node_modules');
  }

  metadataPathFor(taskId: string): string {
    return path.join(this.cacheDirFor(taskId), CACHE_METADATA_FILE);
  }

  async readMetadata(taskId: string): Promise<CacheMetadata | null> {
    const raw = await readFile(this.metadataPathFor(taskId), 'utf8').catch(() => null);
    if (raw === null) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      // A copied or renamed cache directory must not inherit another task's state.
      return isCacheMetadata(parsed) && parsed.taskId === taskId ? parsed : null;
    } catch {
      return null;
    }
  }

  protected async writeMetadata(taskId: string, metadata: CacheMetadata): Promise<void> {
    await mkdir(this.cacheDirFor(taskId), { recursive: true });
    await writeFileAtomic(this.metadataPathFor(taskId), `${JSON.stringify(metadata, null, 2)}\n`);
  }

  protected metadataForNewCache(taskId: string): CacheMetadata {
    return {
      taskId,
      packageJsonHash: null,
      lockfileHash: null,
      platform: this.platform,
      architecture: this.architecture,
      runtimeVersion: this.runtimeVersion,
      lastUsedAt: this.now().toISOString(),
      lastInstalledAt: null,
      status: 'empty',
    };
  }

  compatible(metadata: CacheMetadata): boolean {
    return (
      metadata.platform === this.platform &&
      metadata.architecture === this.architecture &&
      metadata.runtimeVersion === this.runtimeVersion
    );
  }

  /**
   * Links the cached `node_modules` into a freshly materialized workspace and
   * restores the lockfile npm needs for an offline-friendly reinstall. A cache
   * problem is reported, never allowed to damage the workspace's own files.
   */
  async restore(
    taskIdValue: unknown,
    workspaceRoot: string,
    definitions?: DependencyDefinitions
  ): Promise<CacheRestoreResult> {
    const taskId = assertTaskIdValue(taskIdValue);
    const metadata = await this.readMetadata(taskId);
    let linked = false;
    let reusable = false;
    try {
      // Restore the lockfile first so an open task can match the cached install.
      await this.restoreLockfile(taskId, workspaceRoot);
      const current = definitions ?? (await readDependencyDefinitions(workspaceRoot));
      // Check before linking: ensureLink recreates a missing cached directory,
      // which must not turn a damaged cache back into a reusable one.
      reusable = await this.isUpToDate(taskId, current);
      linked = await this.ensureLink(taskId, workspaceRoot);
    } catch (error) {
      console.warn(`[workspace] Could not restore dependency cache for ${taskId}`, error);
      return { linked: false, upToDate: false, metadata, reason: 'invalid' };
    }

    const upToDate = linked && reusable;
    if (metadata !== null) {
      const touched: CacheMetadata = { ...metadata, lastUsedAt: this.now().toISOString() };
      await this.writeMetadata(taskId, touched).catch((error: unknown) => {
        console.warn(`[workspace] Could not update dependency cache usage for ${taskId}`, error);
      });
    }
    return {
      linked,
      upToDate,
      metadata,
      reason: upToDate ? 'ready' : metadata === null ? 'invalid' : 'changed',
    };
  }

  /** Removes only the workspace link, leaving the cached directory untouched. */
  async detach(taskIdValue: unknown, workspaceRoot: string): Promise<void> {
    assertTaskIdValue(taskIdValue);
    const link = path.join(workspaceRoot, 'node_modules');
    const info = await lstat(link).catch(() => null);
    if (info?.isSymbolicLink()) await unlink(link).catch(() => undefined);
  }

  private async ensureLink(taskId: string, workspaceRoot: string): Promise<boolean> {
    const target = this.nodeModulesDirFor(taskId);
    const link = path.join(workspaceRoot, 'node_modules');
    await mkdir(this.cacheDirFor(taskId), { recursive: true });
    await mkdir(target, { recursive: true });

    const info = await lstat(link).catch(() => null);
    if (info?.isSymbolicLink()) {
      const current = await realpath(link).catch(() => null);
      const expected = await realpath(target).catch(() => path.resolve(target));
      if (current === expected) return true;
      await unlink(link);
    } else if (info?.isDirectory()) {
      // npm (or another tool) replaced the link with a real folder: keep what it
      // installed and move it into the cache before re-linking.
      await moveDirectoryContents(link, target);
      await rm(link, { recursive: true, force: true });
    } else if (info !== null) {
      // A regular file at node_modules is not ours to delete.
      return false;
    }

    await symlink(target, link, linkTypeForPlatform(this.platform));
    return true;
  }

  private async restoreLockfile(taskId: string, workspaceRoot: string): Promise<void> {
    const lockfile = path.join(workspaceRoot, 'package-lock.json');
    if ((await readFile(lockfile, 'utf8').catch(() => null)) !== null) return;
    const cached = await readFile(
      path.join(this.cacheDirFor(taskId), 'package-lock.json'),
      'utf8'
    ).catch(() => null);
    if (cached !== null) await writeFileAtomic(lockfile, cached);
  }

  /** True only for a complete install of exactly these definitions on this runtime. */
  async isUpToDate(taskId: string, definitions: DependencyDefinitions): Promise<boolean> {
    const metadata = await this.readMetadata(taskId);
    if (metadata === null || metadata.status !== 'ready' || !this.compatible(metadata))
      return false;
    const hashes = definitionHashes(definitions);
    if (
      metadata.packageJsonHash !== hashes.packageJsonHash ||
      metadata.lockfileHash !== hashes.lockfileHash
    ) {
      return false;
    }
    try {
      return (await stat(this.nodeModulesDirFor(taskId))).isDirectory();
    } catch {
      return false;
    }
  }

  /**
   * Marks a cache as being written. The last successful hashes stay intact, but
   * an interrupted install can never be mistaken for a reusable one.
   */
  async beginInstall(taskIdValue: unknown): Promise<void> {
    const taskId = assertTaskIdValue(taskIdValue);
    const previous = (await this.readMetadata(taskId)) ?? this.metadataForNewCache(taskId);
    await this.writeMetadata(taskId, {
      ...previous,
      platform: this.platform,
      architecture: this.architecture,
      runtimeVersion: this.runtimeVersion,
      lastUsedAt: this.now().toISOString(),
      status: 'installing',
    });
  }

  /** Keeps the previous successful hashes but requires a reinstall next time. */
  async failInstall(taskIdValue: unknown): Promise<void> {
    const taskId = assertTaskIdValue(taskIdValue);
    const previous = (await this.readMetadata(taskId)) ?? this.metadataForNewCache(taskId);
    await this.writeMetadata(taskId, {
      ...previous,
      lastUsedAt: this.now().toISOString(),
      status: 'dirty',
    });
  }

  /**
   * Runs after npm exits successfully: the definition files it may have just
   * updated are copied into the cache, and only then is metadata marked ready.
   *
   * `expectedPackageJson` is the content npm started with. If the trainee edits
   * the manifest while npm is running, the install no longer describes the
   * files on disk, so the cache is left dirty instead of reusable.
   */
  async finishInstall(
    taskIdValue: unknown,
    workspaceRoot: string,
    expectedPackageJson?: string | null
  ): Promise<boolean> {
    const taskId = assertTaskIdValue(taskIdValue);
    const linked = await this.ensureLink(taskId, workspaceRoot);
    if (!linked) {
      await this.failInstall(taskId);
      return false;
    }

    const definitions = await readDependencyDefinitions(workspaceRoot);
    const hashes = definitionHashes(definitions);
    if (expectedPackageJson !== undefined) {
      const expected = definitionHashes({
        packageJson: expectedPackageJson,
        lockfile: null,
      }).packageJsonHash;
      if (hashes.packageJsonHash !== expected) {
        await this.failInstall(taskId);
        return false;
      }
    }

    const cacheDir = this.cacheDirFor(taskId);
    if (definitions.packageJson === null) {
      await rm(path.join(cacheDir, 'package.json'), { force: true });
    } else {
      await writeFileAtomic(path.join(cacheDir, 'package.json'), definitions.packageJson);
    }
    if (definitions.lockfile === null) {
      await rm(path.join(cacheDir, 'package-lock.json'), { force: true });
    } else {
      await writeFileAtomic(path.join(cacheDir, 'package-lock.json'), definitions.lockfile);
    }
    const now = this.now().toISOString();
    await this.writeMetadata(taskId, {
      ...this.metadataForNewCache(taskId),
      ...hashes,
      lastUsedAt: now,
      lastInstalledAt: now,
      status: 'ready',
    });
    return true;
  }

  /** Takes a per-cache lock. Always released, including on error or abort. */
  async withLock<T>(
    taskIdValue: unknown,
    work: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const taskId = assertTaskIdValue(taskIdValue);
    if (signal?.aborted) throw new Error(CANCELLED);

    const previous = this.locks.get(taskId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        if (signal?.aborted) throw new Error(CANCELLED);
        this.active.add(taskId);
        try {
          return await work();
        } finally {
          this.active.delete(taskId);
        }
      });
    const settled = next.catch(() => undefined);
    this.locks.set(taskId, settled);
    void settled.then(() => {
      if (this.locks.get(taskId) === settled) this.locks.delete(taskId);
    });
    return next;
  }

  isLocked(taskId: string): boolean {
    return this.active.has(taskId) || this.locks.has(taskId);
  }

  /**
   * Removes inactive caches older than the retention window, then evicts the
   * least-recently-used ones until the total fits the size limit. Active
   * workspaces and locked caches are never touched.
   */
  async cleanup(isActive: () => Set<string> = () => new Set()): Promise<CleanupReport> {
    const entries = await readdir(this.cacheRoot, { withFileTypes: true }).catch(() => []);
    const candidates: Array<{
      taskId: string;
      dir: string;
      size: number;
      lastUsedAt: number | null;
    }> = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || !TASK_ID_PATTERN.test(entry.name)) continue;
      const metadata = await this.readMetadata(entry.name);
      const timestamp = metadata === null ? null : Date.parse(metadata.lastUsedAt);
      candidates.push({
        taskId: entry.name,
        dir: path.join(this.cacheRoot, entry.name),
        size: await workspaceDirectorySize(path.join(this.cacheRoot, entry.name)),
        lastUsedAt: timestamp !== null && Number.isFinite(timestamp) ? timestamp : null,
      });
    }

    const now = this.now().getTime();
    const removed = new Set<string>();
    let reclaimedBytes = 0;
    let total = candidates.reduce((sum, entry) => sum + entry.size, 0);

    const remove = async (candidate: (typeof candidates)[number]): Promise<void> => {
      if (removed.has(candidate.taskId)) return;
      if (isActive().has(candidate.taskId) || this.isLocked(candidate.taskId)) return;
      try {
        await rm(candidate.dir, { recursive: true, force: true });
      } catch (error) {
        console.warn(`[workspace] Could not remove dependency cache ${candidate.taskId}`, error);
        return;
      }
      removed.add(candidate.taskId);
      total -= candidate.size;
      reclaimedBytes += candidate.size;
    };

    for (const candidate of candidates) {
      if (candidate.lastUsedAt === null || now - candidate.lastUsedAt >= this.retentionMs) {
        await remove(candidate);
      }
    }

    if (total > this.maxCacheBytes) {
      const remaining = candidates
        .filter((candidate) => !removed.has(candidate.taskId))
        .sort((left, right) => (left.lastUsedAt ?? 0) - (right.lastUsedAt ?? 0));
      for (const candidate of remaining) {
        if (total <= this.maxCacheBytes) break;
        await remove(candidate);
      }
    }

    return { removed: removed.size, reclaimedBytes };
  }

  async clearCacheDir(taskId: string): Promise<void> {
    await rm(this.cacheDirFor(taskId), { recursive: true, force: true });
  }
}

async function moveDirectoryContents(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source)) {
    const from = path.join(source, entry);
    const to = path.join(destination, entry);
    await rm(to, { recursive: true, force: true });
    await rename(from, to);
  }
}

function assertTaskIdValue(value: unknown): string {
  if (typeof value !== 'string' || !TASK_ID_PATTERN.test(value)) {
    throw new Error('Invalid task id.');
  }
  return value;
}
