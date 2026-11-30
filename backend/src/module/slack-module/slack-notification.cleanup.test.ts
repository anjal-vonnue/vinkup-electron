import { beforeEach, describe, expect, it, vi } from 'vitest';

const DAY_MS = 86_400_000;
const now = new Date('2026-11-30T12:00:00.000Z');

const envMock = vi.hoisted(() => ({
  SLACK_NOTIFICATION_RETENTION_MS: 7 * 86_400_000,
  SLACK_NOTIFICATION_CLEANUP_INTERVAL_MS: 86_400_000,
}));
const repoMock = vi.hoisted(() => ({ deleteSentBefore: vi.fn() }));

vi.mock('../../config/env', () => ({ env: envMock }));
vi.mock('./slack-notification.repository', () => ({
  SlackNotificationRepository: class {
    deleteSentBefore = repoMock.deleteSentBefore;
  },
}));

import { SlackNotificationCleanupService } from './slack-notification.cleanup';

beforeEach(() => {
  envMock.SLACK_NOTIFICATION_RETENTION_MS = 7 * DAY_MS;
  envMock.SLACK_NOTIFICATION_CLEANUP_INTERVAL_MS = DAY_MS;
  repoMock.deleteSentBefore.mockReset();
  repoMock.deleteSentBefore.mockResolvedValue({ count: 1 });
});

describe('SlackNotificationCleanupService', () => {
  it('uses sent_at minus the retention period as the cutoff', async () => {
    const service = new SlackNotificationCleanupService(undefined, () => now);

    await expect(service.cleanupSentNotifications()).resolves.toBe(1);
    expect(repoMock.deleteSentBefore).toHaveBeenCalledWith(new Date(now.getTime() - 7 * DAY_MS));
  });

  it('respects a configured retention period', async () => {
    const service = new SlackNotificationCleanupService(undefined, () => now, 2 * DAY_MS);

    await service.cleanupSentNotifications();

    expect(repoMock.deleteSentBefore).toHaveBeenCalledWith(new Date(now.getTime() - 2 * DAY_MS));
  });

  it('reads the default retention period from the environment', async () => {
    envMock.SLACK_NOTIFICATION_RETENTION_MS = 3 * DAY_MS;
    const service = new SlackNotificationCleanupService(undefined, () => now);

    await service.cleanupSentNotifications();

    expect(repoMock.deleteSentBefore).toHaveBeenCalledWith(new Date(now.getTime() - 3 * DAY_MS));
  });

  it('returns the number of deleted rows reported by the repository', async () => {
    repoMock.deleteSentBefore.mockResolvedValue({ count: 4 });
    const service = new SlackNotificationCleanupService(undefined, () => now, DAY_MS);

    await expect(service.cleanupSentNotifications()).resolves.toBe(4);
  });
});
