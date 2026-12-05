import type { CourseDaysResponse } from '@itp/types';
import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { getCourseDays } from '../../api/courses';
import type { ApiError } from '../../api/errors';
import { queryKeys } from '../../lib/queryKeys';

type CourseDaysOptions = Omit<
  UseQueryOptions<CourseDaysResponse, ApiError, CourseDaysResponse>,
  'queryKey' | 'queryFn'
>;

/**
 * Days of one course. The query key carries the course id, so each track has its
 * own cache entry and revisiting a tab while it is fresh reuses the schedule.
 */
export function useCourseDays(courseId: string, options?: CourseDaysOptions) {
  return useQuery<CourseDaysResponse, ApiError>({
    queryKey: queryKeys.courses.days(courseId),
    queryFn: () => getCourseDays(courseId),
    enabled: Boolean(courseId),
    // The dashboard offers an explicit "Try again" button; do not silently retry
    // the whole schedule before the user asks for it.
    retry: false,
    ...options,
  });
}
