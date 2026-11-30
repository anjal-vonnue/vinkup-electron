import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SlackNotificationCleanupService } from '../../module/slack-module/slack-notification.cleanup';
import { db } from './helpers/db';

/** Retention rules are checked against real rows in every outbox status. */
const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

type OutboxStatus = 'PENDING' | 'PROCESSING' | 'SENT' | 'FAILED';

async function seedRow(options: {
  status: OutboxStatus;
  sentAt: Date | null;
  createdAt?: Date;
}): Promise<string> {
  const row = await db.slack_notification_outbox.create({
    data: {
      event_type: 'task.submission',
      channel_id: 'C0123ABCDEF',
      payload: { traineeName: 'Cleanup Trainee' },
      status: options.status,
      sent_at: options.sentAt,
      dedupe_key: `cleanup-test:${randomUUID()}`,
      next_retry_at: daysAgo(10),
      ...(options.createdAt ? { created_at: options.createdAt } : {}),
    },
  });
  return row.id;
}

async function expectRemaining(id: string): Promise<void> {
  await expect(db.slack_notification_outbox.findUnique({ where: { id } })).resolves.not.toBeNull();
}

async function expectRemoved(id: string): Promise<void> {
  await expect(db.slack_notification_outbox.findUnique({ where: { id } })).resolves.toBeNull();
}

const service = new SlackNotificationCleanupService();

beforeEach(async () => {
  await db.slack_notification_outbox.deleteMany();
});

afterEach(async () => {
  await db.slack_notification_outbox.deleteMany();
});

describe('Slack outbox retention (real database)', () => {
  it('deletes SENT rows older than seven days and keeps recent ones', async () => {
    const old = await seedRow({ status: 'SENT', sentAt: daysAgo(8) });
    const recent = await seedRow({ status: 'SENT', sentAt: daysAgo(2) });

    await expect(service.cleanupSentNotifications()).resolves.toBe(1);
    await expectRemoved(old);
    await expectRemaining(recent);
  });

  it('never deletes PENDING, PROCESSING or FAILED rows, even with an old sent_at', async () => {
    const pending = await seedRow({ status: 'PENDING', sentAt: daysAgo(30) });
    const processing = await seedRow({ status: 'PROCESSING', sentAt: daysAgo(30) });
    const failed = await seedRow({ status: 'FAILED', sentAt: daysAgo(30) });
    const sentWithoutTimestamp = await seedRow({ status: 'SENT', sentAt: null });

    await expect(service.cleanupSentNotifications()).resolves.toBe(0);
    await expectRemaining(pending);
    await expectRemaining(processing);
    await expectRemaining(failed);
    await expectRemaining(sentWithoutTimestamp);
  });

  it('uses sent_at rather than created_at as the retention reference', async () => {
    const oldSentAt = await seedRow({
      status: 'SENT',
      sentAt: daysAgo(8),
      createdAt: new Date(),
    });
    const oldCreatedAt = await seedRow({
      status: 'SENT',
      sentAt: daysAgo(1),
      createdAt: daysAgo(30),
    });

    await expect(service.cleanupSentNotifications()).resolves.toBe(1);
    await expectRemoved(oldSentAt);
    await expectRemaining(oldCreatedAt);
  });

  it('respects a configured retention period', async () => {
    const shortRetentionService = new SlackNotificationCleanupService(undefined, undefined, DAY_MS);
    const twoDaysOld = await seedRow({ status: 'SENT', sentAt: daysAgo(2) });

    await expect(shortRetentionService.cleanupSentNotifications()).resolves.toBe(1);
    await expectRemoved(twoDaysOld);
  });

  it('is safe to repeat', async () => {
    await seedRow({ status: 'SENT', sentAt: daysAgo(8) });

    await expect(service.cleanupSentNotifications()).resolves.toBe(1);
    await expect(service.cleanupSentNotifications()).resolves.toBe(0);
  });
});
