import { useEffect, useState } from 'react';
import type {
  AdminTraineeCheckpointAttempt,
  AdminTraineeCheckpointAttemptDetail,
} from '@itp/types';
import { CheckCircle2, ClipboardList, FileText, X, XCircle } from 'lucide-react';
import { getAdminTraineeCheckpointAttempt } from '../../api/admin';
import { formatIstDateTime } from '../../lib/formatDateTime';
import LoaderOverlay from '../../components/Common/LoadingState';
import MarkdownRenderer from '../../components/MarkdownRenderer';
import WorkspaceFilesViewer from '../CheckpointsPage/WorkspaceFilesViewer';
import styles from './AdminCheckpointList.module.css';

type AdminCheckpointListProps = {
  /** Set when every row belongs to this trainee; omitted for the all-trainees view. */
  traineeId?: string;
  attempts: AdminTraineeCheckpointAttempt[];
  /** Show which trainee each result belongs to (the all-trainees header view). */
  showTrainee?: boolean;
};

function reasonLabel(reason: string | null): string {
  if (reason === 'TIME_EXPIRED') return 'Time expired';
  if (reason === 'MANUAL') return 'Manual submission';
  if (reason === 'CANCELLED') return 'Checkpoint cancelled';
  return '—';
}

function questionTypeLabel(type: string): string {
  switch (type) {
    case 'MULTIPLE_CHOICE':
      return 'Multiple choice';
    case 'LONG_TEXT':
      return 'Long answer';
    case 'CODE':
      return 'Code';
    case 'SQL':
      return 'SQL';
    case 'FILE':
      return 'File upload';
    case 'PRACTICAL':
      return 'Practical task';
    default:
      return 'Text';
  }
}

function scoreLabel(attempt: AdminTraineeCheckpointAttempt): string {
  if (attempt.totalScore === null) return 'Not graded';
  return `${attempt.totalScore}/${attempt.checkpointTotalMarks}`;
}

