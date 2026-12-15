import { and, asc, desc, eq, inArray, isNotNull, lt } from 'drizzle-orm';
import type {
  CityDTO,
  HistoryEntryDTO,
  ItemDTO,
  PlayerDTO,
  UnitDTO,
} from '@geo/contracts';
import { sha256Hex, uuidv7 } from '@geo/core';
import {
  cities,
  historyEntries,
  items,
  players,
  turnOrders,
  turnParticipants,
  turnResolutions,
  units,
  type GameRow,
} from '@geo/db';
import type { ThemeDefinition } from '@geo/themes';
import { stableStringify } from './stable.js';
import type {
  ConfirmedOrderSnapshot,
  HistorySummarySnapshot,
  Tx,
  TurnInputSnapshot,
} from './types.js';

function toPlayerDTO(row: typeof players.$inferSelect): PlayerDTO {
  return {
    id: row.id,
    gameId: row.gameId,
    name: row.name,
    description: row.description,
    rankLevel: row.rankLevel,
    rankTitle: row.rankTitle,
    avatarAssetId: row.avatarAssetId,
    status: row.status,
    attributes: row.attributes ?? {},
    createdTurn: row.createdTurn,
    updatedTurn: row.updatedTurn,
  };
}
function toCityDTO(row: typeof cities.$inferSelect): CityDTO {
  return {
    id: row.id,
    gameId: row.gameId,
    name: row.name,
    description: row.description,
    attributes: row.attributes ?? {},
    isCapital: row.isCapital,
    ownerPlayerId: row.ownerPlayerId,
    lat: row.lat,
    lng: row.lng,
    createdTurn: row.createdTurn,
    updatedTurn: row.updatedTurn,
  };
}
function toUnitDTO(row: typeof units.$inferSelect): UnitDTO {
  return {
    id: row.id,
    gameId: row.gameId,
    name: row.name,
    description: row.description,
    attributes: row.attributes ?? {},
    type: row.type,
    controllerPlayerId: row.controllerPlayerId,
    locationCityId: row.locationCityId,
    lat: row.lat,
    lng: row.lng,
    createdTurn: row.createdTurn,
    updatedTurn: row.updatedTurn,
  };
}
function toItemDTO(row: typeof items.$inferSelect): ItemDTO {
  return {
    id: row.id,
    gameId: row.gameId,
    name: row.name,
    description: row.description,
    attributes: row.attributes ?? {},
    rarity: row.rarity,
    quantity: row.quantity,
    holder: row.holderType && row.holderId ? { type: row.holderType, id: row.holderId } : null,
    createdTurn: row.createdTurn,
    updatedTurn: row.updatedTurn,
  };
}

function formatGameTime(theme: ThemeDefinition, gameTime: string): string {
  try {
    return theme.calendar.format(gameTime);
  } catch {
    return gameTime;
  }
}

/**
 * Freeze all resolution input for the current turn into a unique
 * turn_resolutions row. The caller holds the game row lock and is responsible
 * for moving games.phase to 'resolving' in the same transaction.
 */
