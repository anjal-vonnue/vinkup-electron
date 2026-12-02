import type { DayCurrentStatus } from '@itp/types';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { completeDay } from '../../api/days';
import type { ApiError } from '../../api/errors';
import { queryKeys } from '../../lib/queryKeys';

type CompleteDayVariables = {
  dayId: string;
  /** Used to refresh the schedule that shows the day's new status. */
  courseId?: string;
};

/**
 * Completing a day changes the day status, the dashboard counters and the course
 * schedule. The response is the new status, so it can be written to the cache.
 */
export function useCompleteDay() {
  const queryClient = useQueryClient();
  return useMutation<DayCurrentStatus, ApiError, CompleteDayVariables>({
    mutationFn: ({ dayId }) => completeDay(dayId),
    onSuccess: (status, { dayId, courseId }) => {
      queryClient.setQueryData(queryKeys.days.status(dayId), status);
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.overview() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.rework() });
      if (courseId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.courses.days(courseId) });
      }
    },
  });
}
