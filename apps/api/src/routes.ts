import { and, asc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  ClaimCandidatesRequestSchema,
  ClaimRequestSchema,
  ConfirmOrdersRequestSchema,
  CreatePairingRequestSchema,
  CreateSessionRequestSchema,
  PutOrdersRequestSchema,
  RegisterDeviceRequestSchema,
  SnapshotQuerySchema,
  UuidSchema,
  encodeSseComment,
  z,
} from '@geo/contracts';
import { normalizePairingCode } from '@geo/core';
import {
  createSecretResolver,
  dispatchJobs,
  getDailyUsageMetrics,
  getGameUsageMetrics,
  resolveModelProfile,
  type JobDispatcher,
} from '@geo/engine';
import {
  deviceBindings,
  devices,
  games,
  type AppDb,
} from '@geo/db';
import { ThemeNotFoundError, type ThemeRegistry } from '@geo/themes';
import type { AuthHooks } from './auth.js';
import type { AppConfig } from './config.js';
import { applyEffects } from './effects.js';
import { AppError } from './errors.js';
import { parseIdempotencyKey, parseInput, requestHash, sendOutcome } from './http.js';

import { runLockedGame } from './idempotency.js';
import type { RateLimiter } from './rateLimit.js';
import type { GameEventHub, HubSubscriber } from './realtime/eventHub.js';
import {
  claimSeatInTx,
  createSession,
  findClaimCandidatesInTx,
  hydratePairingResponse,
  issuePairingInTx,
  redeemPairingInTx,
  registerDevice,
  revokeDevice,
} from './services/identity.js';
import { buildSnapshot } from './services/snapshot.js';
import {
  confirmMyOrdersInTx,
  parseIfMatchHeader,
  putMyOrders,
} from './services/turns.js';
import { toIso, toIsoRequired } from './serializers.js';

export interface RouteContext {
  db: AppDb;
  config: AppConfig;
  themes: ThemeRegistry;
  hub: GameEventHub;
  limiter: RateLimiter;
  dispatcher: JobDispatcher;
  auth: AuthHooks;
}

const GameParamsSchema = z.object({ gameId: UuidSchema });
const TurnParamsSchema = z.object({
  gameId: UuidSchema,
  turn: z.coerce.number().int().min(1),
});

async function dispatchOrLog(
  dispatcher: JobDispatcher,
  jobs: Parameters<typeof dispatchJobs>[1],
  log: { warn: (obj: unknown, msg: string) => void },
): Promise<void> {
  if (jobs.length === 0) return;
  try {
    await dispatchJobs(dispatcher, jobs);
  } catch (error) {
    log.warn({ err: error }, 'failed to dispatch turn job; reconciliation will recover it');
  }
}

