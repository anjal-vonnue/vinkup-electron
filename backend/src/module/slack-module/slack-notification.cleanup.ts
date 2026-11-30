import { env } from '../../config/env';
import { PeriodicCleanupScheduler } from '../../lib/periodic-cleanup';
import { SlackNotificationRepository } from './slack-notification.repository';

/** Deletes delivered outbox rows once they pass the configured retention window. */
export class SlackNotificationCleanupService {
  constructor(
    private readonly repo = new SlackNotificationRepository(),
    private readonly clock: () => Date = () => new Date(),
    private readonly retentionMs: number = env.SLACK_NOTIFICATION_RETENTION_MS
  ) {}

  async cleanupSentNotifications(now: Date = this.clock()): Promise<number> {
    const sentBefore = new Date(now.getTime() - this.retentionMs);
    const result = await this.repo.deleteSentBefore(sentBefore);
    return result.count;
  }
}

export const slackNotificationCleanupService = new SlackNotificationCleanupService();

/**
 * Owns the periodic outbox sweep only. Retention decisions live in the cleanup
 * service; notification delivery keeps its own worker and retry rules.
 */
export class SlackOutboxCleanupScheduler {
  private readonly scheduler: PeriodicCleanupScheduler;

  constructor(
    cleanup: Pick<
      SlackNotificationCleanupService,
      'cleanupSentNotifications'
    > = slackNotificationCleanupService,
    intervalMs: number = env.SLACK_NOTIFICATION_CLEANUP_INTERVAL_MS
  ) {
    this.scheduler = new PeriodicCleanupScheduler({
      intervalMs,
      sweep: () => cleanup.cleanupSentNotifications(),
      messages: {
        started: '[slack] outbox cleanup started',
        stopped: '[slack] outbox cleanup stopped',
        removed: (deleted) => `[slack] outbox cleanup removed ${deleted} sent notification(s)`,
        failed: '[slack] outbox cleanup failed',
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

export const slackOutboxCleanupScheduler = new SlackOutboxCleanupScheduler();
