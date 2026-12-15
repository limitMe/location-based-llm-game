import { and, asc, eq, isNull } from 'drizzle-orm';
import { eventOutbox, type AppDb } from '@geo/db';
import type { GameEventInput, GameEventHub } from './eventHub.js';

/**
 * Relays domain events written by the Worker process (turn.resolving / resolved
 * / failed) from the database outbox to this API process's in-memory SSE hub.
 * Marks rows published only after fan-out; duplicates are harmless because
 * clients always refetch the snapshot on any event.
 */
export class OutboxRelay {
  private readonly db: AppDb;
  private readonly hub: GameEventHub;
  private readonly intervalMs: number;
  private readonly onError?: (error: unknown) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private stopped = true;

  constructor(
    db: AppDb,
    hub: GameEventHub,
    options: { intervalMs?: number; onError?: (error: unknown) => void } = {},
  ) {
    this.db = db;
    this.hub = hub;
    this.intervalMs = options.intervalMs ?? 250;
    this.onError = options.onError;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.drain();
    this.timer = setInterval(() => {
      void this.drain();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async drain(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      while (!this.stopped) {
        const rows = await this.db
          .select()
          .from(eventOutbox)
          .where(isNull(eventOutbox.publishedAt))
          .orderBy(asc(eventOutbox.createdAt), asc(eventOutbox.id))
          .limit(50);
        if (rows.length === 0) break;
        const now = new Date();
        for (const row of rows) {
          try {
            this.hub.publish(row.gameId, row.event as GameEventInput);
          } catch (error) {
            this.onError?.(error);
          }
          await this.db
            .update(eventOutbox)
            .set({ publishedAt: now })
            .where(and(eq(eventOutbox.id, row.id), isNull(eventOutbox.publishedAt)));
        }
        if (rows.length < 50) break;
      }
    } catch (error) {
      this.onError?.(error);
    } finally {
      this.running = false;
    }
  }
}
