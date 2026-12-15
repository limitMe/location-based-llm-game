import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  CurrentState,
  DraftOrder,
  GameConfig,
  OrderResult,
  PolygonGeometry,
} from '@geo/contracts';

export const playerStatusEnum = pgEnum('player_status', ['unclaimed', 'active', 'disabled']);
export const gamePhaseEnum = pgEnum('game_phase', ['frozen', 'collecting', 'resolving', 'failed']);
export const bindingSourceEnum = pgEnum('binding_source', ['claim', 'pairing']);
export const fenceKindEnum = pgEnum('fence_kind', ['circle', 'polygon']);
export const resolutionStatusEnum = pgEnum('resolution_status', [
  'pending',
  'processing',
  'succeeded',
  'failed',
]);

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
};

export const games = pgTable(
  'games',
  {
    id: uuid('id').primaryKey(),
    title: text('title').notNull(),
    themeId: text('theme_id').notNull(),
    themeVersion: text('theme_version').notNull(),
    gameTime: text('game_time').notNull(),
    turnNumber: integer('turn_number').notNull().default(1),
    phase: gamePhaseEnum('phase').notNull().default('frozen'),
    stateVersion: integer('state_version').notNull().default(1),
    deadlineAt: timestamp('deadline_at', { withTimezone: true, mode: 'date' }),
    config: jsonb('config').$type<GameConfig>().notNull(),
    currentState: jsonb('current_state').$type<CurrentState>().notNull(),
    ...timestamps,
  },
  (t) => [
    check('games_turn_number_positive', sql`${t.turnNumber} >= 1`),
    check('games_state_version_positive', sql`${t.stateVersion} >= 1`),
  ],
);

export const players = pgTable(
  'players',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    rankLevel: integer('rank_level').notNull().default(1),
    rankTitle: text('rank_title').notNull().default(''),
    avatarAssetId: text('avatar_asset_id'),
    status: playerStatusEnum('status').notNull().default('unclaimed'),
    attributes: jsonb('attributes').$type<Record<string, number>>().notNull(),
    createdTurn: integer('created_turn').notNull().default(1),
    updatedTurn: integer('updated_turn').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    index('players_game_idx').on(t.gameId),
    check('players_rank_level_non_negative', sql`${t.rankLevel} >= 0`),
  ],
);

export const cities = pgTable(
  'cities',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    attributes: jsonb('attributes').$type<Record<string, number>>().notNull(),
    isCapital: boolean('is_capital').notNull().default(false),
    ownerPlayerId: uuid('owner_player_id').references(() => players.id, { onDelete: 'set null' }),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    createdTurn: integer('created_turn').notNull().default(1),
    updatedTurn: integer('updated_turn').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    index('cities_game_idx').on(t.gameId),
    check('cities_lat_range', sql`${t.lat} >= -90 AND ${t.lat} <= 90`),
    check('cities_lng_range', sql`${t.lng} >= -180 AND ${t.lng} <= 180`),
  ],
);

export const units = pgTable(
  'units',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    attributes: jsonb('attributes').$type<Record<string, number>>().notNull(),
    type: text('type').notNull(),
    controllerPlayerId: uuid('controller_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    locationCityId: uuid('location_city_id').references(() => cities.id, { onDelete: 'set null' }),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    createdTurn: integer('created_turn').notNull().default(1),
    updatedTurn: integer('updated_turn').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    index('units_game_idx').on(t.gameId),
    index('units_controller_idx').on(t.controllerPlayerId),
    index('units_city_idx').on(t.locationCityId),
    check(
      'units_single_location',
      sql`(${t.locationCityId} IS NOT NULL AND ${t.lat} IS NULL AND ${t.lng} IS NULL) OR (${t.locationCityId} IS NULL AND ${t.lat} IS NOT NULL AND ${t.lng} IS NOT NULL)`,
    ),
    check('units_lat_range', sql`${t.lat} IS NULL OR (${t.lat} >= -90 AND ${t.lat} <= 90)`),
    check('units_lng_range', sql`${t.lng} IS NULL OR (${t.lng} >= -180 AND ${t.lng} <= 180)`),
  ],
);

