import { and, asc, eq, lte, or, lt } from 'drizzle-orm';
import type { TurnResolutionProposal } from '@geo/contracts';
import { uuidv7 } from '@geo/core';
import {
  games,
  resolutionAttempts,
  turnResolutions,
  type AppDb,
} from '@geo/db';
import type { ThemeRegistry } from '@geo/themes';
import { buildPromptSections, getProposalJsonSchema, PLATFORM_PROMPT_VERSION } from './context.js';
import { insertOutboxEvent } from './outbox.js';
import { FakeModelProvider, type ModelProfile, type ModelProvider } from './providers.js';
import { applyReductionToDb, reduceTurn } from './reducer.js';
import { createSealedResolution } from './snapshot.js';
import type { EngineIssue, TurnInputSnapshot } from './types.js';
import { validateProposal } from './validation.js';

export interface ResolutionDeps {
  db: AppDb;
  themes: ThemeRegistry;
  provider?: ModelProvider;
  now?: () => Date;
}

export type ResolutionOutcome =
  | { status: 'skipped'; gameId: string; turnNumber: number; reason: string }
  | {
      status: 'succeeded';
      gameId: string;
      turnNumber: number;
      nextTurnNumber: number;
      gameTime: string;
      gameTimeLabel: string;
      stateVersion: number;
      orderResults: TurnResolutionProposal['orderResults'];
    }
  | {
      status: 'failed';
      gameId: string;
      turnNumber: number;
      stateVersion: number;
      errors: EngineIssue[];
    };

function nowOf(deps: ResolutionDeps): Date {
  return deps.now ? deps.now() : new Date();
}

function buildPromptText(
  fullPrompt: string,
  repair: { previousOutput: string; errors: EngineIssue[] } | undefined,
): string {
  if (!repair) return fullPrompt;
  return [
    fullPrompt,
    '## Repair',
    '上一次输出未通过服务端校验，请只返回修正后的完整 JSON 裁决提案：',
    'V A L I D A T I O N   E R R O R S',
    JSON.stringify(repair.errors),
    'P R E V I O U S   O U T P U T',
    repair.previousOutput,
  ].join('\n');
}

async function recordAttempt(
  db: AppDb,
  resolutionId: string,
  attempt: {
    provider: string;
    model: string;
    params: Record<string, unknown> | null;
    promptText: string;
    rawOutput: string | null;
    parsedOutput: unknown;
    validationErrors: EngineIssue[] | null;
    tokenUsage: Record<string, unknown> | null;
    durationMs: number | null;
    providerRequestId: string | null;
  },
  now: Date,
): Promise<number> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ attemptCount: turnResolutions.attemptCount })
      .from(turnResolutions)
      .where(eq(turnResolutions.id, resolutionId))
      .for('update');
    if (!row) throw new Error(`Resolution ${resolutionId} not found while recording attempt`);
    const attemptNumber = row.attemptCount + 1;
    await tx
      .update(turnResolutions)
      .set({ attemptCount: attemptNumber, updatedAt: now })
      .where(eq(turnResolutions.id, resolutionId));
    await tx.insert(resolutionAttempts).values({
      id: uuidv7(now.getTime()),
      resolutionId,
      attemptNumber,
      provider: attempt.provider,
      model: attempt.model,
      params: attempt.params,
      promptText: attempt.promptText,
      rawOutput: attempt.rawOutput,
      parsedOutput: attempt.parsedOutput ?? null,
      validationErrors: attempt.validationErrors ?? null,
      tokenUsage: attempt.tokenUsage ?? null,
      durationMs: attempt.durationMs ?? null,
      providerRequestId: attempt.providerRequestId ?? null,
      createdAt: now,
    });
    return attemptNumber;
  });
}

