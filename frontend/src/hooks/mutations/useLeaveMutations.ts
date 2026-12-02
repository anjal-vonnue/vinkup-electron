import type { CreateLeaveRequestInput, LeaveRequest, ReviewLeaveRequestInput } from '@itp/types';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createLeaveRequest, reviewLeaveRequest, type LeaveReviewerArea } from '../../api/leave';
import type { ApiError } from '../../api/errors';
import { queryKeys } from '../../lib/queryKeys';

type ReviewVariables = {
  requestId: string;
  body: ReviewLeaveRequestInput;
};

/** Adds the new request straight to the cached list, then revalidates it. */
export function useCreateLeaveRequest() {
  const queryClient = useQueryClient();
  return useMutation<LeaveRequest, ApiError, CreateLeaveRequestInput>({
    mutationFn: createLeaveRequest,
    onSuccess: (created) => {
      queryClient.setQueryData<LeaveRequest[]>(queryKeys.leave.mine(), (current) => [
        created,
        ...(current ?? []),
      ]);
      void queryClient.invalidateQueries({ queryKey: queryKeys.leave.mine() });
    },
  });
}

/** Replaces the reviewed row in the reviewer's cache, then revalidates the list. */
export function useReviewLeaveRequest(area: LeaveReviewerArea) {
  const queryClient = useQueryClient();
  return useMutation<LeaveRequest, ApiError, ReviewVariables>({
    mutationFn: ({ requestId, body }) => reviewLeaveRequest(area, requestId, body),
    onSuccess: (updated) => {
      queryClient.setQueryData<LeaveRequest[]>(queryKeys.leave.reviewer(area), (current) =>
        current?.map((request) => (request.id === updated.id ? updated : request))
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.leave.reviewer(area) });
    },
  });
}
