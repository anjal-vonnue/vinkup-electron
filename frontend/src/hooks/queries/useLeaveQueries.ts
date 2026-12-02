import type { LeaveRequest } from '@itp/types';
import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import {
  getLeaveRequestsForReviewer,
  getMyLeaveRequests,
  type LeaveReviewerArea,
} from '../../api/leave';
import type { ApiError } from '../../api/errors';
import { queryKeys } from '../../lib/queryKeys';

type LeaveQueryOptions<TData> = Omit<
  UseQueryOptions<TData, ApiError, TData>,
  'queryKey' | 'queryFn'
>;

export function useMyLeaveRequests(options?: LeaveQueryOptions<LeaveRequest[]>) {
  return useQuery<LeaveRequest[], ApiError>({
    queryKey: queryKeys.leave.mine(),
    queryFn: getMyLeaveRequests,
    ...options,
  });
}

export function useReviewerLeaveRequests(
  area: LeaveReviewerArea,
  options?: LeaveQueryOptions<LeaveRequest[]>
) {
  return useQuery<LeaveRequest[], ApiError>({
    queryKey: queryKeys.leave.reviewer(area),
    queryFn: () => getLeaveRequestsForReviewer(area),
    ...options,
  });
}
