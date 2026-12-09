import { lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import { Check, Clock, Play, RefreshCw, X } from 'lucide-react';
import type { AdminTaskCode, ReviewStatus, TaskReview } from '@itp/types';
import { approveTask, getAdminTaskReviews, requestRework } from '../../api/admin';
import type { ApiError } from '../../api/errors';
import { TASK_STATUS_LABELS } from '../../lib/adminLabels';
import { formatIstDateTime } from '../../lib/formatDateTime';
import { getWorkspaceApi } from '../../runtimes/local/localWorkspace';
import CollapsibleMarkdown from '../CollapsibleMarkdown/CollapsibleMarkdown';
import LoaderOverlay from '../Common/LoadingState';
import { ErrorState } from '../Common/ErrorState';
import { ToastContext } from '../Toast';
import styles from './AdminCodePanel.module.css';

const MAX_REWORK_MARKDOWN_CHARS = 10000;

function formatDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

const SubmissionBrowser = lazy(() => import('../SubmissionBrowser/SubmissionBrowser'));
const MentorRunWorkspace = lazy(() => import('../MentorRunWorkspace/MentorRunWorkspace'));

type AdminCodePanelProps = {
  traineeId: string;
  taskTitle: string;
  /** The task's day, e.g. "postgresql-day-01"; run metadata only. */
  dayId?: string | null;
  code: AdminTaskCode | null;
  isLoading: boolean;
  error: ApiError | null;
  onRetry: () => void;
  onClose: () => void;
  onReviewSuccess?: (taskId: string, decision: 'approved' | 'rework') => void;
};

export default function AdminCodePanel({
  traineeId,
  taskTitle,
  dayId = null,
  code,
  isLoading,
  error,
  onRetry,
  onClose,
  onReviewSuccess,
}: AdminCodePanelProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const toastContext = useContext(ToastContext);
  const showToast = toastContext?.show ?? (() => {});

  // Optimistic override for the task on screen; a keyed remount handles task changes.
  // It is tied to the attempt it was made on, so a resubmission (new attempt) shows
  // the server's `pending` again instead of the old decision.
  const [reviewOverride, setReviewOverride] = useState<{
    taskId: string;
    submissionCount: number;
    status: ReviewStatus;
  } | null>(null);
  const currentReviewStatus =
    reviewOverride &&
    reviewOverride.taskId === code?.taskId &&
    reviewOverride.submissionCount === code?.submissionCount
      ? reviewOverride.status
      : (code?.reviewStatus ?? null);
  const [isApproving, setIsApproving] = useState(false);
  const [isApproveModalOpen, setIsApproveModalOpen] = useState(false);
  const [approveSuggestion, setApproveSuggestion] = useState('');
  const [isReworkModalOpen, setIsReworkModalOpen] = useState(false);
  const [reworkFeedback, setReworkFeedback] = useState('');
  const [reworkFileName, setReworkFileName] = useState<string | null>(null);
  const [reworkInputError, setReworkInputError] = useState<string | null>(null);
  const [reworkError, setReworkError] = useState<string | null>(null);
  const [isSubmittingRework, setIsSubmittingRework] = useState(false);
  const reworkFileInputRef = useRef<HTMLInputElement>(null);

  // Review history
  const [showHistory, setShowHistory] = useState(false);
  const [historyReviews, setHistoryReviews] = useState<TaskReview[] | null>(null);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [expandedHistoryReviewId, setExpandedHistoryReviewId] = useState<string | null>(null);

  // Move focus to the panel when it opens, so keyboard users land on the code they asked for.
  useEffect(() => {
    headingRef.current?.focus();
    headingRef.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  // Code vs. run: the run view is a disposable copy of the submission and closes on unmount.
  const [view, setView] = useState<'code' | 'run'>('code');
  // A dead Run button in the web build would be misleading, so it only appears where it works.
  const canRun = code !== null && code.files.length > 0 && getWorkspaceApi() !== null;

  const handleApprove = async () => {
    if (!code || isApproving) return;
    setIsApproving(true);
    try {
      await approveTask(traineeId, code.taskId, approveSuggestion.trim());
      setReviewOverride({
        taskId: code.taskId,
        submissionCount: code.submissionCount,
        status: 'approved',
      });
      showToast({ message: 'Task approved successfully', variant: 'success' });
      onReviewSuccess?.(code.taskId, 'approved');
      setIsApproveModalOpen(false);
      setApproveSuggestion('');
      setView('code');
    } catch (err) {
      showToast({
        message: err instanceof Error ? err.message : 'Failed to approve task.',
        variant: 'error',
      });
    } finally {
      setIsApproving(false);
    }
  };

  const handleOpenReworkModal = () => {
    setReworkFeedback('');
    setReworkFileName(null);
    setReworkInputError(null);
    setReworkError(null);
    setIsReworkModalOpen(true);
  };

  const handleReworkFileChange = async (file: File | undefined) => {
    if (!file) return;
    setReworkInputError(null);
    setReworkError(null);
    if (!file.name.toLowerCase().endsWith('.md')) {
      setReworkInputError('Choose a Markdown file with a .md extension.');
      if (reworkFileInputRef.current) reworkFileInputRef.current.value = '';
      return;
    }
    try {
      const contents = await file.text();
      if (contents.length >= MAX_REWORK_MARKDOWN_CHARS) {
        setReworkFeedback('');
        setReworkFileName(null);
        setReworkInputError('Markdown feedback must be under 10,000 characters.');
        if (reworkFileInputRef.current) reworkFileInputRef.current.value = '';
        return;
      }
      setReworkFeedback(contents);
      setReworkFileName(file.name);
      if (!contents.trim()) setReworkInputError('The selected Markdown file is empty.');
    } catch {
      setReworkInputError('Unable to read the selected Markdown file.');
      setReworkFileName(null);
      if (reworkFileInputRef.current) reworkFileInputRef.current.value = '';
    }
  };

  const handleSubmitRework = async () => {
    if (!code || isSubmittingRework) return;
    const feedback = reworkFeedback.trim();
    if (reworkInputError) return;
    if (!feedback) {
      setReworkError('Meaningful feedback is required before requesting rework.');
      return;
    }

    setIsSubmittingRework(true);
    setReworkError(null);
    try {
      await requestRework(traineeId, code.taskId, feedback);
      setReviewOverride({
        taskId: code.taskId,
        submissionCount: code.submissionCount,
        status: 'rework',
      });
      setIsReworkModalOpen(false);
      showToast({ message: 'Rework requested with feedback', variant: 'success' });
      onReviewSuccess?.(code.taskId, 'rework');
      setView('code');
    } catch (err) {
      setReworkError(err instanceof Error ? err.message : 'Failed to submit rework request.');
    } finally {
      setIsSubmittingRework(false);
    }
  };

  const handleToggleHistory = async () => {
    if (showHistory) {
      setShowHistory(false);
      return;
    }

    setShowHistory(true);
    if (historyReviews === null && code) {
      setIsLoadingHistory(true);
      try {
        const reviews = await getAdminTaskReviews(traineeId, code.taskId);
        setHistoryReviews(reviews);
      } catch {
        setHistoryReviews([]);
      } finally {
        setIsLoadingHistory(false);
      }
    }
  };

  const isSubmitted = code?.status === 'completed';
  const isAwaitingReview =
    isSubmitted && currentReviewStatus !== 'approved' && currentReviewStatus !== 'rework';

  return (
    <section className={styles.panel} aria-labelledby="admin-code-heading">
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <h3 id="admin-code-heading" ref={headingRef} tabIndex={-1} className={styles.title}>
            {taskTitle}
          </h3>

          {code && (
            <div className={styles.meta}>
              <div className={styles.metaPrimary}>
                <span className={styles.statusBadge} data-status={code.status}>
                  {TASK_STATUS_LABELS[code.status]}
                </span>
                {code.submissionCount > 0 && (
                  <span className={styles.attemptChip}>Attempt #{code.submissionCount}</span>
                )}
                {code.timeSpentSeconds > 0 && (
                  <span
                    className={styles.timeChip}
                    title="Active time the trainee has spent on this task"
                  >
                    <Clock size={11} aria-hidden="true" />
                    {formatDuration(code.timeSpentSeconds)}
                  </span>
                )}
              </div>
              {(code.codeUpdatedAt || code.lastSubmittedAt) && (
                <div className={styles.metaTimeline}>
                  {code.codeUpdatedAt && <span>Saved {formatIstDateTime(code.codeUpdatedAt)}</span>}
                  {code.lastSubmittedAt && (
                    <span>Submitted {formatIstDateTime(code.lastSubmittedAt)}</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className={styles.headerRight}>
          {code && canRun && (
            <button
              type="button"
              className={
                view === 'run' ? `${styles.runToggle} ${styles.runToggleActive}` : styles.runToggle
              }
              onClick={() => setView((current) => (current === 'run' ? 'code' : 'run'))}
              title={view === 'run' ? 'Back to the submission' : 'Run a copy of the submitted code'}
              aria-pressed={view === 'run'}
            >
              <Play size={14} aria-hidden="true" />
              {view === 'run' ? 'View code' : 'Run'}
            </button>
          )}

          {code && isSubmitted && (
            <div className={styles.reviewActions}>
              <button
                type="button"
                className={styles.historyToggleBtn}
                onClick={() => void handleToggleHistory()}
                title="View review history for this task"
              >
                <Clock size={14} aria-hidden="true" />
                <span>History</span>
              </button>

              {currentReviewStatus === 'approved' && (
                <span className={`${styles.badge} ${styles.badgeApproved}`}>
                  <Check size={14} aria-hidden="true" /> Approved
                </span>
              )}

              {currentReviewStatus === 'rework' && (
                <span className={`${styles.badge} ${styles.badgeRework}`}>
                  <RefreshCw size={13} aria-hidden="true" /> Rework requested
                </span>
              )}

              {isAwaitingReview && (
                <>
                  <button
                    type="button"
                    className={styles.approveBtn}
                    onClick={() => {
                      setApproveSuggestion('');
                      setIsApproveModalOpen(true);
                    }}
                    disabled={isApproving}
                  >
                    <Check size={14} aria-hidden="true" />
                    {isApproving ? 'Approving…' : 'Approve'}
                  </button>

                  <button
                    type="button"
                    className={styles.reworkBtn}
                    onClick={handleOpenReworkModal}
                    disabled={isApproving}
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    Rework
                  </button>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            className={styles.close}
            onClick={onClose}
            aria-label="Close code viewer"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Review History Box */}
      {showHistory && (
        <div className={styles.historyBox}>
          <div className={styles.historyHeader}>
            <span className={styles.historyTitle}>Task Review History</span>
            <button
              type="button"
              className={styles.close}
              style={{ width: 24, height: 24 }}
              onClick={() => setShowHistory(false)}
              aria-label="Close history"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>

          {isLoadingHistory && <p className={styles.meta}>Loading review history…</p>}

          {!isLoadingHistory && (!historyReviews || historyReviews.length === 0) && (
            <p className={styles.meta}>No previous reviews for this task.</p>
          )}

          {!isLoadingHistory && historyReviews && historyReviews.length > 0 && (
            <div className={styles.historyItems}>
              {historyReviews.map((rev) => (
                <div key={rev.id} className={styles.historyItem}>
                  <div className={styles.historyMeta}>
                    <span>
                      <strong>{rev.decision.toUpperCase()}</strong> by {rev.adminName}
                      {rev.submissionNo > 0 ? ` · Attempt #${rev.submissionNo}` : ''}
                    </span>
                    <span>{formatIstDateTime(rev.reviewedAt)}</span>
                  </div>
                  {rev.feedback ? (
                    <CollapsibleMarkdown
                      markdown={rev.feedback}
                      className={styles.historyFeedback}
                      accordionId={rev.id}
                      activeAccordionId={expandedHistoryReviewId}
                      onAccordionChange={setExpandedHistoryReviewId}
                    />
                  ) : (
                    <div className={styles.meta}>No feedback written.</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className={styles.body}>
        {isLoading && <LoaderOverlay label="Loading code…" />}

        {code?.isStarterCode && (
          <p role="note">Starter code: this trainee hasn&rsquo;t saved any work on this task.</p>
        )}

        {code && !code.isStarterCode && code.status === 'in_progress' && (
          <p role="note">
            Draft: the trainee hasn&rsquo;t submitted this task yet. Approve and Rework appear once
            they submit.
          </p>
        )}

        {error && (
          <ErrorState
            title="Unable to load code"
            message={error.message}
            onRetry={error.code === 'NOT_FOUND' ? undefined : onRetry}
          />
        )}

        {code && view === 'run' && (
          <Suspense fallback={<LoaderOverlay label="Opening run view…" />}>
            <MentorRunWorkspace
              code={code}
              traineeId={traineeId}
              dayId={dayId}
              onClose={() => setView('code')}
            />
          </Suspense>
        )}

        {code && view === 'code' && (
          <Suspense fallback={<LoaderOverlay label="Opening viewer…" />}>
            <SubmissionBrowser
              key={code.taskId}
              files={code.files}
              instructionsMarkdown={code.instructionsMarkdown}
              scope={`${traineeId}/${code.taskId}`}
            />
          </Suspense>
        )}
      </div>

      {/* Rework Modal */}
      {isApproveModalOpen && (
        <div
          className={styles.modalBackdrop}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isApproving) {
              setIsApproveModalOpen(false);
            }
          }}
        >
          <div
            className={styles.reworkModal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="approve-dialog-title"
          >
            <h4 id="approve-dialog-title" className={styles.modalTitle}>
              Approve: {taskTitle}
            </h4>
            <p className={styles.modalDesc}>
              Add an optional suggestion for the trainee. They can view it alongside the approved
              task.
            </p>
            <label className={styles.suggestionLabel} htmlFor="approve-suggestion">
              Mentor suggestion <span>(optional)</span>
            </label>
            <textarea
              id="approve-suggestion"
              className={styles.textarea}
              placeholder="Share a useful next step or improvement idea..."
              value={approveSuggestion}
              onChange={(event) => setApproveSuggestion(event.target.value)}
              rows={5}
              autoFocus
            />
            <div className={styles.modalButtons}>
              <button
                type="button"
                className={styles.cancelBtn}
                onClick={() => setIsApproveModalOpen(false)}
                disabled={isApproving}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.submitApproveBtn}
                onClick={() => void handleApprove()}
                disabled={isApproving}
              >
                {isApproving ? 'Approving…' : 'Approve task'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rework Modal */}
      {isReworkModalOpen && (
        <div
          className={styles.modalBackdrop}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isSubmittingRework) {
              setIsReworkModalOpen(false);
            }
          }}
        >
          <div
            className={styles.reworkModal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="rework-dialog-title"
          >
            <h4 id="rework-dialog-title" className={styles.modalTitle}>
              Request Rework: {taskTitle}
            </h4>
            <p className={styles.modalDesc}>
              Provide detailed feedback on what needs to be fixed. The trainee will see this
              feedback and can modify their code to resubmit.
            </p>

            <div className={styles.feedbackSource} role="group" aria-label="Review feedback source">
              <label className={styles.feedbackOption}>
                <input
                  type="radio"
                  name="rework-feedback-source"
                  checked={!reworkFileName}
                  onChange={() => {
                    setReworkFileName(null);
                    setReworkFeedback('');
                    setReworkInputError(null);
                    if (reworkFileInputRef.current) reworkFileInputRef.current.value = '';
                  }}
                />
                Write feedback
              </label>
              <label className={styles.feedbackOption}>
                <input
                  type="radio"
                  name="rework-feedback-source"
                  checked={Boolean(reworkFileName)}
                  onChange={() => reworkFileInputRef.current?.click()}
                />
                Upload Markdown
              </label>
            </div>

            {!reworkFileName ? (
              <textarea
                className={styles.textarea}
                placeholder="e.g. Please fix the HTML tags formatting and add the missing section header..."
                value={reworkFeedback}
                onChange={(e) => {
                  setReworkFeedback(e.target.value);
                  setReworkInputError(null);
                  if (reworkError) setReworkError(null);
                }}
                rows={5}
                autoFocus
              />
            ) : (
              <div className={styles.selectedFile}>
                <span>Selected: {reworkFileName}</span>
                <button
                  type="button"
                  className={styles.removeFileBtn}
                  onClick={() => {
                    setReworkFileName(null);
                    setReworkFeedback('');
                    setReworkInputError(null);
                    if (reworkFileInputRef.current) reworkFileInputRef.current.value = '';
                  }}
                >
                  Remove file
                </button>
              </div>
            )}

            <input
              ref={reworkFileInputRef}
              className={styles.fileInput}
              type="file"
              accept=".md,text/markdown,text/plain"
              aria-label="Upload Markdown feedback file"
              onChange={(event) => void handleReworkFileChange(event.target.files?.[0])}
            />

            {reworkInputError && <p className={styles.modalError}>{reworkInputError}</p>}
            {reworkError && <p className={styles.modalError}>{reworkError}</p>}

            <div className={styles.modalButtons}>
              <button
                type="button"
                className={styles.cancelBtn}
                onClick={() => setIsReworkModalOpen(false)}
                disabled={isSubmittingRework}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.submitReworkBtn}
                onClick={() => void handleSubmitRework()}
                disabled={isSubmittingRework}
              >
                {isSubmittingRework ? 'Submitting…' : 'Submit Review'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
