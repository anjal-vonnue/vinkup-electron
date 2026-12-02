import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { DaySummary, UnreadTaskComment } from '@itp/types';
import { CURRICULUM_COURSES } from '../../constants/courses';
import Header from '../../components/Header';
import CurrentLessonCard from '../../components/CurrentLessonCard';
import NotificationsBanner from '../../components/NotificationsBanner';
import type { DashboardNotification } from '../../components/NotificationsBanner';
import TaskFeedbackModal from '../../components/TaskFeedbackModal';
import TrackTabs from '../../components/TrackTabs';
import ScheduleGrid from '../../components/ScheduleGrid';
import StatsRow from '../../components/StatsRow';
import LoaderOverlay from '../../components/Common/LoadingState';
import { ErrorState } from '../../components/Common/ErrorState';
import GreetingBanner from '../../components/GreetingBanner';
import { useAuth } from '../../context/Useauth';
import { useRealtimeEvent, useRealtimeRefresh } from '../../context/useRealtime';
import { useGreeting } from '../../hooks/useGreeting';
import { useCourseDays } from '../../hooks/queries/useCourseQueries';
import {
  useDashboard,
  useReworkTasks,
  useUnreadTaskComments,
} from '../../hooks/queries/useDashboardQueries';
import { queryKeys } from '../../lib/queryKeys';
import styles from './DashboardPage.module.css';
import HelpButton from '../../components/HelpButton';

const DEFAULT_COURSE_ID = 'html';

