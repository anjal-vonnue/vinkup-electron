import { env } from '../../config/env';
import { PeriodicCleanupScheduler } from '../../lib/periodic-cleanup';
import { desktopAuthService, type DesktopAuthService } from './desktop-auth.service';

type CleanupService = Pick<DesktopAuthService, 'cleanupExpiredTransactions'>;

/**
 * Owns the periodic cleanup sweep only. The expiry rules live in the auth
 * service; request handling never starts a sweep.
 */
export class DesktopTransactionCleanupScheduler {
  private readonly scheduler: PeriodicCleanupScheduler;

  constructor(
    service: CleanupService = desktopAuthService,
    intervalMs: number = env.DESKTOP_TRANSACTION_CLEANUP_INTERVAL_MS
  ) {
    this.scheduler = new PeriodicCleanupScheduler({
      intervalMs,
      sweep: () => service.cleanupExpiredTransactions(),
      messages: {
        started: '[desktop-auth] transaction cleanup started',
        stopped: '[desktop-auth] transaction cleanup stopped',
        removed: (deleted) => `[desktop-auth] removed ${deleted} expired transaction(s)`,
        failed: '[desktop-auth] transaction cleanup failed',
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

export const desktopTransactionCleanupScheduler = new DesktopTransactionCleanupScheduler();
