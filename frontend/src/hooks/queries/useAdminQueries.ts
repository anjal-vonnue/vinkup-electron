import type {
  AdminFeedbackEntry,
  AdminFlagEvent,
  AdminTaskCode,
  AdminTraineeDetail,
  AdminTraineeSummary,
} from '@itp/types';
import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import {
  getAdminFlags,
  getAdminTaskCode,
  getAdminTrainee,
  getAdminTraineeFeedback,
  getAdminTrainees,
} from '../../api/admin';
import type { ApiError } from '../../api/errors';
import { sortTraineesByName } from '../../lib/adminTrainees';
import { queryKeys } from '../../lib/queryKeys';

type AdminQueryOptions<TData> = Omit<
  UseQueryOptions<TData, ApiError, TData>,
  'queryKey' | 'queryFn'
>;

/** The mentor's trainee list, sorted the same way the page has always shown it. */
export function useAdminTrainees(options?: AdminQueryOptions<AdminTraineeSummary[]>) {
  return useQuery<AdminTraineeSummary[], ApiError>({
    queryKey: queryKeys.admin.trainees(),
    queryFn: getAdminTrainees,
    select: sortTraineesByName,
    ...options,
  });
}

export function useAdminTrainee(
  traineeId: string,
  options?: AdminQueryOptions<AdminTraineeDetail>
) {
  return useQuery<AdminTraineeDetail, ApiError>({
    queryKey: queryKeys.admin.trainee(traineeId),
    queryFn: () => getAdminTrainee(traineeId),
    enabled: Boolean(traineeId),
    ...options,
  });
}

export function useAdminFlags(traineeId: string, options?: AdminQueryOptions<AdminFlagEvent[]>) {
  return useQuery<AdminFlagEvent[], ApiError>({
    queryKey: queryKeys.admin.flags(traineeId),
    queryFn: () => getAdminFlags(traineeId),
    enabled: Boolean(traineeId),
    ...options,
  });
}

export function useAdminFeedback(
  traineeId: string,
  options?: AdminQueryOptions<AdminFeedbackEntry[]>
) {
  return useQuery<AdminFeedbackEntry[], ApiError>({
    queryKey: queryKeys.admin.feedback(traineeId),
    queryFn: () => getAdminTraineeFeedback(traineeId),
    enabled: Boolean(traineeId),
    ...options,
  });
}

export function useAdminTaskCode(
  traineeId: string,
  taskId: string | null,
  options?: AdminQueryOptions<AdminTaskCode>
) {
  return useQuery<AdminTaskCode, ApiError>({
    queryKey: queryKeys.admin.taskCode(traineeId, taskId ?? ''),
    queryFn: () => getAdminTaskCode(traineeId, taskId!),
    enabled: Boolean(traineeId && taskId),
    ...options,
  });
}