export const items = pgTable(
  'items',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    attributes: jsonb('attributes').$type<Record<string, number>>().notNull(),
    rarity: text('rarity').notNull(),
    quantity: integer('quantity').notNull(),
    holderType: text('holder_type').$type<'player' | 'city' | 'unit'>(),
    holderId: uuid('holder_id'),
    createdTurn: integer('created_turn').notNull().default(1),
    updatedTurn: integer('updated_turn').notNull().default(1),
    ...timestamps,
  },
  (t) => [
    index('items_game_idx').on(t.gameId),
    check('items_quantity_non_negative', sql`${t.quantity} >= 0`),
    check(
      'items_holder_pair',
      sql`(${t.holderType} IS NULL AND ${t.holderId} IS NULL) OR (${t.holderType} IS NOT NULL AND ${t.holderId} IS NOT NULL)`,
    ),
    check(
      'items_holder_type_valid',
      sql`${t.holderType} IS NULL OR ${t.holderType} IN ('player', 'city', 'unit')`,
    ),
  ],
);

export const historyEntries = pgTable(
  'history_entries',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    turnNumber: integer('turn_number').notNull(),
    gameTime: text('game_time').notNull(),
    summary: text('summary').notNull(),
    narrative: text('narrative').notNull(),
    events: jsonb('events').$type<string[]>().notNull(),
    orderResults: jsonb('order_results').$type<OrderResult[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('history_entries_game_turn_uq').on(t.gameId, t.turnNumber),
    index('history_entries_game_idx').on(t.gameId),
    check('history_entries_turn_positive', sql`${t.turnNumber} >= 1`),
  ],
);

export const turnOrders = pgTable(
  'turn_orders',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    turnNumber: integer('turn_number').notNull(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    orders: jsonb('orders').$type<DraftOrder[]>().notNull(),
    revision: integer('revision').notNull().default(0),
    confirmedOrders: jsonb('confirmed_orders').$type<DraftOrder[] | null>(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true, mode: 'date' }),
    confirmedRevision: integer('confirmed_revision'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('turn_orders_game_turn_player_uq').on(t.gameId, t.turnNumber, t.playerId),
    index('turn_orders_game_turn_idx').on(t.gameId, t.turnNumber),
    check('turn_orders_turn_positive', sql`${t.turnNumber} >= 1`),
    check('turn_orders_revision_non_negative', sql`${t.revision} >= 0`),
  ],
);

