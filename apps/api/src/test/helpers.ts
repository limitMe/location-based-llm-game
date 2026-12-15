import type { FastifyInstance } from 'fastify';
import { SseParser, type SseMessage } from '@geo/contracts';
import {
  createPgliteDatabase,
  claimFences,
  type AppDb,
  type DatabaseHandle,
} from '@geo/db';
import { defaultThemeRegistry } from '@geo/themes';
import { eq } from 'drizzle-orm';
import { PgBossQueue, type ModelProvider } from '@geo/engine';
import { buildApp } from '../app.js';
import { createTestConfig, type AppConfig } from '../config.js';
import { GameEventHub } from '../realtime/eventHub.js';
import { buildDemoSeed, seedGame, type SeedResult } from '../services/seed.js';

export interface TestContext {
  handle: DatabaseHandle;
  db: AppDb;
  app: FastifyInstance;
  config: AppConfig;
  hub: GameEventHub;
  queue: PgBossQueue | null;
  baseUrl: string;
  gameId: string;
  seeded: SeedResult;
  close(): Promise<void>;
}

export interface TestWorkerOptions {
  provider?: ModelProvider;
  reconcileMs?: number;
  pollingIntervalSeconds?: number;
}

export async function createTestContext(
  options: {
    seed?: unknown;
    configOverrides?: Partial<AppConfig>;
    hubOptions?: { maxBuffer?: number };
    worker?: TestWorkerOptions;
  } = {},
): Promise<TestContext> {
  const handle = await createPgliteDatabase();
  await handle.migrate();
  const config = createTestConfig(options.configOverrides);
  const hub = new GameEventHub(options.hubOptions);
  let queue: PgBossQueue | null = null;
  let workers: { stop(): Promise<void> } | null = null;
  if (options.worker) {
    queue = new PgBossQueue({
      pglite: handle.raw!.pglite!,
      pollingIntervalSeconds: options.worker.pollingIntervalSeconds ?? 0.5,
    });
    await queue.start();
    workers = await queue.startWorkers(
      {
        db: handle.db,
        themes: defaultThemeRegistry,
        ...(options.worker.provider ? { provider: options.worker.provider } : {}),
      },
      { reconcileMs: options.worker.reconcileMs ?? 0 },
    );
  }
  const app = buildApp({
    db: handle.db,
    config,
    hub,
    ...(queue ? { dispatcher: queue } : {}),
    logger: false,
  });
  const seeded = await seedGame(handle.db, defaultThemeRegistry, options.seed ?? buildDemoSeed());
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind test server');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    handle,
    db: handle.db,
    app,
    config,
    hub,
    queue,
    baseUrl,
    gameId: seeded.gameId,
    seeded,
    async close() {
      await workers?.stop();
      hub.closeAll();
      const closing = app.close();
      app.server.closeAllConnections?.();
      await closing;
      await queue?.stop();
      await handle.close();
    },
  };
}

export async function registerDevice(
  app: FastifyInstance,
  gameId: string,
  label = '测试浏览器',
): Promise<{ deviceId: string; gameId: string; deviceCredential: string; registeredAt: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/devices',
    payload: { gameId, label },
  });
  if (res.statusCode !== 201) {
    throw new Error(`registerDevice failed: ${res.statusCode} ${res.body}`);
  }
  return res.json();
}

export async function createSession(
  app: FastifyInstance,
  gameId: string,
  deviceId: string,
  credential: string,
): Promise<{
  token: string;
  expiresAt: string;
  serverTime: string;
  device: { id: string; gameId: string; label: string };
  player: { id: string; name: string; status: string } | null;
  stateVersion: number | null;
}> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/sessions',
    payload: { gameId, deviceId, deviceCredential: credential },
  });
  if (res.statusCode !== 200) {
    throw new Error(`createSession failed: ${res.statusCode} ${res.body}`);
  }
  return res.json();
}

export interface DeviceActor {
  deviceId: string;
  credential: string;
  token: string;
  playerId: string | null;
}

export async function registerActor(
  app: FastifyInstance,
  gameId: string,
  label = '测试浏览器',
): Promise<DeviceActor> {
  const device = await registerDevice(app, gameId, label);
  const session = await createSession(app, gameId, device.deviceId, device.deviceCredential);
  return {
    deviceId: device.deviceId,
    credential: device.deviceCredential,
    token: session.token,
    playerId: session.player?.id ?? null,
  };
}

