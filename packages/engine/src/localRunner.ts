import {
  findDueCollectingTurns,
  findPendingResolutions,
  processResolutionJob,
  sealDueTurn,
  type ResolutionDeps,
} from './resolution.js';

export interface LocalJobRunnerOptions extends ResolutionDeps {
  pollMs?: number;
  staleMs?: number;
  onError?: (error: unknown) => void;
}

/**
 * Durable database-polling worker used with embedded PGlite (and as the
 * reconciliation safety net in tests). It scans:
 *   1. collecting games whose deadline_at has passed -> seal + resolve;
 *   2. pending (or stale processing) resolutions in resolving games -> resolve.
 *
 * Real PostgreSQL deployments use pg-boss (see pgBoss.ts) for timers and jobs;
 * the same resolution functions run inside pg-boss handlers.
 */
export class LocalJobRunner {
  private readonly deps: LocalJobRunnerOptions;
  private readonly pollMs: number;
  private readonly staleMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<void> | null = null;
  private stopped = true;
  private rerun = false;

  constructor(deps: LocalJobRunnerOptions) {
    this.deps = deps;
    this.pollMs = deps.pollMs ?? 250;
    this.staleMs = deps.staleMs ?? 120_000;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlight) await this.inFlight;
  }

  /** Trigger an immediate pass (coalesced if one is already running). */
  wake(): void {
    if (this.stopped) return;
    if (this.inFlight) {
      this.rerun = true;
      return;
    }
    void this.tick();
  }

  async tick(): Promise<void> {
    if (this.inFlight) {
      await this.inFlight;
      return;
    }
    const run = async () => {
      const { db } = this.deps;
      const now = this.deps.now ? this.deps.now() : new Date();
      const due = await findDueCollectingTurns(db, now);
      for (const item of due) {
        await sealDueTurn(this.deps, item);
      }
      const pending = await findPendingResolutions(db, {
        staleBefore: new Date(now.getTime() - this.staleMs),
      });
      for (const item of pending) {
        await processResolutionJob(this.deps, item);
      }
    };
    const promise = run().catch((error) => {
      this.deps.onError?.(error);
    });
    this.inFlight = promise;
    try {
      await promise;
    } finally {
      if (this.inFlight === promise) this.inFlight = null;
      if (this.rerun && !this.stopped) {
        this.rerun = false;
        void this.tick();
      }
    }
  }
}
