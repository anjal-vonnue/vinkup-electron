/**
 * Shared lifecycle for periodic, set-based cleanup sweeps.
 *
 * The sweep itself (and the rules deciding which rows are removable) belongs to
 * the owning module; this class only owns scheduling, logging, error isolation
 * and protection against overlapping runs within one instance.
 */
export type PeriodicCleanupTask = {
  intervalMs: number;
  /** Runs one sweep and returns the number of deleted rows. */
  sweep: () => Promise<number>;
  messages: {
    started: string;
    stopped: string;
    removed: (deleted: number) => string;
    failed: string;
  };
};

export class PeriodicCleanupScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private inFlight: Promise<void> | null = null;

  constructor(private readonly task: PeriodicCleanupTask) {}

  start(): void {
    if (this.timer) return;

    this.timer = setInterval(() => void this.tick(), this.task.intervalMs);
    this.timer.unref?.();
    void this.tick();
    console.info(this.task.messages.started);
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlight) await this.inFlight;
    console.info(this.task.messages.stopped);
  }

  private tick(): Promise<void> {
    // Multiple backend instances may sweep at once; deletes are idempotent,
    // and this guard additionally avoids overlapping sweeps in one instance.
    if (this.running) return Promise.resolve();
    this.running = true;

    const work = (async () => {
      try {
        const deleted = await this.task.sweep();
        if (deleted > 0) {
          console.info(this.task.messages.removed(deleted));
        }
      } catch (error) {
        // A failed sweep must never take the backend down; the next tick retries.
        console.error(this.task.messages.failed, error);
      } finally {
        this.running = false;
        this.inFlight = null;
      }
    })();

    this.inFlight = work;
    return work;
  }
}
