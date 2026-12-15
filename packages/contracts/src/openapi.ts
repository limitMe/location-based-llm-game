import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { z } from './zod.js';
import { ProblemDetailsSchema } from './problems.js';
import {
  CreateSessionRequestSchema,
  CreateSessionResponseSchema,
  DeviceListResponseSchema,
  RegisterDeviceRequestSchema,
  RegisterDeviceResponseSchema,
  RevokeDeviceResponseSchema,
} from './auth.js';
import {
  ClaimCandidatesRequestSchema,
  ClaimCandidatesResponseSchema,
  ClaimRequestSchema,
  ClaimResponseSchema,
  ConfirmOrdersRequestSchema,
  ConfirmOrdersResponseSchema,
  CreatePairingRequestSchema,
  CreatePairingResponseSchema,
  GameSnapshotResponseSchema,
  OrderDraftResponseSchema,
  PublicGameResponseSchema,
  PutOrdersRequestSchema,
  RedeemPairingResponseSchema,
  SnapshotQuerySchema,
} from './game.js';
import { IsoDateTimeSchema, UuidSchema } from './primitives.js';
import { GameModelResponseSchema } from './model.js';

const registry = new OpenAPIRegistry();

const json = <T extends z.ZodTypeAny>(schema: T) => ({
  'application/json': { schema },
});
const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: ProblemDetailsSchema } },
});

const GameIdParams = z.object({ gameId: UuidSchema });
const IdempotencyHeaders = z.object({
  'idempotency-key': z
    .string()
    .min(8)
    .max(128)
    .optional()
    .openapi({
      description: 'Optional client-generated idempotency key for safe retries.',
      example: '01J8Z3K4M5N6P7Q8R9S0T1U2V3',
    }),
});

registry.register('ProblemDetails', ProblemDetailsSchema);

