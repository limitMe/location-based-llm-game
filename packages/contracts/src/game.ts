import { z } from './zod.js';
import {
  IsoDateTimeSchema,
  LatitudeSchema,
  LongitudeSchema,
  UuidSchema,
} from './primitives.js';
import { ThemePublicManifestSchema } from './theme.js';
import {
  ClaimPolicySchema,
  DraftOrderSchema,
  GamePhaseSchema,
  HistoryEntryDTOSchema,
  PlayerDTOSchema,
  CityDTOSchema,
  UnitDTOSchema,
  ItemDTOSchema,
  CurrentStateSchema,
  GameInfoSchema,
  MyOrderStateSchema,
  TurnConfirmationSchema,
  TurnSnapshotSchema,
} from './entities.js';

export const PublicGameResponseSchema = z
  .object({
    game: z.object({
      id: UuidSchema,
      title: z.string(),
      themeId: z.string(),
      themeVersion: z.string(),
    }),
    theme: ThemePublicManifestSchema,
    claimPolicy: ClaimPolicySchema,
    serverTime: IsoDateTimeSchema,
  })
  .openapi('PublicGameResponse');
export type PublicGameResponse = z.infer<typeof PublicGameResponseSchema>;

export const LocationSampleSchema = z
  .object({
    lat: LatitudeSchema,
    lng: LongitudeSchema,
    accuracy: z.number().finite().min(0).max(100000),
    capturedAt: IsoDateTimeSchema,
  })
  .openapi('LocationSample');
export type LocationSample = z.infer<typeof LocationSampleSchema>;

export const ClaimCandidatesRequestSchema = z
  .object({
    location: LocationSampleSchema,
  })
  .strict()
  .openapi('ClaimCandidatesRequest');
export type ClaimCandidatesRequest = z.infer<typeof ClaimCandidatesRequestSchema>;

export const ClaimCandidatesResponseSchema = z
  .object({
    candidates: z.array(PlayerDTOSchema),
    serverTime: IsoDateTimeSchema,
  })
  .openapi('ClaimCandidatesResponse');
export type ClaimCandidatesResponse = z.infer<typeof ClaimCandidatesResponseSchema>;

export const ClaimRequestSchema = z
  .object({
    location: z.union([LocationSampleSchema, z.null()]).optional(),
    playerId: UuidSchema.optional(),
  })
  .openapi('ClaimRequest');
export type ClaimRequest = z.infer<typeof ClaimRequestSchema>;

export const ClaimResponseSchema = z
  .object({
    bound: z.literal(true),
    player: PlayerDTOSchema,
    stateVersion: z.number().int(),
    serverTime: IsoDateTimeSchema,
  })
  .openapi('ClaimResponse');
export type ClaimResponse = z.infer<typeof ClaimResponseSchema>;

export const CreatePairingRequestSchema = z
  .object({
    ttlSeconds: z.number().int().min(60).max(1800).optional(),
  })
  .strict()
  .openapi('CreatePairingRequest');
export type CreatePairingRequest = z.infer<typeof CreatePairingRequestSchema>;

export const CreatePairingResponseSchema = z
  .object({
    code: z.string().min(8).max(12),
    expiresAt: IsoDateTimeSchema,
    ttlSeconds: z.number().int().positive(),
  })
  .openapi('CreatePairingResponse');
export type CreatePairingResponse = z.infer<typeof CreatePairingResponseSchema>;

export const RedeemPairingResponseSchema = z
  .object({
    bound: z.literal(true),
    player: PlayerDTOSchema,
    deviceId: UuidSchema,
    stateVersion: z.number().int(),
    serverTime: IsoDateTimeSchema,
  })
  .openapi('RedeemPairingResponse');
export type RedeemPairingResponse = z.infer<typeof RedeemPairingResponseSchema>;

export const SnapshotHistorySchema = z
  .object({
    entries: z.array(HistoryEntryDTOSchema),
    nextBeforeTurn: z.number().int().nullable(),
  })
  .openapi('SnapshotHistory');

export const GameSnapshotResponseSchema = z
  .object({
    stateVersion: z.number().int(),
    serverTime: IsoDateTimeSchema,
    game: GameInfoSchema,
    theme: ThemePublicManifestSchema,
    me: z.object({
      player: PlayerDTOSchema,
      deviceId: UuidSchema,
      deviceLabel: z.string(),
    }),
    players: z.array(PlayerDTOSchema),
    cities: z.array(CityDTOSchema),
    units: z.array(UnitDTOSchema),
    items: z.array(ItemDTOSchema),
    currentState: CurrentStateSchema,
    history: SnapshotHistorySchema,
    turn: TurnSnapshotSchema,
  })
  .openapi('GameSnapshotResponse');
export type GameSnapshotResponse = z.infer<typeof GameSnapshotResponseSchema>;

export const SnapshotQuerySchema = z
  .object({
    historyLimit: z.coerce.number().int().min(1).max(50).optional(),
    historyBeforeTurn: z.coerce.number().int().min(1).optional(),
  })
  .openapi('SnapshotQuery');

// ---------------------------------------------------------------------------
// Turn orders (draft + confirmation)
// ---------------------------------------------------------------------------

export const PutOrdersRequestSchema = z
  .object({
    orders: z.array(DraftOrderSchema).max(500),
  })
  .strict()
  .openapi('PutOrdersRequest');