export function registerRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { db, config, themes, hub, limiter, dispatcher, auth } = ctx;

  // -------------------------------------------------------------------------
  // System
  // -------------------------------------------------------------------------
  app.get('/api/v1/health', async () => ({
    status: 'ok' as const,
    serverTime: new Date().toISOString(),
  }));

  // -------------------------------------------------------------------------
  // Device registration & sessions
  // -------------------------------------------------------------------------
  app.post('/api/v1/devices', async (request, reply) => {
    limiter.consume(`register-device:ip:${request.ip}`, config.rateLimit.registerDevicePerIp);
    const body = parseInput(RegisterDeviceRequestSchema, request.body);
    const result = await registerDevice(db, body);
    return reply.code(201).header('Cache-Control', 'no-store').send(result);
  });

  app.post('/api/v1/sessions', async (request, reply) => {
    limiter.consume(`session:ip:${request.ip}`, config.rateLimit.createSessionPerIp);
    const body = parseInput(CreateSessionRequestSchema, request.body);
    const result = await createSession(db, config, body);
    return reply.header('Cache-Control', 'no-store').send(result);
  });

  // -------------------------------------------------------------------------
  // Public game manifest
  // -------------------------------------------------------------------------
  app.get('/api/v1/games/:gameId/public', async (request, reply) => {
    const { gameId } = parseInput(GameParamsSchema, request.params);
    const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
    if (!game) throw new AppError('GAME_NOT_FOUND');

    let theme;
    try {
      theme = themes.getPublicManifest(game.themeId, game.themeVersion);
    } catch (error) {
      if (error instanceof ThemeNotFoundError) {
        throw new AppError('INTERNAL_ERROR', '游戏绑定的主题包不存在');
      }
      throw error;
    }

    return reply.header('Cache-Control', 'no-store').send({
      game: {
        id: game.id,
        title: game.title,
        themeId: game.themeId,
        themeVersion: game.themeVersion,
      },
      theme,
      claimPolicy: {
        maxAccuracyMeters: game.config.claimMaxAccuracyMeters,
        maxAgeSeconds: game.config.claimMaxAgeSeconds,
      },
      serverTime: new Date().toISOString(),
    });
  });

  // -------------------------------------------------------------------------
  // Geofence claim
  // -------------------------------------------------------------------------
  app.post(
    '/api/v1/games/:gameId/claim/candidates',
    { preHandler: auth.authenticate },
    async (request, reply) => {
      const authCtx = request.auth!;
      const { gameId } = parseInput(GameParamsSchema, request.params);
      limiter.consume(`claim-candidates:device:${authCtx.device.id}`, config.rateLimit.claimPerDevice);
      limiter.consume(`claim-candidates:ip:${request.ip}`, config.rateLimit.claimPerIp);
      const body = parseInput(ClaimCandidatesRequestSchema, request.body ?? {});
      const now = new Date();
      const location = body.location;

      const result = await runLockedGame(
        db,
        {
          lockGameId: gameId,
          scope: `claim-candidates:${gameId}:${authCtx.device.id}`,
          requestHash: requestHash({
            op: 'claim-candidates',
            gameId,
            deviceId: authCtx.device.id,
            location: {
              lat: location.lat,
              lng: location.lng,
              accuracy: location.accuracy,
              capturedAt: location.capturedAt,
            },
          }),
          ttlSeconds: config.idempotencyTtlSeconds,
          now,
        },
        (tx, game) =>
          findClaimCandidatesInTx(tx, game, {
            deviceId: authCtx.device.id,
            location,
            now,
          }),
      );

      reply.header('Cache-Control', 'no-store');
      return sendOutcome(reply, result);
    },
  );

  app.post(
    '/api/v1/games/:gameId/claim',
    { preHandler: auth.authenticate },
    async (request, reply) => {
      const authCtx = request.auth!;
      const { gameId } = parseInput(GameParamsSchema, request.params);
      limiter.consume(`claim:device:${authCtx.device.id}`, config.rateLimit.claimPerDevice);
      limiter.consume(`claim:ip:${request.ip}`, config.rateLimit.claimPerIp);
      const idempotencyKey = parseIdempotencyKey(request);
      const body = parseInput(ClaimRequestSchema, request.body ?? {});
      const location = body.location ?? null;
      const now = new Date();

      const result = await runLockedGame(
        db,
        {
          lockGameId: gameId,
          scope: `claim:${gameId}:${authCtx.device.id}`,
          key: idempotencyKey,
          requestHash: requestHash({
            op: 'claim',
            gameId,
            deviceId: authCtx.device.id,
            playerId: body.playerId ?? null,
            location: location
              ? {
                  lat: location.lat,
                  lng: location.lng,
                  accuracy: location.accuracy,
                  capturedAt: location.capturedAt,
                }
              : null,
          }),
          ttlSeconds: config.idempotencyTtlSeconds,
          now,
        },
        (tx, game) =>
          claimSeatInTx(tx, game, {
            deviceId: authCtx.device.id,
            location,
            ...(body.playerId ? { playerId: body.playerId } : {}),
            now,
          }),
      );

      applyEffects(hub, result.effects);
      reply.header('Cache-Control', 'no-store');
      return sendOutcome(reply, result);
    },
  );

  // -------------------------------------------------------------------------
  // State snapshot
  // -------------------------------------------------------------------------
  app.get(
    '/api/v1/games/:gameId/state',
    { preHandler: [auth.authenticate, auth.requireBound] },
    async (request, reply) => {
      const authCtx = request.auth!;
      const { gameId } = parseInput(GameParamsSchema, request.params);
      const query = parseInput(SnapshotQuerySchema, request.query ?? {});
      const snapshot = await buildSnapshot(db, themes, {
        gameId,
        deviceId: authCtx.device.id,
        playerId: authCtx.player!.id,
        ...(query.historyLimit !== undefined ? { historyLimit: query.historyLimit } : {}),
        ...(query.historyBeforeTurn !== undefined ? { historyBeforeTurn: query.historyBeforeTurn } : {}),
      });
      return reply.header('Cache-Control', 'no-store').send(snapshot);
    },
  );

  // -------------------------------------------------------------------------
  // Turn orders: draft (PUT, If-Match revision) & confirm (POST, idempotent)
  // -------------------------------------------------------------------------
  app.put(
    '/api/v1/games/:gameId/turns/:turn/orders/me',
    { preHandler: [auth.authenticate, auth.requireBound] },
    async (request, reply) => {
      const authCtx = request.auth!;
      const { gameId, turn } = parseInput(TurnParamsSchema, request.params);
      const revision = parseIfMatchHeader(request.headers['if-match']);
      const body = parseInput(PutOrdersRequestSchema, request.body ?? {});
      const result = await putMyOrders(db, {
        gameId,
        turnNumber: turn,
        playerId: authCtx.player!.id,
        revision,
        orders: body.orders,
      });
      return reply
        .header('Cache-Control', 'no-store')
        .header('ETag', `"${result.revision}"`)
        .send(result);
    },
  );

  app.post(
    '/api/v1/games/:gameId/turns/:turn/orders/me/confirm',
    { preHandler: [auth.authenticate, auth.requireBound] },
    async (request, reply) => {
      const authCtx = request.auth!;
      const { gameId, turn } = parseInput(TurnParamsSchema, request.params);
      const idempotencyKey = parseIdempotencyKey(request);
      if (!idempotencyKey) {
        throw new AppError('VALIDATION_ERROR', '确认指令需要 Idempotency-Key 请求头', {
          issues: [
            { path: 'header.idempotency-key', message: 'is required for confirm; retries must reuse it' },
          ],
        });
      }
      const body = parseInput(ConfirmOrdersRequestSchema, request.body ?? {});
      const now = new Date();
      const playerId = authCtx.player!.id;

      const result = await runLockedGame(
        db,
        {
          lockGameId: gameId,
          scope: `confirm:${gameId}:${playerId}`,
          key: idempotencyKey,
          requestHash: requestHash({
            op: 'confirm',
            gameId,
            playerId,
            turn,
            revision: body.revision,
          }),
          ttlSeconds: config.idempotencyTtlSeconds,
          now,
        },
        (tx, game) =>
          confirmMyOrdersInTx(tx, game, themes, {
            turnNumber: turn,
            playerId,
            revision: body.revision,
            now,
          }),
      );

      applyEffects(hub, result.effects);
      await dispatchOrLog(dispatcher, result.jobs, request.log);
      reply.header('Cache-Control', 'no-store');
      return sendOutcome(reply, result);
    },
  );

  // -------------------------------------------------------------------------
  // Redacted model profile + token/cost metrics (never returns secret values)
  // -------------------------------------------------------------------------
  app.get(
    '/api/v1/games/:gameId/model',
    { preHandler: [auth.authenticate, auth.requireBound] },
    async (request, reply) => {
      const { gameId } = parseInput(GameParamsSchema, request.params);
      const [game] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
      if (!game) throw new AppError('GAME_NOT_FOUND');
      const secrets = createSecretResolver({
        db,
        env: process.env,
        masterKey: process.env.MODEL_SECRET_KEY,
      });
      let resolved;
      try {
        resolved = await resolveModelProfile(db, game.config.modelProfileId, secrets);
      } catch (error) {
        throw new AppError(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : '模型配置不可用',
        );
      }
      const metrics = await getGameUsageMetrics(db, gameId);
      const dailyUsage = await getDailyUsageMetrics(db, { gameId, sinceDays: 14 });
      const s = resolved.summary;
      return reply.header('Cache-Control', 'no-store').send({
        profile: {
          id: s.id,
          name: s.name,
          provider: s.provider,
          baseUrl: s.baseUrl,
          model: s.model,
          timeoutSeconds: s.timeoutSeconds,
          params: s.params,
          secretRef: s.secretRef,
          secretSource: s.secretSource,
          secretConfigured: s.secretConfigured,
          enabled: s.enabled,
        },
        metrics,
        dailyUsage,
        serverTime: new Date().toISOString(),
      });
    },
  );

  // -------------------------------------------------------------------------
  // SSE stream (fetch-based, Authorization header, Last-Event-ID replay)
  // -------------------------------------------------------------------------
  app.get(
    '/api/v1/games/:gameId/events',
    { preHandler: [auth.authenticate, auth.requireBound] },
    async (request, reply) => {
      const authCtx = request.auth!;
      const { gameId } = parseInput(GameParamsSchema, request.params);
      const lastHeader = request.headers['last-event-id'];
      const lastEventId =
        typeof lastHeader === 'string' && lastHeader.length > 0
          ? lastHeader
          : Array.isArray(lastHeader) && lastHeader[0]
            ? lastHeader[0]
            : null;

      reply.hijack();
      const raw = reply.raw;
      raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      raw.flushHeaders();
      raw.write(encodeSseComment('connected'));

      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let expiry: ReturnType<typeof setTimeout> | null = null;

      const subscriber: HubSubscriber = {
        gameId,
        deviceId: authCtx.device.id,
        send(frame: string) {
          if (closed || raw.writableEnded || raw.destroyed) return;
          try {
            raw.write(frame);
          } catch {
            subscriber.close();
          }
        },
        close() {
          if (closed) return;
          closed = true;
          if (heartbeat) clearInterval(heartbeat);
          if (expiry) clearTimeout(expiry);
          hub.unsubscribe(gameId, subscriber);
          if (!raw.writableEnded && !raw.destroyed) {
            try {
              raw.end();
            } catch {
              // socket already gone
            }
          }
        },
      };

      const subscription = hub.subscribe(gameId, subscriber, lastEventId);
      if (subscription.resyncFrame) {
        subscriber.send(subscription.resyncFrame);
      } else {
        for (const frame of subscription.replayFrames) subscriber.send(frame);
      }

      heartbeat = setInterval(() => subscriber.send(encodeSseComment('ping')), config.sseHeartbeatMs);
      heartbeat.unref?.();

      const msUntilExpiry = authCtx.session.exp * 1000 - Date.now();
      if (msUntilExpiry > 0) {
        expiry = setTimeout(() => {
          subscriber.send(encodeSseComment('session_expired'));
          subscriber.close();
        }, msUntilExpiry);
        expiry.unref?.();
      } else {
        subscriber.close();
      }

      request.raw.on('close', () => subscriber.close());
      request.raw.on('error', () => subscriber.close());
    },
  );

  // -------------------------------------------------------------------------
  // Trusted devices
  // -------------------------------------------------------------------------
  app.get(
    '/api/v1/games/:gameId/me/devices',
    { preHandler: [auth.authenticate, auth.requireBound] },
    async (request, reply) => {
      const authCtx = request.auth!;
      const { gameId } = parseInput(GameParamsSchema, request.params);
      const rows = await db
        .select({ device: devices, binding: deviceBindings })
        .from(deviceBindings)
        .innerJoin(devices, eq(devices.id, deviceBindings.deviceId))
        .where(
          and(
            eq(deviceBindings.gameId, gameId),
            eq(deviceBindings.playerId, authCtx.player!.id),
            isNull(deviceBindings.revokedAt),
            isNull(devices.revokedAt),
          ),
        )
        .orderBy(asc(deviceBindings.boundAt), asc(deviceBindings.id));

      return reply.header('Cache-Control', 'no-store').send({
        devices: rows.map(({ device, binding }) => ({
          id: device.id,
          gameId: device.gameId,
          label: device.label,
          boundAt: toIsoRequired(binding.boundAt),
          boundVia: binding.boundVia,
          lastSeenAt: toIso(device.lastSeenAt),
          isCurrent: device.id === authCtx.device.id,
        })),
      });
    },
  );

  app.post(
    '/api/v1/games/:gameId/me/device-pairings',
    { preHandler: [auth.authenticate, auth.requireBound] },
    async (request, reply) => {
      const authCtx = request.auth!;
      const { gameId } = parseInput(GameParamsSchema, request.params);
      limiter.consume(
        `pairing-create:device:${authCtx.device.id}`,
        config.rateLimit.createPairingPerDevice,
      );
      const idempotencyKey = parseIdempotencyKey(request);
      const body = parseInput(CreatePairingRequestSchema, request.body ?? {});
      const ttlSeconds = body.ttlSeconds ?? config.pairingTtlSecondsDefault;
      if (ttlSeconds > config.pairingMaxTtlSeconds) {
        throw new AppError('VALIDATION_ERROR', '配对码有效期超过上限', {
          issues: [
            {
              path: 'ttlSeconds',
              message: `must be <= ${config.pairingMaxTtlSeconds}`,
            },
          ],
        });
      }
      const now = new Date();

      const result = await runLockedGame(
        db,
        {
          lockGameId: gameId,
          scope: `pairing-create:${gameId}:${authCtx.device.id}`,
          key: idempotencyKey,
          requestHash: requestHash({
            op: 'pairing-create',
            gameId,
            deviceId: authCtx.device.id,
            playerId: authCtx.player!.id,
            ttlSeconds,
          }),
          ttlSeconds: config.idempotencyTtlSeconds,
          now,
        },
        (tx, game) =>
          issuePairingInTx(tx, config, {
            gameId: game.id,
            playerId: authCtx.player!.id,
            deviceId: authCtx.device.id,
            ttlSeconds,
            now,
          }),
      );

      // The plaintext code is derived on demand from the stored pairing id;
      // idempotency records never contain the code itself.
      const responseBody = hydratePairingResponse(config, result.storedBody);
      return reply
        .code(result.status)
        .header('Cache-Control', 'no-store')
        .send(responseBody);
    },
  );

  app.post(
    '/api/v1/games/:gameId/device-pairings/:code/redeem',
    { preHandler: auth.authenticate },
    async (request, reply) => {
      const authCtx = request.auth!;
      const params = parseInput(
        z.object({ gameId: UuidSchema, code: z.string().min(1).max(64) }),
        request.params,
      );
      limiter.consume(`redeem:device:${authCtx.device.id}`, config.rateLimit.redeemPerDevice);
      limiter.consume(`redeem:ip:${request.ip}`, config.rateLimit.redeemPerIp);
      const idempotencyKey = parseIdempotencyKey(request);
      const normalized = normalizePairingCode(params.code);
      const now = new Date();

      const result = await runLockedGame(
        db,
        {
          lockGameId: params.gameId,
          scope: `redeem:${params.gameId}:${authCtx.device.id}`,
          key: idempotencyKey,
          requestHash: requestHash({
            op: 'redeem',
            gameId: params.gameId,
            deviceId: authCtx.device.id,
            code: normalized ?? params.code,
          }),
          ttlSeconds: config.idempotencyTtlSeconds,
          now,
        },
        (tx, game) =>
          redeemPairingInTx(tx, config, {
            game,
            deviceId: authCtx.device.id,
            rawCode: params.code,
            now,
          }),
      );

      applyEffects(hub, result.effects);
      reply.header('Cache-Control', 'no-store');
      return sendOutcome(reply, result);
    },
  );

  app.delete(
    '/api/v1/games/:gameId/me/devices/:deviceId',
    { preHandler: [auth.authenticate, auth.requireBound] },
    async (request, reply) => {
      const authCtx = request.auth!;
      const params = parseInput(
        z.object({ gameId: UuidSchema, deviceId: UuidSchema }),
        request.params,
      );
      const result = await revokeDevice(db, {
        gameId: params.gameId,
        actorDeviceId: authCtx.device.id,
        playerId: authCtx.player!.id,
        targetDeviceId: params.deviceId,
        now: new Date(),
      });
      applyEffects(hub, result.effects ?? []);
      reply.header('Cache-Control', 'no-store');
      return sendOutcome(reply, result);
    },
  );
}