export default function DashboardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { isVisible: isGreetingVisible } = useGreeting();
  const traineeFirstName = user?.name?.trim().split(/\s+/)[0] || null;

  const dashboardQuery = useDashboard();
  const reworkQuery = useReworkTasks();
  const unreadQuery = useUnreadTaskComments();
  const dashboard = dashboardQuery.data;
  const reworkTasks = reworkQuery.data ?? [];
  const unreadComments = unreadQuery.data ?? [];

  const [feedbackNotification, setFeedbackNotification] = useState<DashboardNotification | null>(
    null
  );

  // The tab the trainee picked. Null means "follow the next day's course", which is
  // how the page opens. Review refreshes never change it, so the open tab stays put.
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const [initialDaysSettled, setInitialDaysSettled] = useState(false);

  const initialCourseId = dashboard?.nextDay?.courseId ?? DEFAULT_COURSE_ID;
  const activeCourseId = selectedCourseId ?? initialCourseId;
  const activeTrack =
    CURRICULUM_COURSES.find((track) => track.id === activeCourseId) ?? CURRICULUM_COURSES[0];

  const daysQuery = useCourseDays(activeTrack.id, { enabled: Boolean(dashboard) });
  const activeDays = daysQuery.data;
  const daysError = daysQuery.error;

  // The page stays on its first loader until the opening course's schedule settles,
  // so the trainee never sees the shell without the day grid.
  const isInitialCourse = activeTrack.id === initialCourseId;
  useEffect(() => {
    if (isInitialCourse && !daysQuery.isPending) setInitialDaysSettled(true);
  }, [isInitialCourse, daysQuery.isPending]);

  // A tab whose load failed is loaded again from here, not by the query: clicking the
  // tab that is already open doesn't change the key, so nothing would refetch it.
  const handleSelectCourse = (courseId: string) => {
    setSelectedCourseId(courseId);
    const state = queryClient.getQueryState(queryKeys.courses.days(courseId));
    if (state?.status === 'error') {
      void queryClient.refetchQueries({ queryKey: queryKeys.courses.days(courseId) });
    }
  };

  const handleRetryDays = (courseId: string) => {
    void queryClient.refetchQueries({ queryKey: queryKeys.courses.days(courseId) });
  };

  const handleRetry = () => {
    void dashboardQuery.refetch();
  };

  /**
   * Re-reads what a review changes: notifications and the dashboard counts.
   * The course schedule is left alone, so the trainee keeps the tab they opened.
   */
  const refreshReviewState = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.overview() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.rework() });
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard.unreadComments() });
  }, [queryClient]);

  // A mentor's decision changes the notification banner while this page stays open.
  useRealtimeEvent((event) => {
    if (event.type !== 'task.reviewed') return;
    refreshReviewState();
  });

  // After a stream reconnect, catch a review that landed while the stream was down.
  useRealtimeRefresh(refreshReviewState);

  const removeUnreadComment = (commentId: string) => {
    queryClient.setQueryData<UnreadTaskComment[]>(
      queryKeys.dashboard.unreadComments(),
      (current) => current?.filter((comment) => comment.id !== commentId)
    );
  };

  const notifications = useMemo(() => {
    const reworkNotifications = reworkTasks.flatMap((task): DashboardNotification[] => {
      const review = task.latestReview;
      if (!review) return [];
      return [
        {
          id: review.id,
          type: 'rework',
          taskId: task.taskId,
          taskTitle: task.taskTitle,
          dayNumber: task.dayNumber,
          courseTitle: task.courseTitle,
          adminId: review.adminId,
          adminName: review.adminName,
          submissionNo: task.submissionCount,
          decision: 'rework',
          feedback: review.feedback,
          reviewedAt: review.reviewedAt,
        },
      ];
    });
    const commentNotifications: DashboardNotification[] = unreadComments.map((comment) => ({
      id: comment.id,
      type: 'comment',
      taskId: comment.taskId,
      taskTitle: comment.taskTitle,
      dayNumber: comment.dayNumber,
      courseTitle: comment.courseTitle,
      adminId: comment.adminId,
      adminName: comment.adminName,
      submissionNo: comment.submissionNo,
      decision: 'approved',
      feedback: comment.feedback,
      reviewedAt: comment.reviewedAt,
    }));

    return [...reworkNotifications, ...commentNotifications].sort(
      (left, right) => new Date(right.reviewedAt).getTime() - new Date(left.reviewedAt).getTime()
    );
  }, [reworkTasks, unreadComments]);

  const isInitialLoading =
    dashboardQuery.isPending ||
    (dashboardQuery.isFetching && !dashboard) ||
    (Boolean(dashboard) && !initialDaysSettled && daysQuery.isPending);

  if (isInitialLoading) {
    return (
      <>
        <Header />
        <div className={styles.loadingRegion}>
          <LoaderOverlay />
        </div>
        <HelpButton />
      </>
    );
  }

  const dashboardError = dashboardQuery.error;
  if (dashboardError && !dashboard) {
    return (
      <ErrorState
        fullPage
        title="Unable to load the dashboard"
        message={dashboardError.message}
        onRetry={handleRetry}
      />
    );
  }

  if (!dashboard) return null;

  const displayedDay = dashboard.nextDay;
  const displayedDayTrackLabel =
    CURRICULUM_COURSES.find((t) => t.id === displayedDay?.courseId)?.label ?? '';
  const completionPercent =
    dashboard.totalDaysOverall > 0
      ? Math.min(
          100,
          Math.max(
            0,
            Math.round((dashboard.totalDaysCompleteOverall / dashboard.totalDaysOverall) * 100)
          )
        )
      : 0;

  // Locked days are ignored. The backend still returns DAY_LOCKED for direct URLs.
  function openDay(day: DaySummary | null | undefined) {
    if (!day || day.status === 'LOCKED') return;
    void navigate(`/days/${day.id}`);
  }

  return (
    <>
      <Header />

      <div className={styles.page}>
        {isGreetingVisible && (
          <GreetingBanner
            name={traineeFirstName}
            completedDays={dashboard.totalDaysCompleteOverall}
            totalDays={dashboard.totalDaysOverall}
            completionPercent={completionPercent}
          />
        )}
        {displayedDay ? (
          <CurrentLessonCard
            courseTitle={displayedDayTrackLabel}
            dayNumber={displayedDay.dayNumber}
            totalDays={displayedDay.courseTotalDays}
            lessonTitle={displayedDay.title}
            description={displayedDay.description}
            onContinue={() => openDay(displayedDay)}
          />
        ) : (
          <p className={styles.status}>You&apos;ve completed every course. Great work!</p>
        )}

        {notifications.length > 0 && (
          <NotificationsBanner
            notifications={notifications}
            onOpenFeedback={(notification) => {
              if (notification.type === 'comment') removeUnreadComment(notification.id);
              setFeedbackNotification(notification);
            }}
            onOpenTask={(notification) => {
              const commentQuery =
                notification.type === 'comment' ? `?commentId=${notification.id}` : '';
              if (notification.type === 'comment') removeUnreadComment(notification.id);
              void navigate(`/tasks/${notification.taskId}${commentQuery}`);
            }}
          />
        )}

        <section className={styles.section}>
          <div className={styles.trackHeader}>
            <p className={styles.sectionLabel}>Curriculum Track</p>
            <p className={styles.overallProgress}>
              {dashboard.totalDaysCompleteOverall} of {dashboard.totalDaysOverall} days complete
              overall
            </p>
          </div>
          <TrackTabs
            tracks={CURRICULUM_COURSES}
            activeTrackId={activeTrack.id}
            onSelect={handleSelectCourse}
            completedTrackIds={dashboard.completedCourseIds}
          />
        </section>

        <section className={styles.section}>
          {activeDays ? (
            <ScheduleGrid
              title={`${activeTrack.label} Module — Schedule`}
              days={activeDays}
              currentDayId={displayedDay?.id ?? null}
              onSelectDay={(dayId) => openDay(activeDays.find((d) => d.id === dayId))}
            />
          ) : daysError ? (
            <ErrorState
              title={`Unable to load the ${activeTrack.label} schedule`}
              message={daysError.message}
              onRetry={() => handleRetryDays(activeTrack.id)}
            />
          ) : (
            <LoaderOverlay label="Loading days..." />
          )}
        </section>

        <div className={styles.divider} />

        <section className={styles.section}>
          <StatsRow
            totalActiveSeconds={dashboard.total.activeSeconds}
            totalCodingSeconds={dashboard.total.codingSeconds}
            latestWpm={dashboard.typing.latest?.wpm ?? null}
          />
        </section>
      </div>
      {feedbackNotification && (
        <TaskFeedbackModal
          isOpen={feedbackNotification !== null}
          onClose={() => setFeedbackNotification(null)}
          taskId={feedbackNotification.taskId}
          taskTitle={feedbackNotification.taskTitle}
          initialReview={feedbackNotification}
          onOpenEditor={() => {
            const commentQuery =
              feedbackNotification.type === 'comment'
                ? `?commentId=${feedbackNotification.id}`
                : '';
            void navigate(`/tasks/${feedbackNotification.taskId}${commentQuery}`);
          }}
        />
      )}
      <HelpButton />
    </>
  );
}
