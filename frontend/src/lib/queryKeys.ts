import type { AdminAnalyticsQuery } from '@itp/types';
import type { LeaveReviewerArea } from '../api/leave';

type QueryKey = readonly unknown[];

/**
 * Central query-key factory.
 *
 * Every key starts with the role or feature that owns it (`admin`, `manager`,
 * `dashboard`, `courses`, `days`, `leave`). That makes it possible to invalidate
 * a small slice of the cache without touching unrelated data.
 *
 * Rule of thumb:
 * - a list key contains only the resource name: ['admin', 'trainees']
 * - a detail key contains the id: ['admin', 'trainee', traineeId]
 * - a sub-resource appends its name: ['admin', 'trainee', id, 'flags']
 */
export const queryKeys = {
  admin: {
    all: ['admin'] as const,
    trainees: (): QueryKey => [...queryKeys.admin.all, 'trainees'],
    trainee: (traineeId: string): QueryKey => [...queryKeys.admin.all, 'trainee', traineeId],
    flags: (traineeId: string): QueryKey => [...queryKeys.admin.trainee(traineeId), 'flags'],
    feedback: (traineeId: string): QueryKey => [...queryKeys.admin.trainee(traineeId), 'feedback'],
    taskCode: (traineeId: string, taskId: string): QueryKey => [
      ...queryKeys.admin.trainee(traineeId),
      'task',
      taskId,
      'code',
    ],
    analytics: (query: AdminAnalyticsQuery): QueryKey => [
      ...queryKeys.admin.all,
      'analytics',
      query,
    ],
    slackChannel: (): QueryKey => [...queryKeys.admin.all, 'slack-channel'],
  },

  manager: {
    all: ['manager'] as const,
    staff: (): QueryKey => [...queryKeys.manager.all, 'staff'],
    trainees: (): QueryKey => [...queryKeys.manager.all, 'trainees'],
  },

  dashboard: {
    all: ['dashboard'] as const,
    // Keep 'overview' in the key so a prefix match on it never refetches the
    // sibling rework/unread queries by accident.
    overview: (): QueryKey => [...queryKeys.dashboard.all, 'overview'],
    rework: (): QueryKey => [...queryKeys.dashboard.all, 'rework'],
    unreadComments: (): QueryKey => [...queryKeys.dashboard.all, 'unread-comments'],
  },

  courses: {
    all: ['courses'] as const,
    days: (courseId: string): QueryKey => [...queryKeys.courses.all, courseId, 'days'],
  },

  days: {
    all: ['days'] as const,
    detail: (dayId: string): QueryKey => [...queryKeys.days.all, dayId],
    tasks: (dayId: string): QueryKey => [...queryKeys.days.detail(dayId), 'tasks'],
    status: (dayId: string): QueryKey => [...queryKeys.days.detail(dayId), 'status'],
    journal: (dayId: string): QueryKey => [...queryKeys.days.detail(dayId), 'journal'],
    integrity: (dayId: string): QueryKey => [...queryKeys.days.detail(dayId), 'integrity'],
  },

  leave: {
    all: ['leave'] as const,
    mine: (): QueryKey => [...queryKeys.leave.all, 'mine'],
    reviewer: (area: LeaveReviewerArea): QueryKey => [...queryKeys.leave.all, 'reviewer', area],
  },
} as const;
