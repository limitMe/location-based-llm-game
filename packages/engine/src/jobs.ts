export const TURN_DEADLINE_QUEUE = 'turn-deadline';
export const TURN_RESOLUTION_QUEUE = 'turn-resolve';

export interface DeadlineJobData {
  gameId: string;
  turnNumber: number;
}

export interface ResolutionJobData {
  gameId: string;
  turnNumber: number;
}

export type PendingJob =
  | {
      type: 'schedule-deadline';
      gameId: string;
      turnNumber: number;
      deadlineAt: string;
    }
  | {
      type: 'enqueue-resolution';
      gameId: string;
      turnNumber: number;
    };

export interface JobDispatcher {
  scheduleDeadline(gameId: string, turnNumber: number, deadlineAt: string): Promise<void>;
  enqueueResolution(gameId: string, turnNumber: number): Promise<void>;
}

export async function dispatchJobs(dispatcher: JobDispatcher, jobs: readonly PendingJob[]): Promise<void> {
  for (const job of jobs) {
    if (job.type === 'schedule-deadline') {
      await dispatcher.scheduleDeadline(job.gameId, job.turnNumber, job.deadlineAt);
    } else {
      await dispatcher.enqueueResolution(job.gameId, job.turnNumber);
    }
  }
}

/** Used by embedded PGlite mode where LocalJobRunner polls the database directly. */
export class NoopJobDispatcher implements JobDispatcher {
  async scheduleDeadline(): Promise<void> {
    // The embedded local worker observes games.deadline_at directly.
  }
  async enqueueResolution(): Promise<void> {
    // The embedded local worker observes pending turn_resolutions rows directly.
  }
}