export const turnParticipants = pgTable(
  'turn_participants',
  {
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    turnNumber: integer('turn_number').notNull(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    joinedAt: timestamp('joined_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.gameId, t.turnNumber, t.playerId] })],
);

export const turnResolutions = pgTable(
  'turn_resolutions',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    turnNumber: integer('turn_number').notNull(),
    status: resolutionStatusEnum('status').notNull().default('pending'),
    inputSnapshot: jsonb('input_snapshot').$type<unknown>(),
    inputHash: text('input_hash'),
    attemptCount: integer('attempt_count').notNull().default(0),
    lastError: jsonb('last_error').$type<unknown>(),
    result: jsonb('result').$type<unknown>(),
    modelProfileId: text('model_profile_id'),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('turn_resolutions_game_turn_uq').on(t.gameId, t.turnNumber),
    check('turn_resolutions_turn_positive', sql`${t.turnNumber} >= 1`),
  ],
);

export const resolutionAttempts = pgTable(
  'resolution_attempts',
  {
    id: uuid('id').primaryKey(),
    resolutionId: uuid('resolution_id')
      .notNull()
      .references(() => turnResolutions.id, { onDelete: 'cascade' }),
    attemptNumber: integer('attempt_number').notNull(),
    repairRound: integer('repair_round').notNull().default(0),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    params: jsonb('params').$type<Record<string, unknown>>(),
    promptText: text('prompt_text'),
    rawOutput: text('raw_output'),
    parsedOutput: jsonb('parsed_output').$type<unknown>(),
    validationErrors: jsonb('validation_errors').$type<unknown>(),
    tokenUsage: jsonb('token_usage').$type<Record<string, unknown>>(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    totalTokens: integer('total_tokens'),
    estimatedCostUsd: doublePrecision('estimated_cost_usd'),
    durationMs: integer('duration_ms'),
    providerRequestId: text('provider_request_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('resolution_attempts_resolution_idx').on(t.resolutionId),
    index('resolution_attempts_created_idx').on(t.createdAt),
    check('resolution_attempts_repair_round_non_negative', sql`${t.repairRound} >= 0`),
    check('resolution_attempts_tokens_non_negative', sql`(${t.inputTokens} IS NULL OR ${t.inputTokens} >= 0) AND (${t.outputTokens} IS NULL OR ${t.outputTokens} >= 0) AND (${t.totalTokens} IS NULL OR ${t.totalTokens} >= 0)`),
    check('resolution_attempts_cost_non_negative', sql`${t.estimatedCostUsd} IS NULL OR ${t.estimatedCostUsd} >= 0`),
  ],
);

export const modelProfiles = pgTable(
  'model_profiles',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    provider: text('provider').notNull(),
    baseUrl: text('base_url').notNull().default(''),
    model: text('model').notNull(),
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
    timeoutSeconds: integer('timeout_seconds').notNull().default(60),
    secretRef: text('secret_ref'),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check('model_profiles_timeout_positive', sql`${t.timeoutSeconds} > 0`),
  ],
);

export const modelSecrets = pgTable(
  'model_secrets',
  {
    ref: text('ref').primaryKey(),
    ciphertext: text('ciphertext').notNull(),
    iv: text('iv').notNull(),
    authTag: text('auth_tag').notNull(),
    keyVersion: integer('key_version').notNull().default(1),
    last4: text('last4'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    rotatedAt: timestamp('rotated_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [check('model_secrets_key_version_positive', sql`${t.keyVersion} >= 1`)],
);

export const devices = pgTable(
  'devices',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    credentialHash: text('credential_hash').notNull(),
    registeredAt: timestamp('registered_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'date' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    uniqueIndex('devices_credential_hash_uq').on(t.credentialHash),
    index('devices_game_idx').on(t.gameId),
  ],
);

export const deviceBindings = pgTable(
  'device_bindings',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    boundVia: bindingSourceEnum('bound_via').notNull(),
    pairingCodeId: uuid('pairing_code_id'),
    boundAt: timestamp('bound_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('device_bindings_device_uq').on(t.deviceId),
    index('device_bindings_game_player_idx').on(t.gameId, t.playerId),
  ],
);

export const pairingCodes = pgTable(
  'pairing_codes',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    createdByDeviceId: uuid('created_by_device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true, mode: 'date' }),
    consumedByDeviceId: uuid('consumed_by_device_id').references(() => devices.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('pairing_codes_hash_uq').on(t.codeHash),
    index('pairing_codes_game_player_idx').on(t.gameId, t.playerId),
  ],
);

export const claimFences = pgTable(
  'claim_fences',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    kind: fenceKindEnum('kind').notNull(),
    centerLat: doublePrecision('center_lat'),
    centerLng: doublePrecision('center_lng'),
    radiusMeters: doublePrecision('radius_meters'),
    geometry: jsonb('geometry').$type<PolygonGeometry>().notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true, mode: 'date' }),
    consumedByDeviceId: uuid('consumed_by_device_id').references(() => devices.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('claim_fences_game_player_uq').on(t.gameId, t.playerId),
    index('claim_fences_game_idx').on(t.gameId),
  ],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    statusCode: integer('status_code').notNull(),
    responseBody: jsonb('response_body').$type<unknown>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.key] }),
    index('idempotency_keys_expires_idx').on(t.expiresAt),
  ],
);

export const eventOutbox = pgTable(
  'event_outbox',
  {
    id: uuid('id').primaryKey(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id, { onDelete: 'cascade' }),
    event: jsonb('event').$type<unknown>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [index('event_outbox_unpublished_idx').on(t.createdAt).where(sql`${t.publishedAt} IS NULL`)],
);

export const schemaTables = {
  games,
  players,
  cities,
  units,
  items,
  historyEntries,
  turnOrders,
  turnParticipants,
  turnResolutions,
  resolutionAttempts,
  modelProfiles,
  modelSecrets,
  devices,
  deviceBindings,
  pairingCodes,
  claimFences,
  idempotencyKeys,
  eventOutbox,
};

export type GameRow = typeof games.$inferSelect;
export type PlayerRow = typeof players.$inferSelect;
export type CityRow = typeof cities.$inferSelect;
export type UnitRow = typeof units.$inferSelect;
export type ItemRow = typeof items.$inferSelect;
export type HistoryEntryRow = typeof historyEntries.$inferSelect;
export type TurnOrderRow = typeof turnOrders.$inferSelect;
export type DeviceRow = typeof devices.$inferSelect;
export type DeviceBindingRow = typeof deviceBindings.$inferSelect;
export type PairingCodeRow = typeof pairingCodes.$inferSelect;
export type ClaimFenceRow = typeof claimFences.$inferSelect;
export type IdempotencyKeyRow = typeof idempotencyKeys.$inferSelect;
export type TurnResolutionRow = typeof turnResolutions.$inferSelect;
export type ResolutionAttemptRow = typeof resolutionAttempts.$inferSelect;
export type ModelProfileRow = typeof modelProfiles.$inferSelect;
export type ModelSecretRow = typeof modelSecrets.$inferSelect;
export type EventOutboxRow = typeof eventOutbox.$inferSelect;