export async function fenceCenterFor(
  db: AppDb,
  playerId: string,
): Promise<{ lat: number; lng: number; radiusMeters: number }> {
  const [fence] = await db
    .select()
    .from(claimFences)
    .where(eq(claimFences.playerId, playerId))
    .limit(1);
  if (!fence || fence.centerLat === null || fence.centerLng === null || fence.radiusMeters === null) {
    throw new Error('Fence not found for player');
  }
  return { lat: fence.centerLat, lng: fence.centerLng, radiusMeters: fence.radiusMeters };
}

export function freshLocation(
  lat: number,
  lng: number,
  overrides: Partial<{ accuracy: number; capturedAt: string }> = {},
): { lat: number; lng: number; accuracy: number; capturedAt: string } {
  return {
    lat,
    lng,
    accuracy: overrides.accuracy ?? 12,
    capturedAt: overrides.capturedAt ?? new Date().toISOString(),
  };
}

export async function claim(
  app: FastifyInstance,
  gameId: string,
  token: string,
  location: { lat: number; lng: number; accuracy: number; capturedAt: string } | null,
  idempotencyKey?: string,
  playerId?: string,
): Promise<{ statusCode: number; body: Record<string, unknown>; headers: Record<string, unknown> }> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/games/${gameId}/claim`,
    headers,
    payload: { location, ...(playerId ? { playerId } : {}) },
  });
  return {
    statusCode: res.statusCode,
    body: res.json() as Record<string, unknown>,
    headers: res.headers as Record<string, unknown>,
  };
}

export async function claimCandidates(
  app: FastifyInstance,
  gameId: string,
  token: string,
  location: { lat: number; lng: number; accuracy: number; capturedAt: string } | null,
): Promise<{ statusCode: number; body: Record<string, unknown>; headers: Record<string, unknown> }> {
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/games/${gameId}/claim/candidates`,
    headers: { authorization: `Bearer ${token}` },
    payload: { location },
  });
  return {
    statusCode: res.statusCode,
    body: res.json() as Record<string, unknown>,
    headers: res.headers as Record<string, unknown>,
  };
}

export async function authorizedHeaders(token: string, extra: Record<string, string> = {}) {
  return { authorization: `Bearer ${token}`, ...extra };
}

export class SseTestReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly parser = new SseParser();
  private queue: SseMessage[] = [];
  private readonly decoder = new TextDecoder();
  private readonly timeoutMs: number;

  constructor(response: Response, timeoutMs = 3000) {
    if (!response.body) throw new Error('SSE response has no body');
    this.reader = response.body.getReader();
    this.timeoutMs = timeoutMs;
  }

  async next(predicate?: (message: SseMessage) => boolean): Promise<SseMessage> {
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      const index = predicate ? this.queue.findIndex(predicate) : 0;
      if (index !== -1 && this.queue[index]) {
        const [message] = this.queue.splice(index, 1);
        return message!;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Timed out waiting for SSE message');
      const result = await Promise.race([
        this.reader.read(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out waiting for SSE message')), remaining),
        ),
      ]);
      if (result.done) throw new Error('SSE stream closed');
      const parsed = this.parser.feed(this.decoder.decode(result.value, { stream: true }));
      for (const message of parsed) {
        if (message.event !== undefined || message.data !== '') this.queue.push(message);
      }
    }
  }

  async expectClosed(timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Timed out waiting for SSE stream to close');
      const result = await Promise.race([
        this.reader.read(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out waiting for SSE stream to close')), remaining),
        ),
      ]);
      if (result.done) return;
    }
  }

  cancel(): void {
    void this.reader.cancel().catch(() => undefined);
  }
}

export async function openSse(
  baseUrl: string,
  gameId: string,
  token: string,
  lastEventId?: string | null,
  signal?: AbortSignal,
): Promise<{ response: Response; reader: SseTestReader }> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    accept: 'text/event-stream',
  };
  if (lastEventId) headers['last-event-id'] = lastEventId;
  const response = await fetch(`${baseUrl}/api/v1/games/${gameId}/events`, {
    headers,
    ...(signal ? { signal } : {}),
  });
  return {
    response,
    reader: response.ok ? new SseTestReader(response) : new SseTestReader(new Response('')),
  };
}

/** Poll until a predicate is true (used for fire-and-forget SSE delivery). */
export async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