export type PutOrdersRequest = z.infer<typeof PutOrdersRequestSchema>;

export const OrderDraftResponseSchema = z
  .object({
    turnNumber: z.number().int(),
    revision: z.number().int().min(0),
    orders: z.array(DraftOrderSchema),
    confirmedAt: IsoDateTimeSchema.nullable(),
    confirmedOrders: z.array(DraftOrderSchema).nullable(),
    maxOrderChars: z.number().int().positive(),
  })
  .openapi('OrderDraftResponse');
export type OrderDraftResponse = z.infer<typeof OrderDraftResponseSchema>;

export const ConfirmOrdersRequestSchema = z
  .object({
    revision: z.number().int().min(0),
  })
  .strict()
  .openapi('ConfirmOrdersRequest');
export type ConfirmOrdersRequest = z.infer<typeof ConfirmOrdersRequestSchema>;

export const ConfirmOrdersResponseSchema = z
  .object({
    turnNumber: z.number().int(),
    phase: GamePhaseSchema,
    deadlineAt: IsoDateTimeSchema.nullable(),
    confirmation: TurnConfirmationSchema,
    myOrder: MyOrderStateSchema,
    stateVersion: z.number().int(),
    serverTime: IsoDateTimeSchema,
  })
  .openapi('ConfirmOrdersResponse');
export type ConfirmOrdersResponse = z.infer<typeof ConfirmOrdersResponseSchema>;

// ---------------------------------------------------------------------------
// SSE event contracts
// ---------------------------------------------------------------------------

const eventBase = {
  occurredAt: IsoDateTimeSchema,
  stateVersion: z.number().int(),
};

export const PlayerJoinedEventSchema = z
  .object({
    type: z.literal('player.joined'),
    playerId: UuidSchema,
    playerName: z.string(),
    via: z.enum(['claim', 'pairing']),
    ...eventBase,
  })
  .openapi('PlayerJoinedEvent');

export const DevicePairedEventSchema = z
  .object({
    type: z.literal('device.paired'),
    playerId: UuidSchema,
    deviceId: UuidSchema,
    deviceLabel: z.string(),
    via: z.literal('pairing'),
    ...eventBase,
  })
  .openapi('DevicePairedEvent');

export const DeviceRevokedEventSchema = z
  .object({
    type: z.literal('device.revoked'),
    playerId: UuidSchema,
    deviceId: UuidSchema,
    ...eventBase,
  })
  .openapi('DeviceRevokedEvent');

export const TurnCollectingEventSchema = z
  .object({
    type: z.literal('turn.collecting'),
    turnNumber: z.number().int(),
    deadlineAt: IsoDateTimeSchema,
    ...eventBase,
  })
  .openapi('TurnCollectingEvent');

export const OrdersConfirmedEventSchema = z
  .object({
    type: z.literal('orders.confirmed'),
    turnNumber: z.number().int(),
    playerId: UuidSchema,
    confirmedCount: z.number().int(),
    totalCount: z.number().int(),
    confirmationKind: z.enum(['standby', 'orders']),
    ...eventBase,
  })
  .openapi('OrdersConfirmedEvent');

export const TurnResolvingEventSchema = z
  .object({
    type: z.literal('turn.resolving'),
    turnNumber: z.number().int(),
    ...eventBase,
  })
  .openapi('TurnResolvingEvent');

export const TurnResolvedEventSchema = z
  .object({
    type: z.literal('turn.resolved'),
    turnNumber: z.number().int(),
    nextTurnNumber: z.number().int(),
    gameTime: z.string(),
    gameTimeLabel: z.string(),
    ...eventBase,
  })
  .openapi('TurnResolvedEvent');

export const TurnFailedEventSchema = z
  .object({
    type: z.literal('turn.failed'),
    turnNumber: z.number().int(),
    reason: z.string(),
    ...eventBase,
  })
  .openapi('TurnFailedEvent');

export const ResyncEventSchema = z
  .object({
    type: z.literal('resync'),
    reason: z.enum(['gap', 'server_epoch_changed']),
    occurredAt: IsoDateTimeSchema,
  })
  .openapi('ResyncEvent');

export const GameEventSchema = z
  .discriminatedUnion('type', [
    PlayerJoinedEventSchema,
    DevicePairedEventSchema,
    DeviceRevokedEventSchema,
    TurnCollectingEventSchema,
    OrdersConfirmedEventSchema,
    TurnResolvingEventSchema,
    TurnResolvedEventSchema,
    TurnFailedEventSchema,
    ResyncEventSchema,
  ])
  .openapi('GameEvent');

export const GAME_EVENT_TYPES = [
  'player.joined',
  'device.paired',
  'device.revoked',
  'turn.collecting',
  'orders.confirmed',
  'turn.resolving',
  'turn.resolved',
  'turn.failed',
  'resync',
] as const;
export type GameEventType = (typeof GAME_EVENT_TYPES)[number];

export type PlayerJoinedEvent = z.infer<typeof PlayerJoinedEventSchema>;
export type DevicePairedEvent = z.infer<typeof DevicePairedEventSchema>;
export type DeviceRevokedEvent = z.infer<typeof DeviceRevokedEventSchema>;
export type OrdersConfirmedEvent = z.infer<typeof OrdersConfirmedEventSchema>;
export type ResyncEvent = z.infer<typeof ResyncEventSchema>;
export type GameEvent = z.infer<typeof GameEventSchema>;
