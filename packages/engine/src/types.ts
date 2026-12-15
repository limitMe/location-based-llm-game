import type {
  CityDTO,
  CurrentState,
  GameEvent,
  HistoryEntryDTO,
  ItemDTO,
  Operation,
  OrderResult,
  PlayerDTO,
  TurnResolutionProposal,
  UnitDTO,
  Verdict,
} from '@geo/contracts';

export interface GameTimeStep {
  amount: number;
  unit: 'days' | 'months';
}
import type { AppDb } from '@geo/db';

export type Tx = Parameters<Parameters<AppDb['transaction']>[0]>[0];
export type DbExecutor = AppDb | Tx;

export interface EngineIssue {
  path: string;
  message: string;
}

export type ValidationResult =
  | { ok: true; proposal: TurnResolutionProposal }
  | { ok: false; errors: EngineIssue[] };

export interface ConfirmedOrderSnapshot {
  orderId: string;
  playerId: string;
  playerName: string;
  unitId: string;
  unit: UnitDTO;
  text: string;
}

export interface HistorySummarySnapshot {
  turn: number;
  gameTime: string;
  gameTimeLabel: string;
  summary: string;
}

export interface TurnInputSnapshot {
  schemaVersion: 1;
  gameId: string;
  gameTitle: string;
  themeId: string;
  themeVersion: string;
  turnNumber: number;
  gameTime: string;
  gameTimeLabel: string;
  nextGameTime: string;
  nextGameTimeLabel: string;
  config: {
    turnStep: GameTimeStep;
    realTurnCapSeconds: number;
    maxOrderChars: number;
    maxRepairAttempts: number;
    maxHistoryFull: number;
    houseRules: string;
  };
  currentState: CurrentState;
  entities: {
    players: PlayerDTO[];
    cities: CityDTO[];
    units: UnitDTO[];
    items: ItemDTO[];
  };
  history: {
    recent: HistoryEntryDTO[];
    olderSummaries: HistorySummarySnapshot[];
  };
  orders: ConfirmedOrderSnapshot[];
  createdAt: string;
}

export interface WorkingState {
  players: Map<string, PlayerDTO>;
  cities: Map<string, CityDTO>;
  units: Map<string, UnitDTO>;
  items: Map<string, ItemDTO>;
}

export interface CreatedEntityRef {
  kind: 'unit' | 'item';
  ref: string;
  placeholderId: string;
}

export interface Reduction {
  created: {
    unitIds: string[];
    itemIds: string[];
  };
  upserts: {
    players: PlayerDTO[];
    cities: CityDTO[];
    units: UnitDTO[];
    items: ItemDTO[];
  };
  removed: {
    unitIds: string[];
    itemIds: string[];
  };
  orderResults: OrderResult[];
  appliedOperations: Operation[];
  historyEntry: {
    id: string;
    turnNumber: number;
    gameTime: string;
    summary: string;
    narrative: string;
    events: string[];
    orderResults: OrderResult[];
    createdAt: Date;
  };
  currentState: CurrentState;
  newGameTime: string;
  newGameTimeLabel: string;
}

/**
 * Minimal event shape accepted by the outbox and SSE hub. `occurredAt` is
 * filled when the event is published.
 */
export type EventInput = GameEvent extends infer E
  ? E extends { occurredAt: string }
    ? Omit<E, 'occurredAt'> & { occurredAt?: string }
    : never
  : never;

export type EngineEvent = Extract<
  GameEvent,
  | { type: 'turn.collecting' }
  | { type: 'orders.confirmed' }
  | { type: 'turn.resolving' }
  | { type: 'turn.resolved' }
  | { type: 'turn.failed' }
>;

export type OrderVerdict = Verdict;
