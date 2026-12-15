import { and, eq } from 'drizzle-orm';
import { games, idempotencyKeys, type AppDb, type GameRow } from '@geo/db';
import type { PendingJob } from '@geo/engine';
import { AppError } from './errors.js';
import type { DomainEffect } from './effects.js';

export type Tx = Parameters<Parameters<AppDb['transaction']>[0]>[0];

export interface WorkOutcome {
  status: number;
  body: unknown;
  /** Body persisted for idempotent replay; defaults to `body`. */
  storedBody?: unknown;
  effects?: DomainEffect[];
  /** Side-effecting jobs enqueued only after commit (never replayed). */
  jobs?: PendingJob[];
}

export interface LockedRunOptions {
  lockGameId: string;
  scope: string;
  key?: string | null;
  requestHash: string;
  ttlSeconds: number;
  now?: Date;
}

export interface LockedRunResult {
  status: number;
  body: unknown;
  storedBody: unknown;
  replayed: boolean;
  effects: DomainEffect[];
  jobs: PendingJob[];
}

/**
 * Run a unit of work in one transaction:
 *   1. lock the game row (serializes claim / pairing / revocation per game),
 *   2. check + persist an optional idempotency record,
 *   3. execute `work(tx, game)`,
 *   4. store the outcome for replay and return effects to apply after commit.
 *
 * Business failures are returned as WorkOutcome (and cached for idempotent
 * replay); thrown AppErrors roll the whole transaction back.
 */
export async function runLockedGame(
  db: AppDb,
  options: LockedRunOptions,
  work: (tx: Tx, game: GameRow) => Promise<WorkOutcome>,
): Promise<LockedRunResult> {
  const now = options.now ?? new Date();
  return db.transaction(async (tx) => {
    const [game] = await tx
      .select()
      .from(games)
      .where(eq(games.id, options.lockGameId))
      .for('update');
    if (!game) throw new AppError('GAME_NOT_FOUND');

    if (options.key) {
      const [existing] = await tx
        .select()
        .from(idempotencyKeys)
        .where(and(eq(idempotencyKeys.scope, options.scope), eq(idempotencyKeys.key, options.key)))
        .for('update');
      if (existing && existing.expiresAt.getTime() > now.getTime()) {
        if (existing.requestHash !== options.requestHash) {
          throw new AppError('IDEMPOTENCY_CONFLICT', '该幂等键已用于不同的请求内容');
        }
        return {
          status: existing.statusCode,
          body: existing.responseBody,
          storedBody: existing.responseBody,
          replayed: true,
          effects: [],
          jobs: [],
        };
      }
      if (existing) {
        await tx
          .delete(idempotencyKeys)
          .where(and(eq(idempotencyKeys.scope, options.scope), eq(idempotencyKeys.key, options.key)));
      }
    }

    const outcome = await work(tx, game);
    const storedBody = outcome.storedBody !== undefined ? outcome.storedBody : outcome.body;

    if (options.key) {
      await tx.insert(idempotencyKeys).values({
        scope: options.scope,
        key: options.key,
        requestHash: options.requestHash,
        statusCode: outcome.status,
        responseBody: storedBody,
        createdAt: now,
        expiresAt: new Date(now.getTime() + options.ttlSeconds * 1000),
      });
    }

    return {
      status: outcome.status,
      body: outcome.body,
      storedBody,
      replayed: false,
      effects: outcome.effects ?? [],
      jobs: outcome.jobs ?? [],
    };
  });
}
