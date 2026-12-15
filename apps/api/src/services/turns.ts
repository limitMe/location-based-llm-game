import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import type {
  ConfirmOrdersResponse,
  DraftOrder,
  OrderDraftResponse,
} from '@geo/contracts';
import { uuidv7 } from '@geo/core';
import {
  createSealedResolution,
  type PendingJob,
} from '@geo/engine';
import {
  games,
  players,
  turnOrders,
  turnParticipants,
  units,
  type AppDb,
  type GameRow,
  type TurnOrderRow,
} from '@geo/db';
import type { ThemeRegistry } from '@geo/themes';
import { AppError } from '../errors.js';
import type { DomainEffect } from '../effects.js';
import type { Tx, WorkOutcome } from '../idempotency.js';

export function parseIfMatchHeader(
  header: string | string[] | undefined,
): number {
  const raw = Array.isArray(header) ? header[0] : header;
  if (raw === undefined || raw.trim() === '') {
    throw new AppError('VALIDATION_ERROR', '缺少 If-Match 请求头', {
      issues: [{ path: 'header.if-match', message: 'is required (draft revision)' }],
    });
  }
  const match = /^(?:W\/)?"?(\d+)"?$/.exec(raw.trim());
  if (!match) {
    throw new AppError('VALIDATION_ERROR', 'If-Match 请求头格式不合法', {
      issues: [{ path: 'header.if-match', message: 'must be a non-negative integer revision' }],
    });
  }
  return Number(match[1]);
}

async function validateDraftOrders(
  tx: Tx,
  game: GameRow,
  playerId: string,
  input: DraftOrder[],
): Promise<DraftOrder[]> {
  const issues: Array<{ path: string; message: string }> = [];
  const seenOrderIds = new Set<string>();
  const seenUnits = new Set<string>();
  const unitRows = await tx.select().from(units).where(eq(units.gameId, game.id));
  const unitById = new Map(unitRows.map((unit) => [unit.id, unit]));
  const maxChars = game.config.maxOrderChars;
  const normalized: DraftOrder[] = [];

  for (let index = 0; index < input.length; index += 1) {
    const order = input[index]!;
    const text = order.text.trim();
    if (text.length === 0) {
      issues.push({ path: `orders.${index}.text`, message: '指令不能为空；空指令集合表示本回合待命' });
    }
    if (Array.from(text).length > maxChars) {
      issues.push({
        path: `orders.${index}.text`,
        message: `指令长度不能超过 ${maxChars} 字`,
      });
    }
    if (seenOrderIds.has(order.orderId)) {
      issues.push({ path: `orders.${index}.orderId`, message: 'orderId 不能重复' });
    }
    seenOrderIds.add(order.orderId);
    if (seenUnits.has(order.unitId)) {
      issues.push({ path: `orders.${index}.unitId`, message: '同一单位每回合最多一条指令' });
    }
    seenUnits.add(order.unitId);
    const unit = unitById.get(order.unitId);
    if (!unit) {
      issues.push({ path: `orders.${index}.unitId`, message: '目标单位不存在' });
    } else if (unit.controllerPlayerId !== playerId) {
      issues.push({ path: `orders.${index}.unitId`, message: '只能指挥自己的单位' });
    }
    normalized.push({ orderId: order.orderId, unitId: order.unitId, text });
  }
  if (issues.length > 0) {
    throw new AppError('VALIDATION_ERROR', '草稿指令校验失败', { issues });
  }
  return normalized;
}

function isStandbyConfirmed(row: TurnOrderRow | null | undefined): boolean {
  return Boolean(row && row.confirmedAt !== null && (row.confirmedOrders?.length ?? 0) === 0);
}

/**
 * PUT /turns/{turn}/orders/me — replace the whole draft with optimistic lock.
 * Draft writes do not increment stateVersion and never emit SSE events.
 */
