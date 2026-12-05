import type { DayCurrentStatus, DayIntegrityResponse, DayJournal, DayTask } from '@itp/types';
import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { getDayIntegrity, getDayJournal, getDayStatus, getDayTasks } from '../../api/days';
import type { ApiError } from '../../api/errors';
import { queryKeys } from '../../lib/queryKeys';

type DayQueryOptions<TData> = Omit<UseQueryOptions<TData, ApiError, TData>, 'queryKey' | 'queryFn'>;

export function useDayTasks(dayId: string, enabled: boolean, options?: DayQueryOptions<DayTask[]>) {
  return useQuery<DayTask[], ApiError>({
    queryKey: queryKeys.days.tasks(dayId),
    queryFn: () => getDayTasks(dayId),
    enabled: Boolean(dayId) && enabled,
    ...options,
  });
}

export function useDayStatus(
  dayId: string,
  enabled: boolean,
  options?: DayQueryOptions<DayCurrentStatus>
) {
  return useQuery<DayCurrentStatus, ApiError>({
    queryKey: queryKeys.days.status(dayId),
    queryFn: () => getDayStatus(dayId),
    enabled: Boolean(dayId) && enabled,
    ...options,
  });
}

export function useDayJournal(
  dayId: string,
  enabled: boolean,
  options?: DayQueryOptions<DayJournal>
) {
  return useQuery<DayJournal, ApiError>({
    queryKey: queryKeys.days.journal(dayId),
    queryFn: () => getDayJournal(dayId),
    enabled: Boolean(dayId) && enabled,
    ...options,
  });
}

export function useDayIntegrity(
  dayId: string,
  enabled: boolean,
  options?: DayQueryOptions<DayIntegrityResponse>
) {
  return useQuery<DayIntegrityResponse, ApiError>({
    queryKey: queryKeys.days.integrity(dayId),
    queryFn: () => getDayIntegrity(dayId),
    enabled: Boolean(dayId) && enabled,
    ...options,
  });
}