registry.registerPath({
  method: 'get',
  path: '/api/v1/health',
  tags: ['system'],
  summary: 'Liveness probe',
  responses: {
    200: {
      description: 'Service is up',
      content: json(z.object({ status: z.literal('ok'), serverTime: IsoDateTimeSchema })),
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/devices',
  tags: ['devices'],
  summary: 'Register an unbound browser device for a game',
  request: { body: { required: true, content: json(RegisterDeviceRequestSchema) } },
  responses: {
    201: {
      description: 'Device registered. The credential is shown only once.',
      content: json(RegisterDeviceResponseSchema),
    },
    400: problem('Invalid input'),
    404: problem('Game not found'),
    429: problem('Rate limited'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/sessions',
  tags: ['devices'],
  summary: 'Exchange a device credential for a short-lived session token',
  request: { body: { required: true, content: json(CreateSessionRequestSchema) } },
  responses: {
    200: {
      description: 'Session created',
      content: json(CreateSessionResponseSchema),
    },
    400: problem('Invalid input'),
    401: problem('Credential rejected or device revoked'),
    404: problem('Game or device not found'),
    429: problem('Rate limited'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/games/{gameId}/public',
  tags: ['games'],
  summary: 'Public game manifest, theme subset and claim policy',
  request: { params: GameIdParams },
  responses: {
    200: { description: 'Public game info', content: json(PublicGameResponseSchema) },
    404: problem('Game not found'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/games/{gameId}/claim/candidates',
  tags: ['identity'],
  summary: 'List unclaimed seats whose fences contain the provided fresh fix',
  request: {
    params: GameIdParams,
    body: { required: true, content: json(ClaimCandidatesRequestSchema) },
  },
  responses: {
    200: { description: 'Matching claimable players (empty when none match)', content: json(ClaimCandidatesResponseSchema) },
    400: problem('Invalid input'),
    401: problem('Missing, expired or revoked session'),
    409: problem('CLAIM_UNAVAILABLE for an unusable location sample'),
    429: problem('Rate limited'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/games/{gameId}/claim',
  tags: ['identity'],
  summary: 'Atomically claim an unclaimed seat using one fresh high-accuracy fix',
  request: {
    params: GameIdParams,
    headers: IdempotencyHeaders,
    body: { required: true, content: json(ClaimRequestSchema) },
  },
  responses: {
    200: { description: 'Bound player (or existing binding returned idempotently)', content: json(ClaimResponseSchema) },
    400: problem('Invalid input'),
    401: problem('Missing, expired or revoked session'),
    409: problem('CLAIM_UNAVAILABLE or IDEMPOTENCY_CONFLICT'),
    429: problem('Rate limited'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/games/{gameId}/state',
  tags: ['state'],
  summary: 'Full game snapshot for a bound device',
  request: {
    params: GameIdParams,
    query: SnapshotQuerySchema,
  },
  responses: {
    200: { description: 'Game snapshot', content: json(GameSnapshotResponseSchema) },
    400: problem('Invalid query'),
    401: problem('Missing, expired or revoked session'),
    403: problem('Device is not bound to a player'),
    404: problem('Game not found'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/games/{gameId}/model',
  tags: ['state'],
  summary: 'Redacted model profile metadata and token/cost usage metrics',
  request: { params: GameIdParams },
  responses: {
    200: { description: 'Model profile summary and usage metrics', content: json(GameModelResponseSchema) },
    401: problem('Missing, expired or revoked session'),
    403: problem('Device is not bound to a player'),
    404: problem('Game not found'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/games/{gameId}/events',
  tags: ['state'],
  summary: 'SSE stream. Carries only event notifications, never order text.',
  request: {
    params: GameIdParams,
    headers: z.object({
      'last-event-id': z.string().optional().openapi({ description: 'Last SSE event id seen by the client.' }),
    }),
  },
  responses: {
    200: {
      description: 'text/event-stream of GameEvent frames',
      content: { 'text/event-stream': { schema: z.string() } },
    },
    401: problem('Missing, expired or revoked session'),
    403: problem('Device is not bound to a player'),
  },
});

const TurnParams = GameIdParams.extend({ turn: z.number().int().min(1) });

registry.registerPath({
  method: 'put',
  path: '/api/v1/games/{gameId}/turns/{turn}/orders/me',
  tags: ['turns'],
  summary: 'Replace my draft orders for a turn (optimistic lock via If-Match revision)',
  request: {
    params: TurnParams,
    headers: z.object({
      'if-match': z
        .string()
        .openapi({ description: 'Current draft revision, e.g. 0 or "3".' }),
    }),
    body: { required: true, content: json(PutOrdersRequestSchema) },
  },
  responses: {
    200: { description: 'Draft replaced', content: json(OrderDraftResponseSchema) },
    400: problem('Invalid input or missing If-Match header'),
    401: problem('Missing, expired or revoked session'),
    403: problem('Device is not bound to a player'),
    409: problem('REVISION_CONFLICT or TURN_CLOSED'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/games/{gameId}/turns/{turn}/orders/me/confirm',
  tags: ['turns'],
  summary: 'Lock my current draft revision and confirm it (empty orders = standby)',
  request: {
    params: TurnParams,
    headers: IdempotencyHeaders,
    body: { required: true, content: json(ConfirmOrdersRequestSchema) },
  },
  responses: {
    200: { description: 'Confirmation recorded', content: json(ConfirmOrdersResponseSchema) },
    400: problem('Invalid input'),
    401: problem('Missing, expired or revoked session'),
    403: problem('Device is not bound to a player'),
    409: problem('REVISION_CONFLICT, TURN_CLOSED or IDEMPOTENCY_CONFLICT'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/games/{gameId}/me/devices',
  tags: ['trusted-devices'],
  summary: 'List trusted devices for the current player',
  request: { params: GameIdParams },
  responses: {
    200: { description: 'Trusted devices', content: json(DeviceListResponseSchema) },
    401: problem('Missing, expired or revoked session'),
    403: problem('Device is not bound to a player'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/games/{gameId}/me/device-pairings',
  tags: ['trusted-devices'],
  summary: 'Issue a one-time short-lived pairing code from a trusted device',
  request: {
    params: GameIdParams,
    headers: IdempotencyHeaders,
    body: { required: false, content: json(CreatePairingRequestSchema) },
  },
  responses: {
    201: { description: 'Pairing code issued', content: json(CreatePairingResponseSchema) },
    400: problem('Invalid input'),
    401: problem('Missing, expired or revoked session'),
    403: problem('Device is not bound to a player'),
    409: problem('IDEMPOTENCY_CONFLICT'),
    429: problem('Rate limited'),
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/games/{gameId}/device-pairings/{code}/redeem',
  tags: ['trusted-devices'],
  summary: 'Redeem a pairing code to bind the current device to the same player',
  request: {
    params: GameIdParams.extend({ code: z.string().min(4).max(32) }),
    headers: IdempotencyHeaders,
  },
  responses: {
    200: { description: 'Device bound to the player', content: json(RedeemPairingResponseSchema) },
    400: problem('PAIRING_CODE_INVALID'),
    401: problem('Missing, expired or revoked session'),
    409: problem('DEVICE_ALREADY_BOUND or IDEMPOTENCY_CONFLICT'),
    429: problem('Rate limited'),
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/v1/games/{gameId}/me/devices/{deviceId}',
  tags: ['trusted-devices'],
  summary: 'Revoke a trusted device. Rejected when it is the last trusted device.',
  request: { params: GameIdParams.extend({ deviceId: UuidSchema }) },
  responses: {
    200: { description: 'Device revoked', content: json(RevokeDeviceResponseSchema) },
    401: problem('Missing, expired or revoked session'),
    403: problem('Device is not bound to a player'),
    404: problem('Device not found for this player'),
    409: problem('LAST_DEVICE'),
  },
});

const AUTH_PATHS = [
  ['post', '/api/v1/games/{gameId}/claim'],
  ['get', '/api/v1/games/{gameId}/state'],
  ['get', '/api/v1/games/{gameId}/model'],
  ['get', '/api/v1/games/{gameId}/events'],
  ['put', '/api/v1/games/{gameId}/turns/{turn}/orders/me'],
  ['post', '/api/v1/games/{gameId}/turns/{turn}/orders/me/confirm'],
  ['get', '/api/v1/games/{gameId}/me/devices'],
  ['post', '/api/v1/games/{gameId}/me/device-pairings'],
  ['post', '/api/v1/games/{gameId}/device-pairings/{code}/redeem'],
  ['delete', '/api/v1/games/{gameId}/me/devices/{deviceId}'],
] as const;

export function generateOpenApiDocument(): Record<string, unknown> {
  const generator = new OpenApiGeneratorV31(registry.definitions);
  const document = generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Location-based LLM Game API',
      version: '0.1.0',
      description:
        'P0–P2 surface: device identity, geofence claim, trusted device pairing/revocation, turn drafts and confirmations, state snapshot, redacted model profile and usage metrics, and SSE notifications.',
    },
    servers: [{ url: '/', description: 'Same-origin deployment' }],
  });

  const doc = document as unknown as {
    components?: { securitySchemes?: Record<string, unknown> };
    paths?: Record<string, Record<string, { security?: unknown[] }>>;
  };
  doc.components = doc.components ?? {};
  doc.components.securitySchemes = {
    bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'opaque-session' },
  };
  for (const [method, path] of AUTH_PATHS) {
    const operation = doc.paths?.[path]?.[method];
    if (operation) operation.security = [{ bearerAuth: [] }];
  }
  return document as unknown as Record<string, unknown>;
}
