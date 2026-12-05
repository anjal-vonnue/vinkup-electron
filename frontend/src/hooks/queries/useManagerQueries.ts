import type { ManagerStaffMember, ManagerTrainee } from '@itp/types';
import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { getManagerStaff, getManagerTrainees } from '../../api/manager';
import type { ApiError } from '../../api/errors';
import { byName } from '../../lib/managerLists';
import { queryKeys } from '../../lib/queryKeys';

type ManagerQueryOptions<TData> = Omit<
  UseQueryOptions<TData, ApiError, TData>,
  'queryKey' | 'queryFn'
>;

/**
 * Staff and trainees are deliberately separate queries. Creating or updating a
 * trainee must not refetch the staff list, and vice versa.
 */
export function useManagerStaff(options?: ManagerQueryOptions<ManagerStaffMember[]>) {
  return useQuery<ManagerStaffMember[], ApiError>({
    queryKey: queryKeys.manager.staff(),
    queryFn: getManagerStaff,
    select: byName,
    ...options,
  });
}

export function useManagerTrainees(options?: ManagerQueryOptions<ManagerTrainee[]>) {
  return useQuery<ManagerTrainee[], ApiError>({
    queryKey: queryKeys.manager.trainees(),
    queryFn: getManagerTrainees,
    select: byName,
    ...options,
  });
}
