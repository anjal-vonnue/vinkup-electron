import type { CreateLeaveRequestInput, LeaveRequest, ReviewLeaveRequestInput } from '@itp/types';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createLeaveRequest, reviewLeaveRequest, type LeaveReviewerArea } from '../../api/leave';
import type { ApiError } from '../../api/errors';
import { queryKeys } from '../../lib/queryKeys';

type ReviewVariables = {
  requestId: string;
  body: ReviewLeaveRequestInput;
};

/**
 * Adds the new request straight to the cached list. The created row is authoritative,
 * so the list is not re-fetched immediately: a lagging list endpoint would drop it.
 */
export function useCreateLeaveRequest() {
  const queryClient = useQueryClient();
  return useMutation<LeaveRequest, ApiError, CreateLeaveRequestInput>({
    mutationFn: (input) => createLeaveRequest(input),
    onSuccess: (created) => {
      queryClient.setQueryData<LeaveRequest[]>(queryKeys.leave.mine(), (current) => [
        created,
        ...(current ?? []),
      ]);
    },
  });
}

/** Replaces the reviewed row in the reviewer's cache with the server's response. */
export function useReviewLeaveRequest(area: LeaveReviewerArea) {
  const queryClient = useQueryClient();
  return useMutation<LeaveRequest, ApiError, ReviewVariables>({
    mutationFn: ({ requestId, body }) => reviewLeaveRequest(area, requestId, body),
    onSuccess: (updated) => {
      queryClient.setQueryData<LeaveRequest[]>(queryKeys.leave.reviewer(area), (current) =>
        current?.map((request) => (request.id === updated.id ? updated : request))
      );
    },
  });
}
