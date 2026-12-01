import { useCallback, useEffect, useRef, useState } from 'react';
import { recordTaskTime } from '../api/tasks';
import type { DesktopApi } from '@itp/types';

const HEARTBEAT_MS = 5_000;
const IDLE_PAUSE_MS = 3 * 60 * 1_000;
const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'] as const;

export type UseTaskTimerOptions = {
  taskId: string;
  initialSeconds: number;
  activitySignal?: EventTarget | null;
  enabled?: boolean;
  /**
   * If true, the timer starts immediately on mount (fresh task).
   * If false, it stays paused until the trainee presses a key.
   */
  autoStart?: boolean;
  /**
   * Any value that changes on every submit/resubmit. When it changes, the
   * timer pauses and requires a new keystroke to restart. `undefined` and
   * `null` are treated the same (never submitted this session).
   */
  pauseToken?: string | number | null;
};

export type UseTaskTimerResult = {
  displayedSeconds: number;
  isRunning: boolean;
};

export function useTaskTimer({
  taskId,
  initialSeconds,
  activitySignal = null,
  enabled = true,
  autoStart = false,
  pauseToken = null,
}: UseTaskTimerOptions): UseTaskTimerResult {
  const [displayedSeconds, setDisplayedSeconds] = useState(initialSeconds);
  const [isRunning, setIsRunning] = useState(false);

  const accumulatedMsRef = useRef(initialSeconds * 1000);
  const sessionStartMsRef = useRef<number | null>(null);
  const lastSyncedMsRef = useRef(initialSeconds * 1000);
  const idleTimerRef = useRef<number | null>(null);
  const hasStartedRef = useRef(autoStart);

  const totalMs = useCallback(
    () =>
      accumulatedMsRef.current +
      (sessionStartMsRef.current !== null ? Date.now() - sessionStartMsRef.current : 0),
    []
  );

  const syncDelta = useCallback(async () => {
    const deltaSeconds = Math.floor((totalMs() - lastSyncedMsRef.current) / 1000);
    if (deltaSeconds <= 0) return;
    const sentMs = deltaSeconds * 1000;
    lastSyncedMsRef.current += sentMs;
    try {
      await recordTaskTime(taskId, { deltaSeconds });
    } catch {
      lastSyncedMsRef.current -= sentMs;
    }
  }, [taskId, totalMs]);

  const pause = useCallback(() => {
    if (sessionStartMsRef.current !== null) {
      accumulatedMsRef.current = totalMs();
      sessionStartMsRef.current = null;
      void syncDelta();
    }
    queueMicrotask(() => setIsRunning(false));
  }, [syncDelta, totalMs]);

  const resume = useCallback(() => {
    if (sessionStartMsRef.current !== null) return;
    sessionStartMsRef.current = Date.now();
    setIsRunning(true);
  }, []);

  const noteActivity = useCallback(() => {
    if (!enabled) return;
    resume();
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(pause, IDLE_PAUSE_MS);
  }, [enabled, pause, resume]);

  // Listeners: keydown starts, everything else continues. Reference-browser
  // activity is treated as "continue" like mousemove, never as "start".
  useEffect(() => {
    if (!enabled) {
      pause();
      hasStartedRef.current = false;
      return;
    }

    const onKeyDown = (): void => {
      hasStartedRef.current = true;
      noteActivity();
    };
    const onAnyActivity = (): void => {
      if (!hasStartedRef.current) return;
      noteActivity();
    };

    window.addEventListener('keydown', onKeyDown, { passive: true });
    for (const evt of ACTIVITY_EVENTS) {
      if (evt === 'keydown') continue;
      window.addEventListener(evt, onAnyActivity, { passive: true });
    }
    window.addEventListener('focus', onAnyActivity);
    activitySignal?.addEventListener('activity', onAnyActivity);

    const desktop = (window as { desktop?: DesktopApi }).desktop;
    const unsubscribeDesktop = desktop?.resources?.onActivity
      ? desktop.resources.onActivity(onAnyActivity)
      : undefined;

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      for (const evt of ACTIVITY_EVENTS) {
        if (evt === 'keydown') continue;
        window.removeEventListener(evt, onAnyActivity);
      }
      window.removeEventListener('focus', onAnyActivity);
      activitySignal?.removeEventListener('activity', onAnyActivity);
      unsubscribeDesktop?.();
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    };
  }, [enabled, pause, noteActivity, activitySignal]);

  // Start / pause on mount, on autoStart flips, and on every pauseToken change.
  // `pauseToken` is in the deps intentionally but not read in the body — the
  // change itself is the signal ("a submission just happened, pause now").
  useEffect(() => {
    if (!enabled) return;
    if (autoStart) {
      hasStartedRef.current = true;
      noteActivity();
    } else if (hasStartedRef.current) {
      pause();
      hasStartedRef.current = false;
    }
  }, [enabled, autoStart, pauseToken, noteActivity, pause]);

  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => {
      if (sessionStartMsRef.current !== null) void syncDelta();
    }, HEARTBEAT_MS);
    return () => window.clearInterval(id);
  }, [enabled, syncDelta]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setDisplayedSeconds(Math.floor(totalMs() / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [totalMs]);

  useEffect(() => {
    if (!enabled) return;
    const flush = () => {
      if (sessionStartMsRef.current !== null) {
        accumulatedMsRef.current = totalMs();
        sessionStartMsRef.current = null;
      }
      void syncDelta();
    };
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, [enabled, syncDelta, totalMs]);

  return { displayedSeconds, isRunning };
}
