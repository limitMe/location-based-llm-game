import { and, asc, desc, eq, inArray, isNotNull, lt } from 'drizzle-orm';
import type { GameSnapshotResponse } from '@geo/contracts';
import {
  cities,
  devices,
  games,
  historyEntries,
  items,
  players,
  turnOrders,
  turnParticipants,
  units,
  type AppDb,
} from '@geo/db';
import { ThemeNotFoundError, type ThemeRegistry } from '@geo/themes';
import { AppError } from '../errors.js';
import {
  cloneCurrentState,
  toCityDTO,
  toHistoryEntryDTO,
  toIso,
  toItemDTO,
  toPlayerDTO,
  toUnitDTO,
} from '../serializers.js';

export interface SnapshotParams {
  gameId: string;
  deviceId: string;
  playerId: string;
  historyLimit?: number;
  historyBeforeTurn?: number;
}

/**
 * Build the single source of truth the browser renders. Identity secrets
 * (fences, credentials, pairing codes) never enter this payload.
 */
export async function buildSnapshot(
  db: AppDb,
  themes: ThemeRegistry,
  params: SnapshotParams,
): Promise<GameSnapshotResponse> {
  const [game] = await db.select().from(games).where(eq(games.id, params.gameId)).limit(1);
  if (!game) throw new AppError('GAME_NOT_FOUND');

  const [device] = await db.select().from(devices).where(eq(devices.id, params.deviceId)).limit(1);
  if (!device) throw new AppError('UNAUTHENTICATED');
  if (device.revokedAt) throw new AppError('DEVICE_REVOKED');

  const [me] = await db
    .select()
    .from(players)
    .where(and(eq(players.id, params.playerId), eq(players.gameId, params.gameId)))
    .limit(1);
  if (!me) throw new AppError('DEVICE_UNBOUND');

  let themeDefinition;
  try {
    themeDefinition = themes.get(game.themeId, game.themeVersion);
  } catch (error) {
    if (error instanceof ThemeNotFoundError) {
      throw new AppError('INTERNAL_ERROR', '游戏绑定的主题包不存在');
    }
    throw error;
  }

  const [playerRows, cityRows, unitRows, itemRows] = await Promise.all([
    db.select().from(players).where(eq(players.gameId, params.gameId)).orderBy(asc(players.id)),
    db.select().from(cities).where(eq(cities.gameId, params.gameId)).orderBy(asc(cities.id)),
    db.select().from(units).where(eq(units.gameId, params.gameId)).orderBy(asc(units.id)),
    db.select().from(items).where(eq(items.gameId, params.gameId)).orderBy(asc(items.id)),
  ]);

  const historyLimit = params.historyLimit ?? 20;
  const historyConditions = [eq(historyEntries.gameId, params.gameId)];
  if (params.historyBeforeTurn !== undefined) {
    historyConditions.push(lt(historyEntries.turnNumber, params.historyBeforeTurn));
  }
  const historyRows = await db
    .select()
    .from(historyEntries)
    .where(and(...historyConditions))
    .orderBy(desc(historyEntries.turnNumber))
    .limit(historyLimit + 1);
  const hasMoreHistory = historyRows.length > historyLimit;
  const historyPage = historyRows.slice(0, historyLimit);
  const formatGameTime = (gameTime: string) => {
    try {
      return themeDefinition.calendar.format(gameTime);
    } catch {
      return gameTime;
    }
  };
  const history = historyPage.map((row) => toHistoryEntryDTO(row, formatGameTime));

  const activePlayers = playerRows.filter((player) => player.status === 'active');
  let participantIds = activePlayers.map((player) => player.id);
  if (game.phase !== 'frozen') {
    // Once collecting/resolving/failed starts, the participant set is fixed.
    const participantRows = await db
      .select({ playerId: turnParticipants.playerId })
      .from(turnParticipants)
      .where(
        and(
          eq(turnParticipants.gameId, params.gameId),
          eq(turnParticipants.turnNumber, game.turnNumber),
        ),
      );
    if (participantRows.length > 0) {
      participantIds = participantRows.map((row) => row.playerId);
    }
  }

  const [myOrderRow] = await db
    .select()
    .from(turnOrders)
    .where(
      and(
        eq(turnOrders.gameId, params.gameId),
        eq(turnOrders.turnNumber, game.turnNumber),
        eq(turnOrders.playerId, me.id),
      ),
    )
    .limit(1);

  let confirmedCount = 0;
  if (participantIds.length > 0) {
    const confirmedRows = await db
      .select({ playerId: turnOrders.playerId })
      .from(turnOrders)
      .where(
        and(
          eq(turnOrders.gameId, params.gameId),
          eq(turnOrders.turnNumber, game.turnNumber),
          isNotNull(turnOrders.confirmedAt),
          inArray(turnOrders.playerId, participantIds),
        ),
      );
    confirmedCount = confirmedRows.length;
  }

  return {
    stateVersion: game.stateVersion,
    serverTime: new Date().toISOString(),
    game: {
      id: game.id,
      title: game.title,
      themeId: game.themeId,
      themeVersion: game.themeVersion,
      gameTime: game.gameTime,
      gameTimeLabel: formatGameTime(game.gameTime),
      turnNumber: game.turnNumber,
      phase: game.phase,
      deadlineAt: toIso(game.deadlineAt),
    },
    theme: structuredClone(themeDefinition.manifest),
    me: {
      player: toPlayerDTO(me),
      deviceId: device.id,
      deviceLabel: device.label,
    },
    players: playerRows.map(toPlayerDTO),
    cities: cityRows.map(toCityDTO),
    units: unitRows.map(toUnitDTO),
    items: itemRows.map(toItemDTO),
    currentState: cloneCurrentState(game.currentState),
    history: {
      entries: history,
      nextBeforeTurn:
        hasMoreHistory && historyPage.length > 0
          ? historyPage[historyPage.length - 1]!.turnNumber
          : null,
    },
    turn: {
      number: game.turnNumber,
      phase: game.phase,
      deadlineAt: toIso(game.deadlineAt),
      maxOrderChars: game.config.maxOrderChars,
      confirmation: {
        confirmed: confirmedCount,
        total: participantIds.length,
      },
      myOrder: {
        revision: myOrderRow?.revision ?? 0,
        orders: myOrderRow?.orders ?? [],
        confirmedAt: myOrderRow ? toIso(myOrderRow.confirmedAt) : null,
        confirmedOrders: myOrderRow?.confirmedOrders ?? null,
      },
    },
  };
}
