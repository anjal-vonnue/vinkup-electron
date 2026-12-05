import type { DashboardResponse, ReworkTaskSummary, UnreadTaskComment } from '@itp/types';
import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { getDashboard, getReworkTasks, getUnreadTaskComments } from '../../api/dashboard';
import type { ApiError } from '../../api/errors';
import { queryKeys } from '../../lib/queryKeys';

type DashboardQueryOptions<TData> = Omit<
  UseQueryOptions<TData, ApiError, TData>,
  'queryKey' | 'queryFn'
>;

export function useDashboard(options?: DashboardQueryOptions<DashboardResponse>) {
  return useQuery<DashboardResponse, ApiError>({
    queryKey: queryKeys.dashboard.overview(),
    queryFn: getDashboard,
    ...options,
  });
}

export function useReworkTasks(options?: DashboardQueryOptions<ReworkTaskSummary[]>) {
  return useQuery<ReworkTaskSummary[], ApiError>({
    queryKey: queryKeys.dashboard.rework(),
    queryFn: getReworkTasks,
    ...options,
  });
}

export function useUnreadTaskComments(options?: DashboardQueryOptions<UnreadTaskComment[]>) {
  return useQuery<UnreadTaskComment[], ApiError>({
    queryKey: queryKeys.dashboard.unreadComments(),
    queryFn: getUnreadTaskComments,
    ...options,
  });
}
