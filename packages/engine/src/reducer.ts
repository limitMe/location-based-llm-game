import { and, eq } from 'drizzle-orm';
import type {
  OrderResult,
  TurnResolutionProposal,
} from '@geo/contracts';
import { uuidv7 } from '@geo/core';
import { cities, historyEntries, items, players, units } from '@geo/db';
import type { ThemeDefinition } from '@geo/themes';
import type { Reduction, TurnInputSnapshot, Tx, WorkingState } from './types.js';
import { simulateOperations } from './validation.js';

function rewriteCreatedRefs(
  state: WorkingState,
  created: Array<{ kind: 'unit' | 'item'; placeholderId: string }>,
  nowMs: number,
): Reduction['created'] {
  const idMap = new Map<string, string>();
  for (const entry of created) {
    if (!idMap.has(entry.placeholderId)) idMap.set(entry.placeholderId, uuidv7(nowMs));
  }
  const mapId = (id: string) => idMap.get(id) ?? id;

  for (const unit of [...state.units.values()]) {
    const realId = mapId(unit.id);
    state.units.delete(unit.id);
    unit.id = realId;
    if (unit.controllerPlayerId !== null) unit.controllerPlayerId = mapId(unit.controllerPlayerId);
    if (unit.locationCityId !== null) unit.locationCityId = mapId(unit.locationCityId);
    state.units.set(realId, unit);
  }
  for (const item of [...state.items.values()]) {
    const realId = mapId(item.id);
    state.items.delete(item.id);
    item.id = realId;
    if (item.holder) item.holder = { ...item.holder, id: mapId(item.holder.id) };
    state.items.set(realId, item);
  }

  const createdUnitIds: string[] = [];
  for (const entry of created) {
    if (entry.kind !== 'unit') continue;
    const realId = idMap.get(entry.placeholderId)!;
    if (state.units.has(realId)) createdUnitIds.push(realId);
  }
  const createdItemIds: string[] = [];
  for (const entry of created) {
    if (entry.kind !== 'item') continue;
    const realId = idMap.get(entry.placeholderId)!;
    if (state.items.has(realId)) createdItemIds.push(realId);
  }
  return { unitIds: createdUnitIds, itemIds: createdItemIds };
}

function diffEntities<T extends { id: string }>(
  snapshotEntities: T[],
  finalMap: Map<string, T>,
  updatedTurn: number,
): { upserts: T[]; removedIds: string[] } {
  const original = new Map(snapshotEntities.map((entity) => [entity.id, entity]));
  const upserts = new Map<string, T>();
  for (const entity of finalMap.values()) {
    const before = original.get(entity.id);
    if (!before) {
      upserts.set(entity.id, {
        ...entity,
        createdTurn: (entity as { createdTurn?: number }).createdTurn ?? updatedTurn,
        updatedTurn,
      } as T);
    } else if (JSON.stringify(before) !== JSON.stringify(entity)) {
      upserts.set(entity.id, { ...entity, updatedTurn } as T);
    }
  }
  const removedIds: string[] = [];
  for (const id of original.keys()) {
    if (!finalMap.has(id)) removedIds.push(id);
  }
  return { upserts: [...upserts.values()], removedIds };
}

export function reduceTurn(
  snapshot: TurnInputSnapshot,
  theme: ThemeDefinition,
  proposal: TurnResolutionProposal,
  now: Date,
): Reduction {
  const simulation = simulateOperations(snapshot, theme, proposal.operations);
  if (!simulation.ok) {
    throw new Error(`Cannot reduce invalid proposal: ${simulation.errors.map((e) => e.message).join('; ')}`);
  }
  const nowMs = now.getTime();
  const state = simulation.state;
  const created = rewriteCreatedRefs(state, simulation.created, nowMs);

  const playersDiff = diffEntities(snapshot.entities.players, state.players, snapshot.turnNumber);
  const citiesDiff = diffEntities(snapshot.entities.cities, state.cities, snapshot.turnNumber);
  const unitsDiff = diffEntities(snapshot.entities.units, state.units, snapshot.turnNumber);
  const itemsDiff = diffEntities(snapshot.entities.items, state.items, snapshot.turnNumber);

  const resultByOrder = new Map(proposal.orderResults.map((result) => [result.orderId, result]));
  const orderResults: OrderResult[] = snapshot.orders.map((order) => {
    const result = resultByOrder.get(order.orderId)!;
    return {
      orderId: order.orderId,
      verdict: result.verdict,
      reason: result.reason,
      playerId: order.playerId,
      playerName: order.playerName,
      unitId: order.unitId,
      unitName: order.unit.name,
      orderText: order.text,
    };
  });

  const currentState = {
    narrative: proposal.currentState.narrative,
    keyFacts: [...proposal.currentState.keyFacts],
    openThreads: [...proposal.currentState.openThreads],
    updatedAtTurn: snapshot.turnNumber,
  };

  const historyEntry = {
    id: uuidv7(nowMs),
    turnNumber: snapshot.turnNumber,
    gameTime: snapshot.gameTime,
    summary: proposal.historyEntry.summary,
    narrative: proposal.historyEntry.narrative,
    events: [...proposal.historyEntry.events],
    orderResults,
    createdAt: now,
  };

  return {
    created,
    upserts: {
      players: playersDiff.upserts,
      cities: citiesDiff.upserts,
      units: unitsDiff.upserts,
      items: itemsDiff.upserts,
    },
    removed: {
      unitIds: unitsDiff.removedIds,
      itemIds: itemsDiff.removedIds,
    },
    orderResults,
    appliedOperations: proposal.operations,
    historyEntry,
    currentState,
    newGameTime: snapshot.nextGameTime,
    newGameTimeLabel: snapshot.nextGameTimeLabel,
  };
}