export async function processResolutionJob(
  deps: ResolutionDeps,
  params: { gameId: string; turnNumber: number },
): Promise<ResolutionOutcome> {
  const { db, themes } = deps;
  const startedAt = nowOf(deps);

  // 1. Move the resolution into processing. Holding the game row lock only for
  // this short transaction lets the provider call run outside any lock.
  const claimed = await db.transaction(async (tx) => {
    const [game] = await tx
      .select()
      .from(games)
      .where(eq(games.id, params.gameId))
      .for('update');
    if (!game) return { skip: 'game_not_found' as const };
    if (game.turnNumber !== params.turnNumber) return { skip: 'turn_changed' as const };
    if (game.phase !== 'resolving') return { skip: `phase_${game.phase}` as const };

    const [resolution] = await tx
      .select()
      .from(turnResolutions)
      .where(
        and(
          eq(turnResolutions.gameId, params.gameId),
          eq(turnResolutions.turnNumber, params.turnNumber),
        ),
      )
      .for('update');
    if (!resolution) return { skip: 'resolution_missing' as const };
    if (resolution.status === 'succeeded') return { skip: 'already_succeeded' as const };
    if (!resolution.inputSnapshot) return { skip: 'input_snapshot_missing' as const };

    await tx
      .update(turnResolutions)
      .set({
        status: 'processing',
        startedAt: resolution.startedAt ?? startedAt,
        completedAt: null,
        updatedAt: startedAt,
      })
      .where(eq(turnResolutions.id, resolution.id));

    return {
      skip: null,
      resolutionId: resolution.id,
      snapshot: resolution.inputSnapshot as TurnInputSnapshot,
      modelProfileId: resolution.modelProfileId,
    };
  });

  if (claimed.skip !== null) {
    return {
      status: 'skipped',
      gameId: params.gameId,
      turnNumber: params.turnNumber,
      reason: claimed.skip,
    };
  }

  const snapshot = claimed.snapshot;
  let theme;
  try {
    theme = themes.get(snapshot.themeId, snapshot.themeVersion);
  } catch (error) {
    const errors: EngineIssue[] = [{ path: 'theme', message: (error as Error).message }];
    return failResolution(deps, {
      gameId: params.gameId,
      turnNumber: params.turnNumber,
      resolutionId: claimed.resolutionId,
      errors,
    });
  }

  const profileId = claimed.modelProfileId ?? 'fake-default';
  const profile: ModelProfile = {
    id: profileId,
    provider: 'fake',
    model: profileId.startsWith('fake') ? profileId : `fake:${profileId}`,
    params: { deterministic: true },
  };

  // P1 always uses FakeModelProvider unless a test/custom provider is injected.
  const provider = deps.provider ?? new FakeModelProvider();
  const prompt = buildPromptSections(snapshot, theme);
  const jsonSchema = getProposalJsonSchema();
  const maxAttempts = 1 + Math.max(0, snapshot.config.maxRepairAttempts);
  let repair: { previousOutput: string; errors: EngineIssue[] } | undefined;
  let lastErrors: EngineIssue[] = [];
  let accepted: TurnResolutionProposal | null = null;

  for (let attemptIndex = 0; attemptIndex < maxAttempts; attemptIndex += 1) {
    const promptText = buildPromptText(prompt.fullPrompt, repair);
    const attemptStarted = Date.now();
    const attemptNow = nowOf(deps);
    let result: Awaited<ReturnType<ModelProvider['generateStructured']>> | null = null;
    let providerError: EngineIssue | null = null;

    try {
      result = await provider.generateStructured({
        sections: prompt.sections,
        schemaName: 'TurnResolutionProposal',
        schema: jsonSchema,
        profile,
        ...(repair ? { repair } : {}),
      });
    } catch (error) {
      providerError = {
        path: 'provider',
        message: error instanceof Error ? error.message : String(error),
      };
    }

    if (providerError || !result) {
      const errors = [providerError ?? { path: 'provider', message: 'empty provider result' }];
      await recordAttempt(
        db,
        claimed.resolutionId,
        {
          provider: provider.name,
          model: profile.model,
          params: profile.params,
          promptText,
          rawOutput: null,
          parsedOutput: null,
          validationErrors: errors,
          tokenUsage: null,
          durationMs: Math.max(0, Date.now() - attemptStarted),
          providerRequestId: null,
        },
        attemptNow,
      );
      lastErrors = errors;
      repair = { previousOutput: '', errors };
      continue;
    }

    const validation = validateProposal(result.parsed, snapshot, theme);
    const errors = validation.ok ? null : validation.errors;
    await recordAttempt(
      db,
      claimed.resolutionId,
      {
        provider: result.provider,
        model: result.model,
        params: {
          ...profile.params,
          profileId: profile.id,
          themeVersion: theme.manifest.version,
          promptVersion: PLATFORM_PROMPT_VERSION,
          themePromptVersion: theme.prompts.version,
          ...(repair ? { repairRound: attemptIndex } : {}),
        },
        promptText,
        rawOutput: result.rawText,
        parsedOutput: result.parsed ?? null,
        validationErrors: errors,
        tokenUsage: result.tokenUsage,
        durationMs: result.durationMs,
        providerRequestId: result.providerRequestId,
      },
      attemptNow,
    );

    if (validation.ok) {
      accepted = validation.proposal;
      break;
    }
    lastErrors = validation.errors;
    repair = { previousOutput: result.rawText, errors: validation.errors };
  }

  if (!accepted) {
    return failResolution(deps, {
      gameId: params.gameId,
      turnNumber: params.turnNumber,
      resolutionId: claimed.resolutionId,
      errors: lastErrors.length > 0 ? lastErrors : [{ path: 'resolution', message: '裁决没有产生有效结果' }],
    });
  }

  const commitNow = nowOf(deps);
  const committed = await db.transaction(async (tx) => {
    const [game] = await tx
      .select()
      .from(games)
      .where(eq(games.id, params.gameId))
      .for('update');
    if (!game) return { kind: 'skipped' as const, reason: 'game_not_found' };
    if (game.turnNumber !== params.turnNumber) return { kind: 'skipped' as const, reason: 'turn_changed' };
    if (game.phase !== 'resolving') return { kind: 'skipped' as const, reason: `phase_${game.phase}` };

    const [resolution] = await tx
      .select()
      .from(turnResolutions)
      .where(eq(turnResolutions.id, claimed.resolutionId))
      .for('update');
    if (!resolution) return { kind: 'skipped' as const, reason: 'resolution_missing' };
    if (resolution.status === 'succeeded') return { kind: 'skipped' as const, reason: 'already_succeeded' };

    // Idempotent replay guard: if history for this turn already exists, another
    // worker committed the same turn; never advance twice.
    const reduction = reduceTurn(snapshot, theme, accepted!, commitNow);
    await applyReductionToDb(tx, params.gameId, snapshot, reduction, commitNow);

    const nextTurnNumber = game.turnNumber + 1;
    const stateVersion = game.stateVersion + 1;
    await tx
      .update(games)
      .set({
        gameTime: reduction.newGameTime,
        turnNumber: nextTurnNumber,
        phase: 'frozen',
        deadlineAt: null,
        stateVersion,
        currentState: reduction.currentState,
        updatedAt: commitNow,
      })
      .where(eq(games.id, params.gameId));

    await tx
      .update(turnResolutions)
      .set({
        status: 'succeeded',
        result: {
          orderResults: reduction.orderResults,
          appliedOperations: reduction.appliedOperations,
          historyEntryId: reduction.historyEntry.id,
          nextGameTime: reduction.newGameTime,
          nextTurnNumber,
          stateVersion,
        },
        lastError: null,
        completedAt: commitNow,
        updatedAt: commitNow,
      })
      .where(eq(turnResolutions.id, claimed.resolutionId));

    await insertOutboxEvent(
      tx,
      params.gameId,
      {
        type: 'turn.resolved',
        turnNumber: params.turnNumber,
        nextTurnNumber,
        gameTime: reduction.newGameTime,
        gameTimeLabel: reduction.newGameTimeLabel,
        stateVersion,
      },
      commitNow,
    );

    return {
      kind: 'succeeded' as const,
      nextTurnNumber,
      stateVersion,
      gameTime: reduction.newGameTime,
      gameTimeLabel: reduction.newGameTimeLabel,
      orderResults: reduction.orderResults,
    };
  });

  if (committed.kind === 'skipped') {
    return {
      status: 'skipped',
      gameId: params.gameId,
      turnNumber: params.turnNumber,
      reason: committed.reason,
    };
  }
  return {
    status: 'succeeded',
    gameId: params.gameId,
    turnNumber: params.turnNumber,
    nextTurnNumber: committed.nextTurnNumber,
    gameTime: committed.gameTime,
    gameTimeLabel: committed.gameTimeLabel,
    stateVersion: committed.stateVersion,
    orderResults: committed.orderResults,
  };
}

