import type {
  CityDTO,
  CurrentState,
  HistoryEntryDTO,
  ItemDTO,
  PlayerDTO,
  UnitDTO,
} from '@geo/contracts';
import type {
  CityRow,
  HistoryEntryRow,
  ItemRow,
  PlayerRow,
  UnitRow,
} from '@geo/db';

export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

export function toIsoRequired(value: Date | string): string {
  const iso = toIso(value);
  if (!iso) throw new Error('Expected a timestamp value');
  return iso;
}

export function toPlayerDTO(row: PlayerRow): PlayerDTO {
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

export function toCityDTO(row: CityRow): CityDTO {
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

export function toUnitDTO(row: UnitRow): UnitDTO {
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

export function toItemDTO(row: ItemRow): ItemDTO {
  return {
    id: row.id,
    gameId: row.gameId,
    name: row.name,
    description: row.description,
    attributes: row.attributes ?? {},
    rarity: row.rarity,
    quantity: row.quantity,
    holder:
      row.holderType && row.holderId ? { type: row.holderType, id: row.holderId } : null,
    createdTurn: row.createdTurn,
    updatedTurn: row.updatedTurn,
  };
}

export function toHistoryEntryDTO(
  row: HistoryEntryRow,
  formatGameTime: (gameTime: string) => string,
): HistoryEntryDTO {
  return {
    id: row.id,
    gameId: row.gameId,
    turn: row.turnNumber,
    gameTime: row.gameTime,
    gameTimeLabel: formatGameTime(row.gameTime),
    summary: row.summary,
    narrative: row.narrative,
    events: row.events ?? [],
    orderResults: row.orderResults ?? [],
    createdAt: toIsoRequired(row.createdAt),
  };
}

export function cloneCurrentState(state: CurrentState): CurrentState {
  return {
    narrative: state.narrative ?? '',
    keyFacts: [...(state.keyFacts ?? [])],
    openThreads: [...(state.openThreads ?? [])],
    updatedAtTurn: state.updatedAtTurn ?? 0,
  };
}
