import { z } from './zod.js';
import {
  IsoDateTimeSchema,
  LatitudeSchema,
  LongitudeSchema,
  UuidSchema,
} from './primitives.js';
import { VerdictSchema } from './entities.js';

/**
 * Model-facing adjudication contract. The model only submits a *proposal*:
 * verdicts per confirmed order, a bounded operation list, a history entry and
 * the next narrative current_state. Turn number, game time, entity version
 * fields and old history are bound by the backend and therefore cannot be set.
 */

export const EntityKindSchema = z.enum(['player', 'city', 'unit', 'item']);
export type EntityKind = z.infer<typeof EntityKindSchema>;

export const EntityRefSchema = z
  .string()
  .min(3)
  .max(128)
  .regex(
    /^(player|city|unit|item):.+$/,
    'entity must be formatted as "<kind>:<id>"',
  );
export type EntityRef = z.infer<typeof EntityRefSchema>;

const sourceOrderId = z.string().min(1).max(64).optional();

export const ModelOrderResultSchema = z
  .object({
    orderId: z.string().min(1).max(64),
    verdict: VerdictSchema,
    reason: z.string().min(1).max(1000),
  })
  .strict();
export type ModelOrderResult = z.infer<typeof ModelOrderResultSchema>;

export const EntityUpdateChangesSchema = z
  .object({
    name: z.string().min(1).max(80).optional(),
    description: z.string().max(4000).optional(),
    rankTitle: z.string().max(60).optional(),
    rankLevel: z.number().int().min(0).max(100).optional(),
    isCapital: z.boolean().optional(),
    type: z.string().min(1).max(48).optional(),
    rarity: z.string().min(1).max(48).optional(),
  })
  .strict();
export type EntityUpdateChanges = z.infer<typeof EntityUpdateChangesSchema>;

export const EntityUpdateOperationSchema = z
  .object({
    op: z.literal('entity.update'),
    entity: EntityRefSchema,
    changes: EntityUpdateChangesSchema,
    sourceOrderId,
  })
  .strict();

export const AttrChangesSchema = z
  .record(z.string().min(1).max(48), z.number().finite())
  .refine((value) => Object.keys(value).length > 0, {
    message: 'changes must contain at least one attribute',
  });

export const AttrSetOperationSchema = z
  .object({
    op: z.literal('attr.set'),
    entity: EntityRefSchema,
    changes: AttrChangesSchema,
    sourceOrderId,
  })
  .strict();

export const AttrAddOperationSchema = z
  .object({
    op: z.literal('attr.add'),
    entity: EntityRefSchema,
    changes: AttrChangesSchema,
    sourceOrderId,
  })
  .strict();

export const UnitMoveOperationSchema = z
  .object({
    op: z.literal('unit.move'),
    entity: EntityRefSchema,
    to: z.union([
      z.object({ cityId: UuidSchema }).strict(),
      z.object({ lat: LatitudeSchema, lng: LongitudeSchema }).strict(),
    ]),
    sourceOrderId,
  })
  .strict();

export const EntityHolderRefSchema = z
  .object({
    type: z.enum(['player', 'city', 'unit']),
    id: z.string().min(1).max(80),
  })
  .strict();

export const OwnershipSetOperationSchema = z
  .object({
    op: z.literal('ownership.set'),
    entity: EntityRefSchema,
    ownerPlayerId: UuidSchema.nullable().optional(),
    holder: EntityHolderRefSchema.nullable().optional(),
    sourceOrderId,
  })
  .strict();

export const ItemAdjustOperationSchema = z
  .object({
    op: z.literal('item.adjust'),
    entity: EntityRefSchema,
    delta: z.number().int().min(-1_000_000).max(1_000_000),
    sourceOrderId,
  })
  .strict();

export const EntityCreateDataSchema = z
  .object({
    name: z.string().min(1).max(80),
    description: z.string().max(4000).optional(),
    type: z.string().min(1).max(48).optional(),
    controllerPlayerId: UuidSchema.nullable().optional(),
    locationCityId: UuidSchema.nullable().optional(),
    lat: LatitudeSchema.nullable().optional(),
    lng: LongitudeSchema.nullable().optional(),
    rarity: z.string().min(1).max(48).optional(),
    quantity: z.number().int().min(1).max(1_000_000).optional(),
    holder: EntityHolderRefSchema.nullable().optional(),
    attributes: z.record(z.string().min(1).max(48), z.number().finite()).optional(),
  })
  .strict();
export type EntityCreateData = z.infer<typeof EntityCreateDataSchema>;

export const EntityCreateOperationSchema = z
  .object({
    op: z.literal('entity.create'),
    entityType: z.enum(['unit', 'item']),
    /** Temporary reference; later operations address it as "unit:new:<ref>" / "item:new:<ref>". */
    ref: z
      .string()
      .min(1)
      .max(48)
      .regex(/^[A-Za-z0-9_-]+$/, 'ref may contain letters, digits, "_" and "-"'),
    data: EntityCreateDataSchema,
    sourceOrderId,
  })
  .strict();

export const EntityRemoveOperationSchema = z
  .object({
    op: z.literal('entity.remove'),
    entity: EntityRefSchema,
    sourceOrderId,
  })
  .strict();

export const OperationSchema = z
  .discriminatedUnion('op', [
    EntityUpdateOperationSchema,
    AttrSetOperationSchema,
    AttrAddOperationSchema,
    UnitMoveOperationSchema,
    OwnershipSetOperationSchema,
    ItemAdjustOperationSchema,
    EntityCreateOperationSchema,
    EntityRemoveOperationSchema,
  ])
  .openapi('Operation');
export type Operation = z.infer<typeof OperationSchema>;

export const HistoryEntryDraftSchema = z
  .object({
    summary: z.string().min(1).max(2000),
    narrative: z.string().min(1).max(20000),
    events: z.array(z.string().min(1).max(500)).max(50),
  })
  .strict();
export type HistoryEntryDraft = z.infer<typeof HistoryEntryDraftSchema>;

export const CurrentStateDraftSchema = z
  .object({
    narrative: z.string().max(8000),
    keyFacts: z.array(z.string().max(500)).max(50),
    openThreads: z.array(z.string().max(500)).max(50),
  })
  .strict();
export type CurrentStateDraft = z.infer<typeof CurrentStateDraftSchema>;

export const TurnResolutionProposalSchema = z
  .object({
    orderResults: z.array(ModelOrderResultSchema).max(500),
    operations: z.array(OperationSchema).max(300),
    historyEntry: HistoryEntryDraftSchema,
    currentState: CurrentStateDraftSchema,
  })
  .strict()
  .openapi('TurnResolutionProposal');
export type TurnResolutionProposal = z.infer<typeof TurnResolutionProposalSchema>;

export const ResolutionAttemptSchema = z
  .object({
    attemptNumber: z.number().int().positive(),
    provider: z.string(),
    model: z.string(),
    params: z.record(z.string(), z.unknown()).nullable(),
    promptText: z.string().nullable(),
    rawOutput: z.string().nullable(),
    parsedOutput: z.unknown().nullable(),
    validationErrors: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .nullable(),
    tokenUsage: z.record(z.string(), z.unknown()).nullable(),
    durationMs: z.number().int().nonnegative().nullable(),
    providerRequestId: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .openapi('ResolutionAttempt');
export type ResolutionAttempt = z.infer<typeof ResolutionAttemptSchema>;