async function failResolution(
  deps: ResolutionDeps,
  params: { gameId: string; turnNumber: number; resolutionId: string; errors: EngineIssue[] },
): Promise<ResolutionOutcome> {
  const { db } = deps;
  const now = nowOf(deps);
  const failed = await db.transaction(async (tx) => {
    const [game] = await tx
      .select()
      .from(games)
      .where(eq(games.id, params.gameId))
      .for('update');
    if (!game || game.turnNumber !== params.turnNumber || game.phase !== 'resolving') {
      return { skipped: true as const };
    }
    const [resolution] = await tx
      .select()
      .from(turnResolutions)
      .where(eq(turnResolutions.id, params.resolutionId))
      .for('update');
    if (!resolution || resolution.status === 'succeeded') {
      return { skipped: true as const };
    }
    const stateVersion = game.stateVersion + 1;
    const reason = params.errors[0]?.message ?? '模型裁决输出未通过校验';
    await tx
      .update(games)
      .set({ phase: 'failed', deadlineAt: null, stateVersion, updatedAt: now })
      .where(eq(games.id, params.gameId));
    await tx
      .update(turnResolutions)
      .set({
        status: 'failed',
        lastError: {
          errors: params.errors,
          reason,
          failedAt: now.toISOString(),
        },
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(turnResolutions.id, params.resolutionId));
    await insertOutboxEvent(
      tx,
      params.gameId,
      {
        type: 'turn.failed',
        turnNumber: params.turnNumber,
        reason,
        stateVersion,
      },
      now,
    );
    return { skipped: false as const, stateVersion };
  });
  if (failed.skipped) {
    return {
      status: 'skipped',
      gameId: params.gameId,
      turnNumber: params.turnNumber,
      reason: 'commit_conflict',
    };
  }
  return {
    status: 'failed',
    gameId: params.gameId,
    turnNumber: params.turnNumber,
    stateVersion: failed.stateVersion,
    errors: params.errors,
  };
}

export type SealDueOutcome =
  | { status: 'skipped'; gameId: string; turnNumber: number; reason: string }
  | { status: 'early'; gameId: string; turnNumber: number; deadlineAt: string }
  | { status: 'sealed'; gameId: string; turnNumber: number; stateVersion: number; resolutionId: string };

export async function sealDueTurn(
  deps: ResolutionDeps,
  params: { gameId: string; turnNumber: number },
): Promise<SealDueOutcome> {
  const { db, themes } = deps;
  const now = nowOf(deps);
  const outcome = await db.transaction(async (tx) => {
    const [game] = await tx
      .select()
      .from(games)
      .where(eq(games.id, params.gameId))
      .for('update');
    if (!game) return { status: 'skipped' as const, reason: 'game_not_found' };
    if (game.turnNumber !== params.turnNumber) {
      return { status: 'skipped' as const, reason: 'turn_changed' };
    }
    if (game.phase !== 'collecting') {
      return { status: 'skipped' as const, reason: `phase_${game.phase}` };
    }
    if (game.deadlineAt && now.getTime() < game.deadlineAt.getTime()) {
      return { status: 'early' as const, deadlineAt: game.deadlineAt };
    }
    const theme = themes.get(game.themeId, game.themeVersion);
    const sealed = await createSealedResolution(tx, game, theme, now);
    const stateVersion = game.stateVersion + 1;
    await tx
      .update(games)
      .set({ phase: 'resolving', deadlineAt: null, stateVersion, updatedAt: now })
      .where(eq(games.id, game.id));
    await insertOutboxEvent(
      tx,
      game.id,
      { type: 'turn.resolving', turnNumber: game.turnNumber, stateVersion },
      now,
    );
    return {
      status: 'sealed' as const,
      stateVersion,
      resolutionId: sealed.resolutionId,
    };
  });

  if (outcome.status === 'early') {
    return {
      status: 'early',
      gameId: params.gameId,
      turnNumber: params.turnNumber,
      deadlineAt: outcome.deadlineAt.toISOString(),
    };
  }
  if (outcome.status === 'skipped') {
    return {
      status: 'skipped',
      gameId: params.gameId,
      turnNumber: params.turnNumber,
      reason: outcome.reason,
    };
  }
  return {
    status: 'sealed',
    gameId: params.gameId,
    turnNumber: params.turnNumber,
    stateVersion: outcome.stateVersion,
    resolutionId: outcome.resolutionId,
  };
}

export async function retryFailedTurn(
  db: AppDb,
  params: { gameId: string; turnNumber?: number },
  now: Date = new Date(),
): Promise<{ retried: true; turnNumber: number; stateVersion: number; resolutionId: string }> {
  return db.transaction(async (tx) => {
    const [game] = await tx
      .select()
      .from(games)
      .where(eq(games.id, params.gameId))
      .for('update');
    if (!game) throw new Error(`Game ${params.gameId} not found`);
    const turnNumber = params.turnNumber ?? game.turnNumber;
    if (turnNumber !== game.turnNumber) {
      throw new Error(`Turn ${turnNumber} is not the current turn (${game.turnNumber})`);
    }
    if (game.phase !== 'failed') {
      throw new Error(`Game is in phase "${game.phase}", only FAILED turns can be retried`);
    }
    const [resolution] = await tx
      .select()
      .from(turnResolutions)
      .where(
        and(
          eq(turnResolutions.gameId, params.gameId),
          eq(turnResolutions.turnNumber, turnNumber),
        ),
      )
      .for('update');
    if (!resolution) throw new Error(`No turn resolution found for turn ${turnNumber}`);
    if (resolution.status === 'succeeded') {
      throw new Error(`Turn ${turnNumber} is already settled`);
    }
    const stateVersion = game.stateVersion + 1;
    await tx
      .update(games)
      .set({ phase: 'resolving', deadlineAt: null, stateVersion, updatedAt: now })
      .where(eq(games.id, params.gameId));
    await tx
      .update(turnResolutions)
      .set({
        status: 'pending',
        lastError: null,
        completedAt: null,
        startedAt: null,
        updatedAt: now,
      })
      .where(eq(turnResolutions.id, resolution.id));
    await insertOutboxEvent(
      tx,
      params.gameId,
      { type: 'turn.resolving', turnNumber, stateVersion },
      now,
    );
    return {
      retried: true as const,
      turnNumber,
      stateVersion,
      resolutionId: resolution.id,
    };
  });
}

export async function findDueCollectingTurns(
  db: AppDb,
  now: Date,
  limit = 20,
): Promise<Array<{ gameId: string; turnNumber: number }>> {
  const rows = await db
    .select({ gameId: games.id, turnNumber: games.turnNumber })
    .from(games)
    .where(and(eq(games.phase, 'collecting'), lte(games.deadlineAt, now)))
    .orderBy(asc(games.deadlineAt))
    .limit(limit);
  return rows;
}

export async function findPendingResolutions(
  db: AppDb,
  options: { staleBefore?: Date; limit?: number } = {},
): Promise<Array<{ gameId: string; turnNumber: number }>> {
  const staleBefore = options.staleBefore ?? new Date(Date.now() - 120_000);
  const statusCondition = or(
    eq(turnResolutions.status, 'pending'),
    and(eq(turnResolutions.status, 'processing'), lt(turnResolutions.updatedAt, staleBefore)),
  );
  const rows = await db
    .select({
      gameId: turnResolutions.gameId,
      turnNumber: turnResolutions.turnNumber,
    })
    .from(turnResolutions)
    .innerJoin(games, eq(games.id, turnResolutions.gameId))
    .where(
      and(
        statusCondition,
        eq(games.phase, 'resolving'),
        eq(games.turnNumber, turnResolutions.turnNumber),
      ),
    )
    .orderBy(asc(turnResolutions.updatedAt))
    .limit(options.limit ?? 20);
  return rows;
}
