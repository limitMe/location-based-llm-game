import { and, asc, eq, gte, sql } from 'drizzle-orm';
import type { DailyUsageMetrics, UsageMetrics } from '@geo/contracts';
import {
  games,
  resolutionAttempts,
  turnResolutions,
  type AppDb,
} from '@geo/db';

type DbLike = AppDb;

function toNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export async function getGameUsageMetrics(db: DbLike, gameId: string): Promise<UsageMetrics> {
  const [attemptAgg] = await db
    .select({
      attempts: sql<number>`count(*)`,
      repairAttempts: sql<number>`coalesce(sum(CASE WHEN ${resolutionAttempts.repairRound} > 0 THEN 1 ELSE 0 END), 0)`,
      inputTokens: sql<number>`coalesce(sum(${resolutionAttempts.inputTokens}), 0)`,
      outputTokens: sql<number>`coalesce(sum(${resolutionAttempts.outputTokens}), 0)`,
      totalTokens: sql<number>`coalesce(sum(${resolutionAttempts.totalTokens}), 0)`,
      costCount: sql<number>`count(${resolutionAttempts.estimatedCostUsd})`,
      costSum: sql<number>`sum(${resolutionAttempts.estimatedCostUsd})`,
      avgDurationMs: sql<number>`avg(${resolutionAttempts.durationMs})`,
    })
    .from(resolutionAttempts)
    .innerJoin(turnResolutions, eq(turnResolutions.id, resolutionAttempts.resolutionId))
    .where(eq(turnResolutions.gameId, gameId));

  const resolutionRows = await db
    .select({
      status: turnResolutions.status,
      count: sql<number>`count(*)`,
    })
    .from(turnResolutions)
    .where(eq(turnResolutions.gameId, gameId))
    .groupBy(turnResolutions.status);

  let resolutionsSucceeded = 0;
  let resolutionsFailed = 0;
  for (const row of resolutionRows) {
    if (row.status === 'succeeded') resolutionsSucceeded = toNumber(row.count);
    if (row.status === 'failed') resolutionsFailed = toNumber(row.count);
  }

  const costCount = toNumber(attemptAgg?.costCount);
  return {
    attempts: toNumber(attemptAgg?.attempts),
    repairAttempts: toNumber(attemptAgg?.repairAttempts),
    resolutionsSucceeded,
    resolutionsFailed,
    inputTokens: toNumber(attemptAgg?.inputTokens),
    outputTokens: toNumber(attemptAgg?.outputTokens),
    totalTokens: toNumber(attemptAgg?.totalTokens),
    estimatedCostUsd: costCount > 0 ? Number(toNumber(attemptAgg?.costSum).toFixed(8)) : null,
    avgDurationMs:
      attemptAgg?.avgDurationMs === null || attemptAgg?.avgDurationMs === undefined
        ? null
        : Math.round(toNumber(attemptAgg.avgDurationMs)),
  };
}

export async function getOverallUsageMetrics(db: DbLike): Promise<UsageMetrics> {
  const [attemptAgg] = await db
    .select({
      attempts: sql<number>`count(*)`,
      repairAttempts: sql<number>`coalesce(sum(CASE WHEN ${resolutionAttempts.repairRound} > 0 THEN 1 ELSE 0 END), 0)`,
      inputTokens: sql<number>`coalesce(sum(${resolutionAttempts.inputTokens}), 0)`,
      outputTokens: sql<number>`coalesce(sum(${resolutionAttempts.outputTokens}), 0)`,
      totalTokens: sql<number>`coalesce(sum(${resolutionAttempts.totalTokens}), 0)`,
      costCount: sql<number>`count(${resolutionAttempts.estimatedCostUsd})`,
      costSum: sql<number>`sum(${resolutionAttempts.estimatedCostUsd})`,
      avgDurationMs: sql<number>`avg(${resolutionAttempts.durationMs})`,
    })
    .from(resolutionAttempts);

  const resolutionRows = await db
    .select({
      status: turnResolutions.status,
      count: sql<number>`count(*)`,
    })
    .from(turnResolutions)
    .groupBy(turnResolutions.status);
  let resolutionsSucceeded = 0;
  let resolutionsFailed = 0;
  for (const row of resolutionRows) {
    if (row.status === 'succeeded') resolutionsSucceeded = toNumber(row.count);
    if (row.status === 'failed') resolutionsFailed = toNumber(row.count);
  }
  const costCount = toNumber(attemptAgg?.costCount);
  return {
    attempts: toNumber(attemptAgg?.attempts),
    repairAttempts: toNumber(attemptAgg?.repairAttempts),
    resolutionsSucceeded,
    resolutionsFailed,
    inputTokens: toNumber(attemptAgg?.inputTokens),
    outputTokens: toNumber(attemptAgg?.outputTokens),
    totalTokens: toNumber(attemptAgg?.totalTokens),
    estimatedCostUsd: costCount > 0 ? Number(toNumber(attemptAgg?.costSum).toFixed(8)) : null,
    avgDurationMs:
      attemptAgg?.avgDurationMs === null || attemptAgg?.avgDurationMs === undefined
        ? null
        : Math.round(toNumber(attemptAgg.avgDurationMs)),
  };
}

