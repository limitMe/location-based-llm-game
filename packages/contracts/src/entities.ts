import { z } from './zod.js';
import {
  AttributesSchema,
  IsoDateTimeSchema,
  LatitudeSchema,
  LongitudeSchema,
  UuidSchema,
} from './primitives.js';

export const PlayerStatusSchema = z.enum(['unclaimed', 'active', 'disabled']);
export type PlayerStatus = z.infer<typeof PlayerStatusSchema>;

export const GamePhaseSchema = z.enum(['frozen', 'collecting', 'resolving', 'failed']);
export type GamePhase = z.infer<typeof GamePhaseSchema>;

export const PlayerDTOSchema = z
  .object({
    id: UuidSchema,
    gameId: UuidSchema,
    name: z.string(),
    description: z.string(),
    rankLevel: z.number().int(),
    rankTitle: z.string(),
    avatarAssetId: z.string().nullable(),
    status: PlayerStatusSchema,
    attributes: AttributesSchema,
    createdTurn: z.number().int(),
    updatedTurn: z.number().int(),
  })
  .openapi('Player');

export const CityDTOSchema = z
  .object({
    id: UuidSchema,
    gameId: UuidSchema,
    name: z.string(),
    description: z.string(),
    attributes: AttributesSchema,
    isCapital: z.boolean(),
    ownerPlayerId: UuidSchema.nullable(),
    lat: LatitudeSchema,
    lng: LongitudeSchema,
    createdTurn: z.number().int(),
    updatedTurn: z.number().int(),
  })
  .openapi('City');

export const UnitDTOSchema = z
  .object({
    id: UuidSchema,
    gameId: UuidSchema,
    name: z.string(),
    description: z.string(),
    attributes: AttributesSchema,
    type: z.string(),
    controllerPlayerId: UuidSchema.nullable(),
    locationCityId: UuidSchema.nullable(),
    lat: LatitudeSchema.nullable(),
    lng: LongitudeSchema.nullable(),
    createdTurn: z.number().int(),
    updatedTurn: z.number().int(),
  })
  .openapi('Unit');

export const ItemHolderSchema = z
  .object({
    type: z.enum(['player', 'city', 'unit']),
    id: UuidSchema,
  })
  .openapi('ItemHolder');

export const ItemDTOSchema = z
  .object({
    id: UuidSchema,
    gameId: UuidSchema,
    name: z.string(),
    description: z.string(),
    attributes: AttributesSchema,
    rarity: z.string(),
    quantity: z.number().int().min(0),
    holder: ItemHolderSchema.nullable(),
    createdTurn: z.number().int(),
    updatedTurn: z.number().int(),
  })
  .openapi('Item');

export const CurrentStateSchema = z
  .object({
    narrative: z.string(),
    keyFacts: z.array(z.string()),
    openThreads: z.array(z.string()),
    updatedAtTurn: z.number().int().min(0),
  })
  .openapi('CurrentState');

export const VerdictSchema = z.enum(['executed', 'partial', 'rejected']);
export type Verdict = z.infer<typeof VerdictSchema>;

export const OrderResultSchema = z
  .object({
    orderId: z.string(),
    verdict: VerdictSchema,
    reason: z.string(),
    /** Public order metadata, bound by the backend when the turn is committed. */
    playerId: UuidSchema.optional(),
    playerName: z.string().optional(),
    unitId: UuidSchema.optional(),
    unitName: z.string().optional(),
    orderText: z.string().optional(),
  })
  .openapi('OrderResult');

export const HistoryEntryDTOSchema = z
  .object({
    id: UuidSchema,
    gameId: UuidSchema,
    turn: z.number().int(),
    gameTime: z.string(),
    gameTimeLabel: z.string(),
    summary: z.string(),
    narrative: z.string(),
    events: z.array(z.string()),
    orderResults: z.array(OrderResultSchema),
    createdAt: IsoDateTimeSchema,
  })
  .openapi('HistoryEntry');

export const DraftOrderSchema = z
  .object({
    orderId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9._:-]+$/, 'orderId may contain letters, digits, ".", "_", ":" and "-"'),
    unitId: UuidSchema,
    text: z.string().max(4000),
  })
  .openapi('DraftOrder');
export type DraftOrder = z.infer<typeof DraftOrderSchema>;

export const ClaimPolicySchema = z
  .object({
    maxAccuracyMeters: z.number().positive(),
    maxAgeSeconds: z.number().int().positive(),
  })
  .openapi('ClaimPolicy');

export const GameConfigSchema = z
  .object({
    startAt: z.string().min(1),
    turnStep: z.object({
      amount: z.number().int().positive(),
      unit: z.enum(['days', 'months']),
    }),
    realTurnCapSeconds: z.number().int().positive(),
    maxOrderChars: z.number().int().positive().max(4000),
    maxRepairAttempts: z.number().int().min(0).max(5),
    maxHistoryFull: z.number().int().min(1).max(50),
    claimMaxAccuracyMeters: z.number().positive().max(1000),
    claimMaxAgeSeconds: z.number().int().positive().max(300),
    modelProfileId: z.string().nullable(),
    houseRules: z.string(),
  })
  .openapi('GameConfig');
export type GameConfig = z.infer<typeof GameConfigSchema>;

export const GameInfoSchema = z
  .object({
    id: UuidSchema,
    title: z.string(),
    themeId: z.string(),
    themeVersion: z.string(),
    gameTime: z.string(),
    gameTimeLabel: z.string(),
    turnNumber: z.number().int(),
    phase: GamePhaseSchema,
    deadlineAt: IsoDateTimeSchema.nullable(),
  })
  .openapi('GameInfo');

export const TurnConfirmationSchema = z
  .object({
    confirmed: z.number().int().min(0),
    total: z.number().int().min(0),
  })
  .openapi('TurnConfirmation');

export const MyOrderStateSchema = z
  .object({
    revision: z.number().int().min(0),
    orders: z.array(DraftOrderSchema),
    confirmedAt: IsoDateTimeSchema.nullable(),
    confirmedOrders: z.array(DraftOrderSchema).nullable(),
  })
  .openapi('MyOrderState');

export const TurnSnapshotSchema = z
  .object({
    number: z.number().int(),
    phase: GamePhaseSchema,
    deadlineAt: IsoDateTimeSchema.nullable(),
    maxOrderChars: z.number().int().positive(),
    confirmation: TurnConfirmationSchema,
    myOrder: MyOrderStateSchema,
  })
  .openapi('TurnSnapshot');

export type PlayerDTO = z.infer<typeof PlayerDTOSchema>;
export type CityDTO = z.infer<typeof CityDTOSchema>;
export type UnitDTO = z.infer<typeof UnitDTOSchema>;
export type ItemDTO = z.infer<typeof ItemDTOSchema>;
export type CurrentState = z.infer<typeof CurrentStateSchema>;
export type OrderResult = z.infer<typeof OrderResultSchema>;
export type HistoryEntryDTO = z.infer<typeof HistoryEntryDTOSchema>;
export type GameInfo = z.infer<typeof GameInfoSchema>;
export type TurnSnapshot = z.infer<typeof TurnSnapshotSchema>;
export type TurnConfirmation = z.infer<typeof TurnConfirmationSchema>;
export type MyOrderState = z.infer<typeof MyOrderStateSchema>;
export type ClaimPolicy = z.infer<typeof ClaimPolicySchema>;
