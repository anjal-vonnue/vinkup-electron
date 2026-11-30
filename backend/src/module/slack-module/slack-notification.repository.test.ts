import { beforeEach, describe, expect, it, vi } from 'vitest';

const prisma = vi.hoisted(() => ({
  slack_notification_outbox: {
    deleteMany: vi.fn(),
  },
}));

vi.mock('../../lib/prisma', () => ({ prisma }));

import { SlackNotificationRepository } from './slack-notification.repository';

const repository = new SlackNotificationRepository();
const cutoff = new Date('2026-11-23T00:00:00.000Z');

beforeEach(() => {
  prisma.slack_notification_outbox.deleteMany.mockReset();
});

describe('SlackNotificationRepository.deleteSentBefore', () => {
  it('deletes only SENT rows older than the cutoff', async () => {
    prisma.slack_notification_outbox.deleteMany.mockResolvedValue({ count: 2 });

    await expect(repository.deleteSentBefore(cutoff)).resolves.toEqual({ count: 2 });
    expect(prisma.slack_notification_outbox.deleteMany).toHaveBeenCalledWith({
      where: {
        status: 'SENT',
        sent_at: { lt: cutoff },
      },
    });
  });

  it('returns the deleted row count for the scheduler to log', async () => {
    prisma.slack_notification_outbox.deleteMany.mockResolvedValue({ count: 0 });

    await expect(repository.deleteSentBefore(cutoff)).resolves.toEqual({ count: 0 });
  });
});