export async function getDailyUsageMetrics(
  db: DbLike,
  options: { gameId?: string; sinceDays?: number; now?: Date } = {},
): Promise<DailyUsageMetrics[]> {
  const sinceDays = options.sinceDays ?? 7;
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - Math.max(0, sinceDays - 1) * 86_400_000);
  since.setUTCHours(0, 0, 0, 0);

  const conditions = [gte(resolutionAttempts.createdAt, since)];
  if (options.gameId) {
    conditions.push(eq(turnResolutions.gameId, options.gameId));
  }

  const dayExpr = sql<string>`to_char(${resolutionAttempts.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  const rows = await db
    .select({
      day: dayExpr,
      attempts: sql<number>`count(*)`,
      inputTokens: sql<number>`coalesce(sum(${resolutionAttempts.inputTokens}), 0)`,
      outputTokens: sql<number>`coalesce(sum(${resolutionAttempts.outputTokens}), 0)`,
      totalTokens: sql<number>`coalesce(sum(${resolutionAttempts.totalTokens}), 0)`,
      costCount: sql<number>`count(${resolutionAttempts.estimatedCostUsd})`,
      costSum: sql<number>`sum(${resolutionAttempts.estimatedCostUsd})`,
    })
    .from(resolutionAttempts)
    .innerJoin(turnResolutions, eq(turnResolutions.id, resolutionAttempts.resolutionId))
    .where(and(...conditions))
    .groupBy(dayExpr)
    .orderBy(asc(dayExpr));

  return rows.map((row) => {
    const costCount = toNumber(row.costCount);
    return {
      day: row.day,
      attempts: toNumber(row.attempts),
      inputTokens: toNumber(row.inputTokens),
      outputTokens: toNumber(row.outputTokens),
      totalTokens: toNumber(row.totalTokens),
      estimatedCostUsd: costCount > 0 ? Number(toNumber(row.costSum).toFixed(8)) : null,
    };
  });
}

export interface AuditTrailAttempt {
  id: string;
  attemptNumber: number;
  repairRound: number;
  provider: string;
  model: string;
  params: Record<string, unknown> | null;
  promptText: string | null;
  rawOutput: string | null;
  parsedOutput: unknown;
  validationErrors: unknown;
  tokenUsage: Record<string, unknown> | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  estimatedCostUsd: number | null;
  durationMs: number | null;
  providerRequestId: string | null;
  createdAt: string;
}

export interface AuditTrailResolution {
  resolutionId: string;
  gameId: string;
  turnNumber: number;
  status: string;
  inputHash: string | null;
  modelProfileId: string | null;
  attemptCount: number;
  lastError: unknown;
  result: unknown;
  startedAt: string | null;
  completedAt: string | null;
  attempts: AuditTrailAttempt[];
}

export async function getAuditTrail(
  db: DbLike,
  params: { gameId: string; turnNumber?: number },
): Promise<AuditTrailResolution[]> {
  const conditions = [eq(turnResolutions.gameId, params.gameId)];
  if (params.turnNumber !== undefined) {
    conditions.push(eq(turnResolutions.turnNumber, params.turnNumber));
  }
  const resolutions = await db
    .select()
    .from(turnResolutions)
    .where(and(...conditions))
    .orderBy(asc(turnResolutions.turnNumber));

  const output: AuditTrailResolution[] = [];
  for (const resolution of resolutions) {
    const attempts = await db
      .select()
      .from(resolutionAttempts)
      .where(eq(resolutionAttempts.resolutionId, resolution.id))
      .orderBy(asc(resolutionAttempts.attemptNumber));
    output.push({
      resolutionId: resolution.id,
      gameId: resolution.gameId,
      turnNumber: resolution.turnNumber,
      status: resolution.status,
      inputHash: resolution.inputHash,
      modelProfileId: resolution.modelProfileId,
      attemptCount: resolution.attemptCount,
      lastError: resolution.lastError,
      result: resolution.result,
      startedAt: resolution.startedAt ? resolution.startedAt.toISOString() : null,
      completedAt: resolution.completedAt ? resolution.completedAt.toISOString() : null,
      attempts: attempts.map((attempt) => ({
        id: attempt.id,
        attemptNumber: attempt.attemptNumber,
        repairRound: attempt.repairRound,
        provider: attempt.provider,
        model: attempt.model,
        params: attempt.params,
        promptText: attempt.promptText,
        rawOutput: attempt.rawOutput,
        parsedOutput: attempt.parsedOutput,
        validationErrors: attempt.validationErrors,
        tokenUsage: attempt.tokenUsage,
        inputTokens: attempt.inputTokens,
        outputTokens: attempt.outputTokens,
        totalTokens: attempt.totalTokens,
        estimatedCostUsd: attempt.estimatedCostUsd,
        durationMs: attempt.durationMs,
        providerRequestId: attempt.providerRequestId,
        createdAt: attempt.createdAt.toISOString(),
      })),
    });
  }
  return output;
}

export async function getGameModelOverview(
  db: DbLike,
  params: { gameId: string },
): Promise<{ modelProfileId: string | null; exists: boolean }> {
  const [game] = await db
    .select({ modelProfileId: games.config })
    .from(games)
    .where(eq(games.id, params.gameId))
    .limit(1);
  if (!game) return { modelProfileId: null, exists: false };
  const config = game.modelProfileId as { modelProfileId?: string | null } | null;
  return { modelProfileId: config?.modelProfileId ?? null, exists: true };
}
