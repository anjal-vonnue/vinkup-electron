import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DAY_MS = 86_400_000;
const now = new Date('2026-11-30T12:00:00.000Z');

const envMock = vi.hoisted(() => ({
  SLACK_NOTIFICATION_RETENTION_MS: 7 * 86_400_000,
  SLACK_NOTIFICATION_CLEANUP_INTERVAL_MS: 86_400_000,
}));
const repoMock = vi.hoisted(() => ({ deleteSentBefore: vi.fn() }));
const cleanup = vi.hoisted(() => vi.fn());

vi.mock('../../config/env', () => ({ env: envMock }));
vi.mock('./slack-notification.repository', () => ({
  SlackNotificationRepository: class {
    deleteSentBefore = repoMock.deleteSentBefore;
  },
}));

import {
  SlackNotificationCleanupService,
  SlackOutboxCleanupScheduler,
} from './slack-notification.cleanup';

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

describe('SlackOutboxCleanupScheduler', () => {
  let infoSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    cleanup.mockReset();
    cleanup.mockResolvedValue(0);
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const service = { cleanupSentNotifications: cleanup };

  it('sweeps immediately on start and then on the configured interval', async () => {
    const scheduler = new SlackOutboxCleanupScheduler(service, 60_000);

    scheduler.start();
    expect(cleanup).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(cleanup).toHaveBeenCalledTimes(2);

    await scheduler.stop();
  });

  it('uses the cleanup interval from the environment by default', async () => {
    envMock.SLACK_NOTIFICATION_CLEANUP_INTERVAL_MS = 2 * DAY_MS;
    const scheduler = new SlackOutboxCleanupScheduler(service);

    scheduler.start();
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(cleanup).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(cleanup).toHaveBeenCalledTimes(2);

    await scheduler.stop();
  });

  it('logs the number of deleted notifications', async () => {
    cleanup.mockResolvedValue(3);
    const scheduler = new SlackOutboxCleanupScheduler(service, 60_000);

    scheduler.start();
    await vi.advanceTimersByTimeAsync(1);

    expect(infoSpy).toHaveBeenCalledWith('[slack] outbox cleanup removed 3 sent notification(s)');
    await scheduler.stop();
  });

  it('logs and survives a failed sweep', async () => {
    const failure = new Error('database unavailable');
    cleanup.mockRejectedValue(failure);
    const scheduler = new SlackOutboxCleanupScheduler(service, 60_000);

    scheduler.start();
    await vi.advanceTimersByTimeAsync(1);

    expect(errorSpy).toHaveBeenCalledWith('[slack] outbox cleanup failed', failure);
    await expect(scheduler.stop()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('does not overlap two sweeps in the same instance', async () => {
    let finishSweep: () => void = () => {};
    cleanup.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          finishSweep = () => resolve(0);
        })
    );
    const scheduler = new SlackOutboxCleanupScheduler(service, 60_000);

    scheduler.start();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(cleanup).toHaveBeenCalledTimes(1);

    finishSweep();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cleanup).toHaveBeenCalledTimes(2);
    finishSweep();
    await vi.advanceTimersByTimeAsync(1);
    await scheduler.stop();
  });

  it('does not restart twice and waits for an in-flight sweep on stop', async () => {
    let finishSweep: () => void = () => {};
    cleanup.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          finishSweep = () => resolve(1);
        })
    );
    const scheduler = new SlackOutboxCleanupScheduler(service, 60_000);

    scheduler.start();
    scheduler.start();
    expect(cleanup).toHaveBeenCalledTimes(1);

    let stopped = false;
    const stopping = scheduler.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped).toBe(false);

    finishSweep();
    await stopping;
    expect(stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