export async function createSealedResolution(
  tx: Tx,
  game: GameRow,
  theme: ThemeDefinition,
  now: Date,
): Promise<{ resolutionId: string; snapshot: TurnInputSnapshot; inputHash: string }> {
  const [playerRows, cityRows, unitRows, itemRows] = await Promise.all([
    tx.select().from(players).where(eq(players.gameId, game.id)).orderBy(asc(players.id)),
    tx.select().from(cities).where(eq(cities.gameId, game.id)).orderBy(asc(cities.id)),
    tx.select().from(units).where(eq(units.gameId, game.id)).orderBy(asc(units.id)),
    tx.select().from(items).where(eq(items.gameId, game.id)).orderBy(asc(items.id)),
  ]);
  const playerDTOs = playerRows.map(toPlayerDTO);
  const cityDTOs = cityRows.map(toCityDTO);
  const unitDTOs = unitRows.map(toUnitDTO);
  const itemDTOs = itemRows.map(toItemDTO);
  const playerById = new Map(playerDTOs.map((player) => [player.id, player]));
  const unitById = new Map(unitDTOs.map((unit) => [unit.id, unit]));

  if (!playerDTOs.some((player) => player.status === 'active')) {
    throw new Error('Cannot seal a turn without any active participants');
  }

  const maxHistoryFull = game.config.maxHistoryFull;
  const recentDesc = await tx
    .select()
    .from(historyEntries)
    .where(eq(historyEntries.gameId, game.id))
    .orderBy(desc(historyEntries.turnNumber))
    .limit(maxHistoryFull);
  const recentRows = [...recentDesc].reverse();
  const format = (value: string) => formatGameTime(theme, value);
  const recent: HistoryEntryDTO[] = recentRows.map((row) => ({
    id: row.id,
    gameId: row.gameId,
    turn: row.turnNumber,
    gameTime: row.gameTime,
    gameTimeLabel: format(row.gameTime),
    summary: row.summary,
    narrative: row.narrative,
    events: row.events ?? [],
    orderResults: row.orderResults ?? [],
    createdAt: row.createdAt.toISOString(),
  }));
  let olderSummaries: HistorySummarySnapshot[] = [];
  if (recentRows.length > 0) {
    const oldestTurn = recentRows[0]!.turnNumber;
    const olderRows = await tx
      .select({
        turnNumber: historyEntries.turnNumber,
        gameTime: historyEntries.gameTime,
        summary: historyEntries.summary,
      })
      .from(historyEntries)
      .where(
        and(eq(historyEntries.gameId, game.id), lt(historyEntries.turnNumber, oldestTurn)),
      )
      .orderBy(asc(historyEntries.turnNumber))
      .limit(500);
    olderSummaries = olderRows.map((row) => ({
      turn: row.turnNumber,
      gameTime: row.gameTime,
      gameTimeLabel: format(row.gameTime),
      summary: row.summary,
    }));
  }

  const participantRows = await tx
    .select({ playerId: turnParticipants.playerId })
    .from(turnParticipants)
    .where(
      and(
        eq(turnParticipants.gameId, game.id),
        eq(turnParticipants.turnNumber, game.turnNumber),
      ),
    );
  const participantIds =
    participantRows.length > 0
      ? participantRows.map((row) => row.playerId)
      : playerDTOs.filter((player) => player.status === 'active').map((player) => player.id);
  const participantSet = new Set(participantIds);

  const orderRows =
    participantIds.length > 0
      ? await tx
          .select()
          .from(turnOrders)
          .where(
            and(
              eq(turnOrders.gameId, game.id),
              eq(turnOrders.turnNumber, game.turnNumber),
              isNotNull(turnOrders.confirmedAt),
              inArray(turnOrders.playerId, participantIds),
            ),
          )
          .orderBy(asc(turnOrders.id))
      : [];

  const orders: ConfirmedOrderSnapshot[] = [];
  for (const row of orderRows) {
    if (!participantSet.has(row.playerId)) continue;
    const confirmed = row.confirmedOrders ?? [];
    if (confirmed.length === 0) continue;
    const player = playerById.get(row.playerId);
    if (!player) throw new Error(`Confirmed orders reference unknown player ${row.playerId}`);
    for (const draft of confirmed) {
      const unit = unitById.get(draft.unitId);
      if (!unit) {
        throw new Error(`Confirmed order ${draft.orderId} references missing unit ${draft.unitId}`);
      }
      orders.push({
        orderId: draft.orderId,
        playerId: player.id,
        playerName: player.name,
        unitId: unit.id,
        unit: { ...unit, attributes: { ...unit.attributes } },
        text: draft.text,
      });
    }
  }
  orders.sort((a, b) => a.orderId.localeCompare(b.orderId));
  if (orders.length === 0) {
    throw new Error('Cannot seal a turn without at least one non-empty confirmed order');
  }

  const next = theme.calendar.step(game.gameTime, game.config.turnStep);
  const snapshot: TurnInputSnapshot = {
    schemaVersion: 1,
    gameId: game.id,
    gameTitle: game.title,
    themeId: game.themeId,
    themeVersion: game.themeVersion,
    turnNumber: game.turnNumber,
    gameTime: game.gameTime,
    gameTimeLabel: format(game.gameTime),
    nextGameTime: next.gameTime,
    nextGameTimeLabel: next.label,
    config: {
      turnStep: { ...game.config.turnStep },
      realTurnCapSeconds: game.config.realTurnCapSeconds,
      maxOrderChars: game.config.maxOrderChars,
      maxRepairAttempts: game.config.maxRepairAttempts,
      maxHistoryFull: game.config.maxHistoryFull,
      houseRules: game.config.houseRules,
    },
    currentState: {
      narrative: game.currentState.narrative ?? '',
      keyFacts: [...(game.currentState.keyFacts ?? [])],
      openThreads: [...(game.currentState.openThreads ?? [])],
      updatedAtTurn: game.currentState.updatedAtTurn ?? 0,
    },
    entities: {
      players: playerDTOs,
      cities: cityDTOs,
      units: unitDTOs,
      items: itemDTOs,
    },
    history: { recent, olderSummaries },
    orders,
    createdAt: now.toISOString(),
  };

  const inputHash = sha256Hex(stableStringify(snapshot));
  const resolutionId = uuidv7(now.getTime());
  await tx.insert(turnResolutions).values({
    id: resolutionId,
    gameId: game.id,
    turnNumber: game.turnNumber,
    status: 'pending',
    inputSnapshot: snapshot,
    inputHash,
    attemptCount: 0,
    lastError: null,
    result: null,
    modelProfileId: game.config.modelProfileId,
    startedAt: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });

  return { resolutionId, snapshot, inputHash };
}