export default function AdminCheckpointList({
  traineeId,
  attempts,
  showTrainee = false,
}: AdminCheckpointListProps) {
  const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminTraineeCheckpointAttemptDetail | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const selectedAttempt = attempts.find((attempt) => attempt.id === selectedAttemptId);
  // The all-trainees view knows the owner only from the row the mentor clicked.
  const selectedTraineeId = selectedAttempt?.traineeId ?? traineeId;

  function openAttempt(attemptId: string) {
    setSelectedAttemptId(attemptId);
    setDetail(null);
    setError(null);
    setIsLoading(true);
  }

  function closeAttempt() {
    setSelectedAttemptId(null);
    setDetail(null);
    setError(null);
    setIsLoading(false);
  }

  // Loaded here rather than in the page so the tab does not fetch every result
  // up front. Only the attempt the mentor opens is requested.
  useEffect(() => {
    if (!selectedAttemptId || !selectedTraineeId) return;
    let cancelled = false;
    getAdminTraineeCheckpointAttempt(selectedTraineeId, selectedAttemptId)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : 'Could not load the result.');
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTraineeId, selectedAttemptId, reloadKey]);

  if (attempts.length === 0) {
    return (
      <div className={styles.empty}>
        <ClipboardList size={26} aria-hidden="true" />
        <h3>{showTrainee ? 'No checkpoint results yet' : 'No checkpoint attempts yet'}</h3>
        <p>
          {showTrainee
            ? 'Submitted results for your assigned trainees appear here.'
            : 'Submitted attempts and their results appear here once this trainee submits a checkpoint.'}
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <caption className={styles.srOnly}>
            {showTrainee
              ? 'Submitted checkpoint results for assigned trainees, newest first'
              : 'Checkpoint attempts for this trainee, newest first'}
          </caption>
          <thead>
            <tr>
              {showTrainee && <th scope="col">Trainee</th>}
              <th scope="col">Checkpoint</th>
              <th scope="col">Attempt</th>
              <th scope="col">Status</th>
              <th scope="col">Submitted</th>
              <th scope="col">Score</th>
              <th scope="col">Result</th>
              <th scope="col" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {attempts.map((attempt) => (
              <tr key={attempt.id}>
                {showTrainee && (
                  <td>
                    <span className={styles.traineeName}>{attempt.traineeName}</span>
                    <small className={styles.subReason}>{attempt.traineeEmail}</small>
                  </td>
                )}
                <td>
                  <span className={styles.checkpointTitle}>{attempt.checkpointTitle}</span>
                </td>
                <td className={styles.muted}>#{attempt.attemptNumber}</td>
                <td>
                  <span
                    className={`${styles.status} ${
                      attempt.status === 'IN_PROGRESS' ? styles.statusOpen : styles.statusSubmitted
                    }`}
                  >
                    {attempt.status === 'IN_PROGRESS' ? 'In progress' : 'Submitted'}
                  </span>
                </td>
                <td className={styles.muted}>
                  {attempt.submittedAt ? formatIstDateTime(attempt.submittedAt) : '—'}
                  {attempt.submittedAt && (
                    <small className={styles.subReason}>
                      {reasonLabel(attempt.submissionReason)}
                    </small>
                  )}
                </td>
                <td>
                  {attempt.totalScore === null ? (
                    <span className={styles.muted}>Not graded</span>
                  ) : (
                    <>
                      <span>{scoreLabel(attempt)}</span>
                      {attempt.percentage !== null && (
                        <small className={styles.subReason}>{attempt.percentage}%</small>
                      )}
                    </>
                  )}
                </td>
                <td>
                  {attempt.passed === null ? (
                    <span className={styles.muted}>—</span>
                  ) : attempt.passed ? (
                    <span className={styles.pass}>
                      <CheckCircle2 size={14} /> Pass
                    </span>
                  ) : (
                    <span className={styles.fail}>
                      <XCircle size={14} /> Fail
                    </span>
                  )}
                  {attempt.gradedAt && (
                    <small className={styles.subReason}>
                      {attempt.resultVisible ? 'Visible to trainee' : 'Not published'}
                    </small>
                  )}
                </td>
                <td>
                  <button
                    type="button"
                    className={styles.viewButton}
                    onClick={() => openAttempt(attempt.id)}
                  >
                    View result
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selectedAttemptId && (
        <div className={styles.overlay} role="presentation">
          <section
            className={styles.dialog}
            role="dialog"
            aria-modal="true"
            aria-label="Checkpoint result"
          >
            <header className={styles.dialogHeader}>
              <div>
                <h2>{detail?.checkpointTitle ?? selectedAttempt?.checkpointTitle ?? 'Result'}</h2>
                <p>
                  {showTrainee && (
                    <>{detail?.traineeName ?? selectedAttempt?.traineeName ?? 'Trainee'} · </>
                  )}
                  Attempt #{detail?.attemptNumber ?? selectedAttempt?.attemptNumber ?? '—'} ·{' '}
                  {reasonLabel(detail?.submissionReason ?? null)}
                </p>
              </div>
              <button
                type="button"
                className={styles.closeButton}
                onClick={closeAttempt}
                aria-label="Close result"
              >
                <X size={18} />
              </button>
            </header>

            {isLoading ? (
              <LoaderOverlay label="Loading result…" />
            ) : error ? (
              <div className={styles.dialogBody}>
                <p className={styles.error} role="alert">
                  {error}
                </p>
                <button
                  type="button"
                  className={styles.retryButton}
                  onClick={() => {
                    setError(null);
                    setDetail(null);
                    setIsLoading(true);
                    setReloadKey((value) => value + 1);
                  }}
                >
                  Try again
                </button>
              </div>
            ) : detail ? (
              <div className={styles.dialogBody}>
                <div className={styles.meta}>
                  <div>
                    <span>Started</span>
                    <strong>{formatIstDateTime(detail.startedAt)}</strong>
                  </div>
                  <div>
                    <span>Submitted</span>
                    <strong>
                      {detail.submittedAt ? formatIstDateTime(detail.submittedAt) : 'In progress'}
                    </strong>
                  </div>
                  <div>
                    <span>Score</span>
                    <strong>
                      {detail.totalScore === null
                        ? 'Not graded'
                        : `${detail.totalScore}/${detail.checkpointTotalMarks}`}
                    </strong>
                  </div>
                  <div>
                    <span>Result</span>
                    <strong>
                      {detail.passed === null ? '—' : detail.passed ? 'Pass' : 'Fail'}
                    </strong>
                  </div>
                </div>

                {detail.feedback && (
                  <div className={styles.feedback}>
                    <span>Mentor feedback</span>
                    <p>{detail.feedback}</p>
                  </div>
                )}

                <div className={styles.questions}>
                  {detail.questions.map((question, index) => {
                    const answer = detail.answers.find((row) => row.questionId === question.id);
                    return (
                      <article key={question.id} className={styles.questionCard}>
                        <header className={styles.questionHeader}>
                          <div>
                            <span className={styles.questionNumber}>Question {index + 1}</span>
                            <h3>{question.title}</h3>
                          </div>
                          <span className={styles.marksBadge}>
                            {answer?.awardedMarks === null || answer?.awardedMarks === undefined
                              ? `— / ${question.marks}`
                              : `${answer.awardedMarks} / ${question.marks}`}{' '}
                            marks
                          </span>
                        </header>

                        <div className={styles.questionPrompt}>
                          <MarkdownRenderer markdown={question.promptMarkdown} />
                        </div>
                        <p className={styles.answerType}>{questionTypeLabel(question.type)}</p>

                        <div className={styles.answerBox}>
                          {answer?.files && answer.files.length > 0 ? (
                            <WorkspaceFilesViewer files={answer.files} />
                          ) : answer?.fileName ? (
                            <div className={styles.fileAnswer}>
                              <FileText size={18} />
                              <span>{answer.fileName}</span>
                            </div>
                          ) : answer?.selectedOption ? (
                            <p className={styles.selectedOption}>{answer.selectedOption}</p>
                          ) : answer?.answerText ? (
                            <pre className={styles.answerText}>{answer.answerText}</pre>
                          ) : (
                            <p className={styles.unanswered}>No answer submitted.</p>
                          )}
                        </div>

                        {answer?.feedback && (
                          <p className={styles.answerFeedback}>
                            <strong>Feedback:</strong> {answer.feedback}
                          </p>
                        )}
                      </article>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </section>
        </div>
      )}
    </div>
  );
}
