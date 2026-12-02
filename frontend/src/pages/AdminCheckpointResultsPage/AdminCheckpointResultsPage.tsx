import { useEffect, useState } from 'react';
import type { AdminMentorCheckpointResults } from '@itp/types';
import { getAdminCheckpointResults } from '../../api/admin';
import AdminHeader from '../../components/AdminHeader';
import { ErrorState } from '../../components/Common/ErrorState';
import LoaderOverlay from '../../components/Common/LoadingState';
import { useRealtimeEvent, useRealtimeRefresh } from '../../context/useRealtime';
import AdminCheckpointList from '../AdminTraineePage/AdminCheckpointList';
import styles from './AdminCheckpointResultsPage.module.css';

/**
 * Header-level checkpoint results: every submitted attempt by the trainees
 * currently assigned to the signed-in mentor, in one table. Opening one result
 * reuses the same read-only dialog as the trainee page's Checkpoints tab.
 */
export default function AdminCheckpointResultsPage() {
  const [results, setResults] = useState<AdminMentorCheckpointResults | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;

    getAdminCheckpointResults()
      .then((data) => {
        if (!cancelled) setResults(data);
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught : new Error('Something went wrong.'));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const reload = () => {
    setError(null);
    setResults(null);
    setAttempt((value) => value + 1);
  };

  // A new submission/grading and a reassignment both change this list. The
  // manager broadcast is a convenience; a reconnect refresh catches the rest.
  useRealtimeEvent((event) => {
    if (event.type !== 'checkpoint.updated' && event.type !== 'trainee.reassigned') return;
    reload();
  });

  useRealtimeRefresh(reload);

  const submittedTrainees = results ? new Set(results.map((row) => row.traineeId)).size : 0;

  return (
    <>
      <AdminHeader />
      <main className={styles.page}>
        <header className={styles.heading}>
          <div>
            <h1 className={styles.title}>Checkpoint results</h1>
            <p className={styles.subtitle}>
              Every submitted checkpoint result for the trainees assigned to you.
            </p>
          </div>
          {results && results.length > 0 && (
            <p className={styles.summary}>
              {results.length} {results.length === 1 ? 'result' : 'results'} · {submittedTrainees}{' '}
              {submittedTrainees === 1 ? 'trainee' : 'trainees'}
            </p>
          )}
        </header>

        {error ? (
          <ErrorState
            title="Unable to load checkpoint results"
            message={error.message}
            onRetry={reload}
          />
        ) : results === null ? (
          <LoaderOverlay label="Loading checkpoint results…" />
        ) : (
          <AdminCheckpointList attempts={results} showTrainee />
        )}
      </main>
    </>
  );
}
