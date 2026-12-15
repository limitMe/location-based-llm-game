import { PgBoss, fromPglite, type ConstructorOptions, type Job, type PGliteLike } from 'pg-boss';
import {
  TURN_DEADLINE_QUEUE,
  TURN_RESOLUTION_QUEUE,
  type DeadlineJobData,
  type JobDispatcher,
  type ResolutionJobData,
} from './jobs.js';
import {
  findDueCollectingTurns,
  findPendingResolutions,
  processResolutionJob,
  sealDueTurn,
  type ResolutionDeps,
} from './resolution.js';

export interface PgBossQueueOptions {
  connectionString?: string;
  pglite?: PGliteLike;
  schema?: string;
  supervise?: boolean;
  /** Polling interval for workers (seconds, >= 0.5). */
  pollingIntervalSeconds?: number;
}

/**
 * pg-boss backed job queue + dispatcher. It stores deadline timers and
 * resolution jobs in the same PostgreSQL database as game state, so both
 * embedded PGlite and real PostgreSQL deployments use the same scheduler.
 */
export class PgBossQueue implements JobDispatcher {
  readonly boss: PgBoss;
  private started = false;
  private readonly options: PgBossQueueOptions;

  constructor(options: PgBossQueueOptions) {
    this.options = options;
    const base: ConstructorOptions = {
      schema: options.schema ?? 'pgboss',
      ...(options.supervise !== undefined ? { supervise: options.supervise } : {}),
      ...(options.pollingIntervalSeconds !== undefined
        ? { pollingIntervalSeconds: options.pollingIntervalSeconds }
        : {}),
      ...(options.pglite
        ? { db: fromPglite(options.pglite), backend: 'pglite' as const }
        : {}),
      ...(options.connectionString ? { connectionString: options.connectionString } : {}),
    };
    if (!options.pglite && !options.connectionString) {
      throw new Error('PgBossQueue requires connectionString or pglite');
    }
    this.boss = new PgBoss(base);
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.boss.on('error', () => {
      // pg-boss emits non-fatal maintenance errors on the EventEmitter; callers
      // observe real failures through rejected promises. Avoid unhandled 'error'.
    });
    await this.boss.start();
    await this.boss.createQueue(TURN_DEADLINE_QUEUE, {
      expireInSeconds: 120,
      retryLimit: 3,
      retryDelay: 5,
    });
    await this.boss.createQueue(TURN_RESOLUTION_QUEUE, {
      expireInSeconds: 900,
      retryLimit: 3,
      retryDelay: 10,
    });
    this.started = true;
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    await this.boss.stop();
  }

  async scheduleDeadline(gameId: string, turnNumber: number, deadlineAt: string): Promise<void> {
    await this.boss.send(
      TURN_DEADLINE_QUEUE,
      { gameId, turnNumber } satisfies DeadlineJobData,
      {
        startAfter: new Date(deadlineAt),
        singletonKey: `${gameId}:${turnNumber}`,
        retryLimit: 3,
        retryDelay: 5,
      },
    );
  }

  async enqueueResolution(gameId: string, turnNumber: number): Promise<void> {
    // No singletonKey here: a FAILED turn may be retried later with the same
    // (gameId, turnNumber), and duplicate resolution jobs are harmless because
    // processResolutionJob short-circuits once the turn has settled.
    await this.boss.send(
      TURN_RESOLUTION_QUEUE,
      { gameId, turnNumber } satisfies ResolutionJobData,
      {
        retryLimit: 3,
        retryDelay: 10,
      },
    );
  }

  /**
   * Register workers for deadline sealing and turn resolution. Optionally runs
   * a reconciliation sweep that enqueues missed jobs (e.g. process crashed
   * between commit and send, or a FAILED turn was retried from the CLI).
   */
  async startWorkers(
    deps: ResolutionDeps,
    options: { reconcileMs?: number } = {},
  ): Promise<{ stop(): Promise<void> }> {
    const poll = Math.max(0.5, this.options.pollingIntervalSeconds ?? 0.5);
    await this.boss.work<DeadlineJobData>(
      TURN_DEADLINE_QUEUE,
      { batchSize: 1, pollingIntervalSeconds: poll },
      async (jobs) => {
        for (const job of jobs) {
          await this.handleDeadline(deps, job);
        }
      },
    );
    await this.boss.work<ResolutionJobData>(
      TURN_RESOLUTION_QUEUE,
      { batchSize: 1, pollingIntervalSeconds: poll },
      async (jobs) => {
        for (const job of jobs) {
          await processResolutionJob(deps, job.data);
        }
      },
    );

    const reconcileMs = options.reconcileMs ?? 30_000;
    let timer: ReturnType<typeof setInterval> | null = null;
    let reconciling = false;
    const reconcile = async () => {
      if (reconciling) return;
      reconciling = true;
      try {
        const now = deps.now ? deps.now() : new Date();
        const due = await findDueCollectingTurns(deps.db, now);
        for (const item of due) {
          await this.handleDeadline(deps, { data: item } as Job<DeadlineJobData>);
        }
        const pending = await findPendingResolutions(deps.db, {
          staleBefore: new Date(now.getTime() - 120_000),
        });
        for (const item of pending) {
          await this.enqueueResolution(item.gameId, item.turnNumber);
        }
      } catch {
        // Reconciliation is a safety net; pg-boss retries/next sweep handles it.
      } finally {
        reconciling = false;
      }
    };
    if (reconcileMs > 0) {
      timer = setInterval(() => void reconcile(), reconcileMs);
      timer.unref?.();
      void reconcile();
    }
    return {
      stop: async () => {
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
      },
    };
  }

  private async handleDeadline(
    deps: ResolutionDeps,
    job: Job<DeadlineJobData>,
  ): Promise<void> {
    const { gameId, turnNumber } = job.data;
    const outcome = await sealDueTurn(deps, { gameId, turnNumber });
    if (outcome.status === 'sealed') {
      await this.enqueueResolution(gameId, turnNumber);
    } else if (outcome.status === 'early') {
      await this.scheduleDeadline(gameId, turnNumber, outcome.deadlineAt);
    } else if (outcome.reason === 'phase_resolving') {
      // The game was already sealed (e.g. all players confirmed); make sure
      // the resolution job exists.
      await this.enqueueResolution(gameId, turnNumber);
    }
  }
}