export async function applyReductionToDb(
  tx: Tx,
  gameId: string,
  snapshot: TurnInputSnapshot,
  reduction: Reduction,
  now: Date,
): Promise<void> {
  const turn = snapshot.turnNumber;
  const createdUnitIds = new Set(reduction.created.unitIds);
  const createdItemIds = new Set(reduction.created.itemIds);

  for (const player of reduction.upserts.players) {
    await tx
      .update(players)
      .set({
        name: player.name,
        description: player.description,
        rankLevel: player.rankLevel,
        rankTitle: player.rankTitle,
        avatarAssetId: player.avatarAssetId,
        status: player.status,
        attributes: player.attributes,
        updatedTurn: turn,
        updatedAt: now,
      })
      .where(and(eq(players.id, player.id), eq(players.gameId, gameId)));
  }

  for (const city of reduction.upserts.cities) {
    await tx
      .update(cities)
      .set({
        name: city.name,
        description: city.description,
        attributes: city.attributes,
        isCapital: city.isCapital,
        ownerPlayerId: city.ownerPlayerId,
        lat: city.lat,
        lng: city.lng,
        updatedTurn: turn,
        updatedAt: now,
      })
      .where(and(eq(cities.id, city.id), eq(cities.gameId, gameId)));
  }

  for (const unitId of reduction.removed.unitIds) {
    await tx.delete(units).where(and(eq(units.id, unitId), eq(units.gameId, gameId)));
  }
  for (const itemId of reduction.removed.itemIds) {
    await tx.delete(items).where(and(eq(items.id, itemId), eq(items.gameId, gameId)));
  }

  for (const unit of reduction.upserts.units) {
    if (createdUnitIds.has(unit.id)) {
      await tx.insert(units).values({
        id: unit.id,
        gameId,
        name: unit.name,
        description: unit.description,
        attributes: unit.attributes,
        type: unit.type,
        controllerPlayerId: unit.controllerPlayerId,
        locationCityId: unit.locationCityId,
        lat: unit.lat,
        lng: unit.lng,
        createdTurn: turn,
        updatedTurn: turn,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await tx
        .update(units)
        .set({
          name: unit.name,
          description: unit.description,
          attributes: unit.attributes,
          type: unit.type,
          controllerPlayerId: unit.controllerPlayerId,
          locationCityId: unit.locationCityId,
          lat: unit.lat,
          lng: unit.lng,
          updatedTurn: turn,
          updatedAt: now,
        })
        .where(and(eq(units.id, unit.id), eq(units.gameId, gameId)));
    }
  }

  for (const item of reduction.upserts.items) {
    const holderType = item.holder?.type ?? null;
    const holderId = item.holder?.id ?? null;
    if (createdItemIds.has(item.id)) {
      await tx.insert(items).values({
        id: item.id,
        gameId,
        name: item.name,
        description: item.description,
        attributes: item.attributes,
        rarity: item.rarity,
        quantity: item.quantity,
        holderType,
        holderId,
        createdTurn: turn,
        updatedTurn: turn,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await tx
        .update(items)
        .set({
          name: item.name,
          description: item.description,
          attributes: item.attributes,
          rarity: item.rarity,
          quantity: item.quantity,
          holderType,
          holderId,
          updatedTurn: turn,
          updatedAt: now,
        })
        .where(and(eq(items.id, item.id), eq(items.gameId, gameId)));
    }
  }

  await tx.insert(historyEntries).values({
    id: reduction.historyEntry.id,
    gameId,
    turnNumber: reduction.historyEntry.turnNumber,
    gameTime: reduction.historyEntry.gameTime,
    summary: reduction.historyEntry.summary,
    narrative: reduction.historyEntry.narrative,
    events: reduction.historyEntry.events,
    orderResults: reduction.historyEntry.orderResults,
    createdAt: reduction.historyEntry.createdAt,
  });
}
