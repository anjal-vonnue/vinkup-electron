import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from './files';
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
};

export type CleanupReport = {
  removed: number;
  reclaimedBytes: number;
};

const STATUSES: readonly CacheStatus[] = ['empty', 'installing', 'ready', 'dirty'];

/** Node's ABI is what actually decides whether a native module can be reused. */
export function defaultRuntimeVersion(): string {
  const electron = process.versions.electron ? `-electron-${process.versions.electron}` : '';
  return `node-${process.version}-abi-${process.versions.modules}${electron}`;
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
  private readonly runtimeVersion: string;
  private readonly now: () => Date;
  /** One chain per cache: installs for the same task never overlap. */
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly active = new Set<string>();

  constructor(options: DependencyCacheOptions) {
    this.cacheRoot = path.resolve(options.cacheRoot);
    this.platform = options.platform ?? process.platform;
    this.architecture = options.architecture ?? process.arch;
    this.runtimeVersion = options.runtimeVersion ?? defaultRuntimeVersion();
    this.now = options.now ?? (() => new Date());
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
      return isCacheMetadata(parsed) ? parsed : null;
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

  async clearCacheDir(taskId: string): Promise<void> {
    await rm(this.cacheDirFor(taskId), { recursive: true, force: true });
  }
}

function assertTaskIdValue(value: unknown): string {
  if (typeof value !== 'string' || !TASK_ID_PATTERN.test(value)) {
    throw new Error('Invalid task id.');
  }
  return value;
}