export async function putMyOrders(
  db: AppDb,
  params: {
    gameId: string;
    turnNumber: number;
    playerId: string;
    revision: number;
    orders: DraftOrder[];
    now?: Date;
  },
): Promise<OrderDraftResponse> {
  const now = params.now ?? new Date();
  return db.transaction(async (tx) => {
    const [game] = await tx
      .select()
      .from(games)
      .where(eq(games.id, params.gameId))
      .for('update');
    if (!game) throw new AppError('GAME_NOT_FOUND');

    if (params.turnNumber !== game.turnNumber) {
      throw new AppError('TURN_CLOSED', `第 ${params.turnNumber} 回合已关闭，当前回合为 ${game.turnNumber}`);
    }
    if (game.phase !== 'frozen' && game.phase !== 'collecting') {
      throw new AppError('TURN_CLOSED', '回合正在裁决或已失败，不能修改草稿');
    }
    if (game.phase === 'collecting' && !(await isParticipant(tx, game.id, game.turnNumber, params.playerId))) {
      throw new AppError('TURN_CLOSED', '本回合参与者已固定，你将从下一回合开始参与');
    }

    const [player] = await tx
      .select()
      .from(players)
      .where(and(eq(players.id, params.playerId), eq(players.gameId, game.id)))
      .limit(1);
    if (!player || player.status !== 'active') {
      throw new AppError('DEVICE_UNBOUND', '玩家席位不存在或未启用');
    }

    const [row] = await tx
      .select()
      .from(turnOrders)
      .where(
        and(
          eq(turnOrders.gameId, game.id),
          eq(turnOrders.turnNumber, game.turnNumber),
          eq(turnOrders.playerId, params.playerId),
        ),
      )
      .for('update');

    const currentRevision = row?.revision ?? 0;
    if (params.revision !== currentRevision) {
      throw new AppError('REVISION_CONFLICT', `草稿版本冲突，最新版本为 ${currentRevision}`, {
        issues: [{ path: 'header.if-match', message: `latest revision is ${currentRevision}` }],
      });
    }

    if (row && row.confirmedAt !== null) {
      if (game.phase === 'collecting' || !isStandbyConfirmed(row)) {
        throw new AppError('TURN_CLOSED', '已确认的指令已锁定，不能修改');
      }
      // Frozen-phase standby confirmation can be replaced by a new draft.
    }

    const normalized = await validateDraftOrders(tx, game, params.playerId, params.orders);
    const newRevision = currentRevision + 1;

    if (row) {
      await tx
        .update(turnOrders)
        .set({
          orders: normalized,
          revision: newRevision,
          confirmedAt: null,
          confirmedOrders: null,
          confirmedRevision: null,
          updatedAt: now,
        })
        .where(eq(turnOrders.id, row.id));
    } else {
      await tx.insert(turnOrders).values({
        id: uuidv7(now.getTime()),
        gameId: game.id,
        turnNumber: game.turnNumber,
        playerId: params.playerId,
        orders: normalized,
        revision: newRevision,
        confirmedAt: null,
        confirmedOrders: null,
        confirmedRevision: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    return {
      turnNumber: game.turnNumber,
      revision: newRevision,
      orders: normalized,
      confirmedAt: null,
      confirmedOrders: null,
      maxOrderChars: game.config.maxOrderChars,
    };
  });
}

async function upsertConfirmation(
  tx: Tx,
  params: {
    gameId: string;
    turnNumber: number;
    playerId: string;
    row: TurnOrderRow | undefined;
    orders: DraftOrder[];
    revision: number;
    now: Date;
  },
): Promise<void> {
  if (params.row) {
    await tx
      .update(turnOrders)
      .set({
        confirmedAt: params.now,
        confirmedOrders: params.orders,
        confirmedRevision: params.revision,
        updatedAt: params.now,
      })
      .where(eq(turnOrders.id, params.row.id));
  } else {
    await tx.insert(turnOrders).values({
      id: uuidv7(params.now.getTime()),
      gameId: params.gameId,
      turnNumber: params.turnNumber,
      playerId: params.playerId,
      orders: params.orders,
      revision: params.revision,
      confirmedAt: params.now,
      confirmedOrders: params.orders,
      confirmedRevision: params.revision,
      createdAt: params.now,
      updatedAt: params.now,
    });
  }
}

async function countConfirmed(
  tx: Tx,
  gameId: string,
  turnNumber: number,
  playerIds: string[],
): Promise<number> {
  if (playerIds.length === 0) return 0;
  const rows = await tx
    .select({ playerId: turnOrders.playerId })
    .from(turnOrders)
    .where(
      and(
        eq(turnOrders.gameId, gameId),
        eq(turnOrders.turnNumber, turnNumber),
        isNotNull(turnOrders.confirmedAt),
        inArray(turnOrders.playerId, playerIds),
      ),
    );
  return rows.length;
}

async function isParticipant(
  tx: Tx,
  gameId: string,
  turnNumber: number,
  playerId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ playerId: turnParticipants.playerId })
    .from(turnParticipants)
    .where(
      and(
        eq(turnParticipants.gameId, gameId),
        eq(turnParticipants.turnNumber, turnNumber),
        eq(turnParticipants.playerId, playerId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

function confirmationResponse(params: {
  game: GameRow;
  phase: GameRow['phase'];
  deadlineAt: Date | null;
  revision: number;
  orders: DraftOrder[];
  confirmedAt: Date;
  confirmedCount: number;
  total: number;
  stateVersion: number;
  now: Date;
}): ConfirmOrdersResponse {
  return {
    turnNumber: params.game.turnNumber,
    phase: params.phase,
    deadlineAt: params.deadlineAt ? params.deadlineAt.toISOString() : null,
    confirmation: { confirmed: params.confirmedCount, total: params.total },
    myOrder: {
      revision: params.revision,
      orders: params.orders,
      confirmedAt: params.confirmedAt.toISOString(),
      confirmedOrders: params.orders,
    },
    stateVersion: params.stateVersion,
    serverTime: params.now.toISOString(),
  };
}

/**
 * POST /turns/{turn}/orders/me/confirm (runs under the game row lock and
 * idempotency cache). Locks the current draft revision and may transition
 * FROZEN -> COLLECTING and/or COLLECTING -> RESOLVING.
 */
export async function confirmMyOrdersInTx(
  tx: Tx,
  game: GameRow,
  themes: ThemeRegistry,
  params: {
    turnNumber: number;
    playerId: string;
    revision: number;
    now: Date;
  },
): Promise<WorkOutcome> {
  const { playerId, revision, now } = params;
  if (params.turnNumber !== game.turnNumber) {
    throw new AppError('TURN_CLOSED', `第 ${params.turnNumber} 回合已关闭，当前回合为 ${game.turnNumber}`);
  }
  if (game.phase !== 'frozen' && game.phase !== 'collecting') {
    throw new AppError('TURN_CLOSED', '回合正在裁决或已失败，不能确认指令');
  }
  if (game.phase === 'collecting' && !(await isParticipant(tx, game.id, game.turnNumber, playerId))) {
    throw new AppError('TURN_CLOSED', '本回合参与者已固定，你将从下一回合开始参与');
  }

  const [player] = await tx
    .select()
    .from(players)
    .where(and(eq(players.id, playerId), eq(players.gameId, game.id)))
    .limit(1);
  if (!player || player.status !== 'active') {
    throw new AppError('DEVICE_UNBOUND', '玩家席位不存在或未启用');
  }

  const [row] = await tx
    .select()
    .from(turnOrders)
    .where(
      and(
        eq(turnOrders.gameId, game.id),
        eq(turnOrders.turnNumber, game.turnNumber),
        eq(turnOrders.playerId, playerId),
      ),
    )
    .for('update');

  const currentRevision = row?.revision ?? 0;
  if (revision !== currentRevision) {
    throw new AppError('REVISION_CONFLICT', `草稿版本冲突，最新版本为 ${currentRevision}`, {
      issues: [{ path: 'revision', message: `latest revision is ${currentRevision}` }],
    });
  }
  if (row && row.confirmedAt !== null) {
    if (game.phase === 'collecting') {
      throw new AppError('TURN_CLOSED', '本回合已进入收集阶段，你的确认已锁定');
    }
    throw new AppError('TURN_CLOSED', '你已确认待命；请先修改草稿再重新确认');
  }

  const draftOrders = row?.orders ?? [];
  await upsertConfirmation(tx, {
    gameId: game.id,
    turnNumber: game.turnNumber,
    playerId,
    row,
    orders: draftOrders,
    revision,
    now,
  });

  const confirmationKind: 'standby' | 'orders' = draftOrders.length > 0 ? 'orders' : 'standby';
  const effects: DomainEffect[] = [];
  const jobs: PendingJob[] = [];
  const stateVersion = game.stateVersion + 1;

  const activePlayers = await tx
    .select({ id: players.id })
    .from(players)
    .where(and(eq(players.gameId, game.id), eq(players.status, 'active')));
  const activeIds = activePlayers.map((entry) => entry.id);
  if (!activeIds.includes(playerId)) {
    throw new AppError('DEVICE_UNBOUND', '玩家席位未启用');
  }

  let finalPhase: GameRow['phase'];
  let finalDeadlineAt: Date | null;
  let targetIds: string[];

  if (game.phase === 'frozen') {
    if (draftOrders.length === 0) {
      // Empty confirmation = standby: no clock, no participants snapshot yet.
      targetIds = activeIds;
      const confirmedCount = await countConfirmed(tx, game.id, game.turnNumber, activeIds);
      finalPhase = 'frozen';
      finalDeadlineAt = null;
      await tx
        .update(games)
        .set({ stateVersion, updatedAt: now })
        .where(eq(games.id, game.id));
      effects.push({
        type: 'event',
        gameId: game.id,
        event: {
          type: 'orders.confirmed',
          turnNumber: game.turnNumber,
          playerId,
          confirmedCount,
          totalCount: activeIds.length,
          confirmationKind,
          stateVersion,
        },
      });
      return {
        status: 200,
        body: confirmationResponse({
          game,
          phase: finalPhase,
          deadlineAt: finalDeadlineAt,
          revision,
          orders: draftOrders,
          confirmedAt: now,
          confirmedCount,
          total: activeIds.length,
          stateVersion,
          now,
        }),
        effects,
        jobs,
      };
    }

    // First non-empty confirmation starts the real-world clock and locks the
    // participant set for this turn.
    targetIds = activeIds;
    await tx
      .insert(turnParticipants)
      .values(
        activeIds.map((id) => ({
          gameId: game.id,
          turnNumber: game.turnNumber,
          playerId: id,
          joinedAt: now,
        })),
      )
      .onConflictDoNothing();
    const deadlineAt = new Date(now.getTime() + game.config.realTurnCapSeconds * 1000);
    const confirmedCount = await countConfirmed(tx, game.id, game.turnNumber, activeIds);
    effects.push({
      type: 'event',
      gameId: game.id,
      event: {
        type: 'orders.confirmed',
        turnNumber: game.turnNumber,
        playerId,
        confirmedCount,
        totalCount: activeIds.length,
        confirmationKind,
        stateVersion,
      },
    });
    effects.push({
      type: 'event',
      gameId: game.id,
      event: {
        type: 'turn.collecting',
        turnNumber: game.turnNumber,
        deadlineAt: deadlineAt.toISOString(),
        stateVersion,
      },
    });

    if (confirmedCount === activeIds.length) {
      const theme = themes.get(game.themeId, game.themeVersion);
      await createSealedResolution(tx, game, theme, now);
      finalPhase = 'resolving';
      finalDeadlineAt = null;
      effects.push({
        type: 'event',
        gameId: game.id,
        event: {
          type: 'turn.resolving',
          turnNumber: game.turnNumber,
          stateVersion,
        },
      });
      jobs.push({ type: 'enqueue-resolution', gameId: game.id, turnNumber: game.turnNumber });
    } else {
      finalPhase = 'collecting';
      finalDeadlineAt = deadlineAt;
      jobs.push({
        type: 'schedule-deadline',
        gameId: game.id,
        turnNumber: game.turnNumber,
        deadlineAt: deadlineAt.toISOString(),
      });
    }

    await tx
      .update(games)
      .set({ phase: finalPhase, deadlineAt: finalDeadlineAt, stateVersion, updatedAt: now })
      .where(eq(games.id, game.id));
    return {
      status: 200,
      body: confirmationResponse({
        game,
        phase: finalPhase,
        deadlineAt: finalDeadlineAt,
        revision,
        orders: draftOrders,
        confirmedAt: now,
        confirmedCount,
        total: activeIds.length,
        stateVersion,
        now,
      }),
      effects,
      jobs,
    };
  }

  // phase === 'collecting'
  const participantRows = await tx
    .select({ playerId: turnParticipants.playerId })
    .from(turnParticipants)
    .where(
      and(
        eq(turnParticipants.gameId, game.id),
        eq(turnParticipants.turnNumber, game.turnNumber),
      ),
    );
  targetIds = participantRows.length > 0 ? participantRows.map((row) => row.playerId) : activeIds;
  const total = targetIds.length;
  const confirmedCount = await countConfirmed(tx, game.id, game.turnNumber, targetIds);
  effects.push({
    type: 'event',
    gameId: game.id,
    event: {
      type: 'orders.confirmed',
      turnNumber: game.turnNumber,
      playerId,
      confirmedCount,
      totalCount: total,
      confirmationKind,
      stateVersion,
    },
  });

  if (confirmedCount === total) {
    const theme = themes.get(game.themeId, game.themeVersion);
    await createSealedResolution(tx, game, theme, now);
    finalPhase = 'resolving';
    finalDeadlineAt = null;
    effects.push({
      type: 'event',
      gameId: game.id,
      event: {
        type: 'turn.resolving',
        turnNumber: game.turnNumber,
        stateVersion,
      },
    });
    jobs.push({ type: 'enqueue-resolution', gameId: game.id, turnNumber: game.turnNumber });
  } else {
    finalPhase = 'collecting';
    finalDeadlineAt = game.deadlineAt;
  }

  await tx
    .update(games)
    .set({ phase: finalPhase, deadlineAt: finalDeadlineAt, stateVersion, updatedAt: now })
    .where(eq(games.id, game.id));
  return {
    status: 200,
    body: confirmationResponse({
      game,
      phase: finalPhase,
      deadlineAt: finalDeadlineAt,
      revision,
      orders: draftOrders,
      confirmedAt: now,
      confirmedCount,
      total,
      stateVersion,
      now,
    }),
    effects,
    jobs,
  };
}


