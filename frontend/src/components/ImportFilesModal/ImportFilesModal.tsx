import { useEffect, useRef, useState, type MouseEvent, type SyntheticEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { DayTask, TaskFile } from '@itp/types';
import { getCourseDays } from '../../api/courses';
import { getDayTasks } from '../../api/days';
import { getTaskCode } from '../../api/tasks';
import { CURRICULUM_COURSES } from '../../constants/courses';
import { ErrorState } from '../Common/ErrorState';
import LoaderOverlay from '../Common/LoadingState';
import styles from './ImportFilesModal.module.css';

type ImportFilesModalProps = {
  open: boolean;
  currentTaskId: string;
  onClose: () => void;
  onImport: (files: TaskFile[], label: string) => void;
};

export default function ImportFilesModal({
  open,
  currentTaskId,
  onClose,
  onImport,
}: ImportFilesModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [selectedCourseId, setSelectedCourseId] = useState(CURRICULUM_COURSES[0]?.id ?? '');
  const [expandedDayId, setExpandedDayId] = useState<string | null>(null);
  const [loadingTaskId, setLoadingTaskId] = useState<string | null>(null);
  const [taskErrorId, setTaskErrorId] = useState<string | null>(null);
  const daysQuery = useQuery({
    queryKey: ['import-files', 'course-days', selectedCourseId],
    queryFn: () => getCourseDays(selectedCourseId),
    enabled: open && Boolean(selectedCourseId),
  });
  const tasksQuery = useQuery({
    queryKey: ['import-files', 'day-tasks', expandedDayId],
    queryFn: () => {
      if (!expandedDayId) throw new Error('A day must be selected to load tasks.');
      return getDayTasks(expandedDayId);
    },
    enabled: open && Boolean(expandedDayId),
  });
  const taskCodeMutation = useMutation({
    mutationFn: getTaskCode,
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  function handleDayClick(dayId: string) {
    if (expandedDayId === dayId) {
      setExpandedDayId(null);
      return;
    }

    setExpandedDayId(dayId);
  }

  async function handleTaskClick(task: DayTask, dayNumber: number) {
    setLoadingTaskId(task.id);
    setTaskErrorId(null);
    try {
      const result = await taskCodeMutation.mutateAsync(task.id);
      const label = `${selectedCourseId}_day${dayNumber}_task${task.sequenceOrder}`;
      onImport(result.files, label);
      onClose();
    } catch {
      setTaskErrorId(task.id);
    } finally {
      setLoadingTaskId(null);
    }
  }

  async function retryDays() {
    await daysQuery.refetch();
  }

  async function retryTasks() {
    await tasksQuery.refetch();
  }

  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === dialogRef.current) onClose();
  }

  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    onClose();
  }

  const days = (daysQuery.data ?? []).filter((day) => day.status !== 'LOCKED');
  const completedTasks = (tasksQuery.data ?? []).filter(
    (task) => task.status === 'completed' && task.id !== currentTaskId
  );

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby="import-files-title"
      onClick={handleBackdropClick}
      onCancel={handleCancel}
    >
      <div className={styles.content}>
        <header className={styles.header}>
          <div>
            <h2 id="import-files-title" className={styles.title}>
              Import files
            </h2>
            <p className={styles.description}>Choose a completed task to copy its saved files.</p>
          </div>
          <button type="button" className={styles.closeButton} onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        <div className={styles.courseTabs} role="tablist" aria-label="Courses">
          {CURRICULUM_COURSES.map((course) => (
            <button
              key={course.id}
              type="button"
              role="tab"
              aria-selected={selectedCourseId === course.id}
              className={selectedCourseId === course.id ? styles.activeTab : styles.tab}
              onClick={() => {
                setSelectedCourseId(course.id);
                setExpandedDayId(null);
              }}
            >
              {course.label}
            </button>
          ))}
        </div>

        <div className={styles.list} role="tabpanel">
          {daysQuery.isLoading ? (
            <LoaderOverlay label="Loading days…" />
          ) : daysQuery.isError ? (
            <ErrorState message="Could not load this course's days." onRetry={retryDays} />
          ) : days.length === 0 ? (
            <p className={styles.emptyState}>No completed tasks yet.</p>
          ) : (
            days.map((day) => {
              const isExpanded = expandedDayId === day.id;

              return (
                <section key={day.id} className={styles.day}>
                  <button
                    type="button"
                    className={styles.dayButton}
                    aria-expanded={isExpanded}
                    onClick={() => handleDayClick(day.id)}
                  >
                    <span>
                      Day {day.dayNumber}: {day.title}
                    </span>
                    <span aria-hidden="true">{isExpanded ? '−' : '+'}</span>
                  </button>

                  {isExpanded && (
                    <div className={styles.taskList}>
                      {tasksQuery.isLoading ? (
                        <LoaderOverlay label="Loading tasks…" />
                      ) : tasksQuery.isError ? (
                        <ErrorState
                          message="Could not load this day's tasks."
                          onRetry={retryTasks}
                        />
                      ) : completedTasks.length === 0 ? (
                        <p className={styles.emptyState}>No completed tasks yet.</p>
                      ) : (
                        completedTasks.map((task) => (
                          <div key={task.id} className={styles.taskRow}>
                            <span>{task.title}</span>
                            {taskErrorId === task.id ? (
                              <ErrorState
                                title="Unable to load files"
                                message=""
                                onRetry={() => void handleTaskClick(task, day.dayNumber)}
                                retryLabel="Retry"
                              />
                            ) : (
                              <button
                                type="button"
                                className={styles.importButton}
                                disabled={loadingTaskId !== null}
                                onClick={() => void handleTaskClick(task, day.dayNumber)}
                              >
                                {loadingTaskId === task.id ? 'Loading…' : 'Import'}
                              </button>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>
      </div>
    </dialog>
  );
}
