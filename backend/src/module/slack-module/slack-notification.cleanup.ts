import { env } from '../../config/env';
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
