import { act, renderHook } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LeaveRequest } from '@itp/types';
import { createLeaveRequest, reviewLeaveRequest } from '../../api/leave';
import { queryKeys } from '../../lib/queryKeys';
import { createTestQueryClient } from '../../test/renderWithQueryClient';
import { useCreateLeaveRequest, useReviewLeaveRequest } from './useLeaveMutations';

vi.mock('../../api/leave', () => ({
  createLeaveRequest: vi.fn(),
  reviewLeaveRequest: vi.fn(),
}));

const base: LeaveRequest = {
  id: 'request-1',
  traineeId: 'trainee-1',
  traineeName: 'Test Trainee',
  assignedMentor: { id: 'mentor-1', name: 'Test Mentor' },
  subject: 'Conference',
  reason: 'Attending a conference.',
  status: 'REJECTED',
  submittedAt: '2026-11-21T10:00:00.000Z',
  reviewerId: 'mentor-1',
  reviewerName: 'Test Mentor',
  reviewerRole: 'MENTOR',
  feedback: 'Please request earlier next time.',
  reviewedAt: '2026-11-21T12:00:00.000Z',
  reviews: [],
  createdAt: '2026-11-21T10:00:00.000Z',
  updatedAt: '2026-11-21T12:00:00.000Z',
};

const created: LeaveRequest = {
  ...base,
  id: 'request-2',
  subject: 'Medical appointment',
  status: 'PENDING',
  reviewerId: null,
  reviewerName: null,
  reviewerRole: null,
  feedback: null,
  reviewedAt: null,
};

const approved: LeaveRequest = {
  ...base,
  status: 'APPROVED',
  feedback: null,
  reviewedAt: '2026-11-21T13:00:00.000Z',
};

function setup() {
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('leave request mutations', () => {
  it('adds a created request to the cached list', async () => {
    vi.mocked(createLeaveRequest).mockResolvedValue(created);
    const { queryClient, wrapper } = setup();
    queryClient.setQueryData(queryKeys.leave.mine(), [base]);

    const { result } = renderHook(() => useCreateLeaveRequest(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        subject: created.subject,
        reason: created.reason,
      });
    });

    expect(createLeaveRequest).toHaveBeenCalledWith({
      subject: created.subject,
      reason: created.reason,
    });
    expect(queryClient.getQueryData(queryKeys.leave.mine())).toEqual([created, base]);
  });

  it('replaces the reviewed row and leaves the other rows alone', async () => {
    vi.mocked(reviewLeaveRequest).mockResolvedValue(approved);
    const { queryClient, wrapper } = setup();
    queryClient.setQueryData(queryKeys.leave.reviewer('admin'), [base, created]);

    const { result } = renderHook(() => useReviewLeaveRequest('admin'), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        requestId: base.id,
        body: { decision: 'APPROVED' },
      });
    });

    expect(reviewLeaveRequest).toHaveBeenCalledWith('admin', base.id, {
      decision: 'APPROVED',
    });
    expect(queryClient.getQueryData(queryKeys.leave.reviewer('admin'))).toEqual([
      approved,
      created,
    ]);
  });
});
