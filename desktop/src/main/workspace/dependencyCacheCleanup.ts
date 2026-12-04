import { PeriodicCleanupScheduler } from '@itp/types';
import { getDependencyCacheConfig } from '../config';
import type { CleanupReport, DependencyCacheManager } from './dependencyCache';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

/**
 * Owns only the schedule. Retention and LRU rules live in the cache manager,
 * and active workspaces are resolved at sweep time rather than at startup.
 */
export class DependencyCacheCleanupScheduler {
  private readonly scheduler: PeriodicCleanupScheduler;
  private lastReport: CleanupReport = { removed: 0, reclaimedBytes: 0 };

  constructor(
    cache: DependencyCacheManager,
    activeTaskIds: () => Set<string>,
    intervalMs: number = getDependencyCacheConfig().cleanupIntervalMs
  ) {
    this.scheduler = new PeriodicCleanupScheduler({
      intervalMs,
      sweep: async () => {
        this.lastReport = await cache.cleanup(activeTaskIds);
        return this.lastReport.removed;
      },
      messages: {
        started: '[workspace] dependency cache cleanup started',
        stopped: '[workspace] dependency cache cleanup stopped',
        removed: (deleted) =>
          `[workspace] dependency cache cleanup removed ${deleted} cache(s), reclaimed ${formatBytes(
            this.lastReport.reclaimedBytes
          )}`,
        failed: '[workspace] dependency cache cleanup failed',
      },
    });
  }

  start(): void {
    this.scheduler.start();
  }

  stop(): Promise<void> {
    return this.scheduler.stop();
  }
}
