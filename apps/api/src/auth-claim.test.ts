import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex, uuidv7 } from '@geo/core';
import {
  claimFences,
  deviceBindings,
  devices,
  games,
  historyEntries,
  players,
  type AppDb,
} from '@geo/db';
import {
  authorizedHeaders,
  claim,
  claimCandidates,
  createSession,
  createTestContext,
  fenceCenterFor,
  freshLocation,
  registerActor,
  registerDevice,
  type TestContext,
} from './test/helpers.js';

const contexts: TestContext[] = [];
async function setup(
  ...args: Parameters<typeof createTestContext>
): Promise<TestContext> {
  const ctx = await createTestContext(...args);
  contexts.push(ctx);
  return ctx;
}

afterEach(async () => {
  while (contexts.length > 0) {
    await contexts.pop()!.close();
  }
});

async function countBindings(db: AppDb, playerId: string): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`cast(count(*) as int)` })
    .from(deviceBindings)
    .where(eq(deviceBindings.playerId, playerId));
  return Number(rows[0]?.count ?? 0);
}

describe('P0 identity: devices, sessions, geofence claim, snapshot', () => {
  it('serves public game manifest without server-only theme material', async () => {
    const ctx = await setup();
    const res = await ctx.app.inject({ method: 'GET', url: `/api/v1/games/${ctx.gameId}/public` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.game.id).toBe(ctx.gameId);
    expect(body.game.themeId).toBe('three-kingdoms');
    expect(body.theme.id).toBe('three-kingdoms');
    expect(body.theme.terms.player).toBe('诸侯');
    expect(body.claimPolicy).toEqual({ maxAccuracyMeters: 1000, maxAgeSeconds: 30 });
    expect(body.serverTime).toBeTruthy();
    expect(res.body).not.toContain('你是冷兵器');
    expect(res.body).not.toContain('prompts');
    expect(res.body).not.toContain('allowedOperations');
  });

  it('returns GAME_NOT_FOUND for unknown public game and register device on unknown game', async () => {
    const ctx = await setup();
    const missing = uuidv7();
    const pub = await ctx.app.inject({ method: 'GET', url: `/api/v1/games/${missing}/public` });
    expect(pub.statusCode).toBe(404);
    expect(pub.json().code).toBe('GAME_NOT_FOUND');
    expect(pub.headers['content-type']).toContain('application/problem+json');

    const reg = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/devices',
      payload: { gameId: missing, label: '手机' },
    });
    expect(reg.statusCode).toBe(404);
    expect(reg.json().code).toBe('GAME_NOT_FOUND');
  });

  it('registers a device, stores only the credential hash, and exchanges sessions', async () => {
    const ctx = await setup();
    const registered = await registerDevice(ctx.app, ctx.gameId, '我的手机');
    expect(registered.deviceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(registered.deviceCredential.length).toBeGreaterThanOrEqual(32);

    const [row] = await ctx.db.select().from(devices).where(eq(devices.id, registered.deviceId));
    expect(row).toBeTruthy();
    expect(row!.credentialHash).toBe(sha256Hex(registered.deviceCredential));
    expect(row!.credentialHash).not.toBe(registered.deviceCredential);
    expect(JSON.stringify(row)).not.toContain(registered.deviceCredential);
    expect(row!.label).toBe('我的手机');

    const session = await createSession(ctx.app, ctx.gameId, registered.deviceId, registered.deviceCredential);
    expect(session.token.length).toBeGreaterThan(16);
    expect(session.player).toBeNull();
    expect(session.device.id).toBe(registered.deviceId);
    expect(session.stateVersion).toBeNull();
    expect(session.expiresAt).toBeTruthy();
    expect(JSON.stringify(session)).not.toContain('credentialHash');

    const [after] = await ctx.db.select().from(devices).where(eq(devices.id, registered.deviceId));
    expect(after!.lastSeenAt).toBeInstanceOf(Date);

    const wrong = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { gameId: ctx.gameId, deviceId: registered.deviceId, deviceCredential: 'x'.repeat(48) },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().code).toBe('UNAUTHENTICATED');

    const badBody = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/devices',
      payload: { gameId: ctx.gameId, label: '' },
    });
    expect(badBody.statusCode).toBe(400);
    expect(badBody.json().code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(badBody.json().issues)).toBe(true);
  });

  it('blocks unbound devices from game content, devices and SSE', async () => {
    const ctx = await setup();
    const actor = await registerActor(ctx.app, ctx.gameId, '未绑定');
    const headers = await authorizedHeaders(actor.token);
    for (const [method, url] of [
      ['GET', `/api/v1/games/${ctx.gameId}/state`],
      ['GET', `/api/v1/games/${ctx.gameId}/me/devices`],
      ['GET', `/api/v1/games/${ctx.gameId}/events`],
    ] as const) {
      const res = await ctx.app.inject({ method, url, headers });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('DEVICE_UNBOUND');
    }
    const pairing = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/games/${ctx.gameId}/me/device-pairings`,
      headers,
      payload: {},
    });
    expect(pairing.statusCode).toBe(403);
    expect(pairing.json().code).toBe('DEVICE_UNBOUND');

    const noAuth = await ctx.app.inject({ method: 'GET', url: `/api/v1/games/${ctx.gameId}/state` });
    expect(noAuth.statusCode).toBe(401);
    expect(noAuth.json().code).toBe('UNAUTHENTICATED');
  });

  it('claims a seat inside its fence exactly once and returns the full snapshot', async () => {
    const ctx = await setup();
    const target = ctx.seeded.players[0]!;
    const center = await fenceCenterFor(ctx.db, target.id);
    const actor = await registerActor(ctx.app, ctx.gameId, '曹操的手机');

    const result = await claim(ctx.app, ctx.gameId, actor.token, freshLocation(center.lat, center.lng));
    expect(result.statusCode).toBe(200);
    expect(result.body.bound).toBe(true);
    expect((result.body.player as { id: string }).id).toBe(target.id);
    expect(result.body.stateVersion).toBe(2);

    const [fence] = await ctx.db.select().from(claimFences).where(eq(claimFences.playerId, target.id));
    expect(fence!.consumedAt).toBeInstanceOf(Date);
    expect(fence!.consumedByDeviceId).toBe(actor.deviceId);

    const [playerRow] = await ctx.db.select().from(players).where(eq(players.id, target.id));
    expect(playerRow!.status).toBe('active');
    const [binding] = await ctx.db.select().from(deviceBindings).where(eq(deviceBindings.deviceId, actor.deviceId));
    expect(binding!.playerId).toBe(target.id);
    expect(binding!.boundVia).toBe('claim');

    const session = await createSession(ctx.app, ctx.gameId, actor.deviceId, actor.credential);
    expect(session.player?.id).toBe(target.id);
    expect(session.stateVersion).toBe(2);

    const snapRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/games/${ctx.gameId}/state`,
      headers: await authorizedHeaders(actor.token),
    });
    expect(snapRes.statusCode).toBe(200);
    const snapshot = snapRes.json();
    expect(snapshot.stateVersion).toBe(2);
    expect(snapshot.game.title).toBe('三国割据 · 演示局');
    expect(snapshot.game.gameTimeLabel).toBe('初平元年 · 春');
    expect(snapshot.game.phase).toBe('frozen');
    expect(snapshot.game.deadlineAt).toBeNull();
    expect(snapshot.theme.id).toBe('three-kingdoms');
    expect(snapshot.me.player.id).toBe(target.id);
    expect(snapshot.me.deviceId).toBe(actor.deviceId);
    expect(snapshot.players).toHaveLength(3);
    expect(snapshot.cities).toHaveLength(4);
    expect(snapshot.units).toHaveLength(5);
    expect(snapshot.items).toHaveLength(3);
    expect(snapshot.currentState.keyFacts.length).toBeGreaterThan(0);
    expect(snapshot.history).toEqual({ entries: [], nextBeforeTurn: null });
    expect(snapshot.turn.number).toBe(1);
    expect(snapshot.turn.confirmation).toEqual({ confirmed: 0, total: 1 });
    expect(snapshot.turn.myOrder).toEqual({
      revision: 0,
      orders: [],
      confirmedAt: null,
      confirmedOrders: null,
    });
    expect(snapshot.serverTime).toBeTruthy();

    // Items belong directly to players (factions); unaligned items stay null.
    const seal = snapshot.items.find((item: { name: string }) => item.name === '传国玉玺');
    expect(seal.ownerPlayerId).toBeNull();
    const grain = snapshot.items.find((item: { name: string }) => item.name === '粮草');
    expect(grain.ownerPlayerId).toBe(ctx.seeded.players.find((p) => p.key === 'cao')!.id);
    const archers = snapshot.units.find((unit: { name: string }) => unit.name === '徐州弓手');
    expect(archers.locationCityId).toBeNull();
    expect(typeof archers.lat).toBe('number');

    // Secrets never appear in the snapshot.
    const raw = JSON.stringify(snapshot);
    for (const fenceId of ctx.seeded.fenceIds) expect(raw).not.toContain(fenceId);
    expect(raw).not.toContain('geometry');
    expect(raw).not.toContain(actor.credential);
    expect(raw).not.toContain('credentialHash');
    expect(raw).not.toContain('codeHash');
  });

  it('rejects a second new browser at the same consumed fence and leaves the world unchanged', async () => {
    const ctx = await setup();
    const target = ctx.seeded.players[0]!;
    const center = await fenceCenterFor(ctx.db, target.id);
    const first = await registerActor(ctx.app, ctx.gameId, '第一台');
    expect((await claim(ctx.app, ctx.gameId, first.token, freshLocation(center.lat, center.lng))).statusCode).toBe(200);

    const second = await registerActor(ctx.app, ctx.gameId, '第二台');
    const again = await claim(ctx.app, ctx.gameId, second.token, freshLocation(center.lat, center.lng));
    expect(again.statusCode).toBe(409);
    expect((again.body as { code: string }).code).toBe('CLAIM_UNAVAILABLE');
    expect(again.headers['content-type']).toContain('application/problem+json');
    expect(JSON.stringify(again.body)).not.toContain(target.name);
    expect(JSON.stringify(again.body)).not.toContain('fence');

    expect(await countBindings(ctx.db, target.id)).toBe(1);
    const [game] = await ctx.db.select().from(games).where(eq(games.id, ctx.gameId));
    expect(game!.stateVersion).toBe(2);

    const state = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/games/${ctx.gameId}/state`,
      headers: await authorizedHeaders(second.token),
    });
    expect(state.statusCode).toBe(403);
  });

  it('lists matching claim candidates without consuming them, and claims the chosen overlapping seat', async () => {
    const { buildDemoSeed } = await import('./services/seed.js');
    const firstSeed = buildDemoSeed();
    const sharedFence = JSON.parse(JSON.stringify(firstSeed.players[0]!.fence));
    firstSeed.players[1]!.fence = sharedFence;
    firstSeed.players[2]!.fence = sharedFence;
    const ctx = await setup({ seed: firstSeed });
    const center = { lat: sharedFence.center.lat, lng: sharedFence.center.lng };
    const actor = await registerActor(ctx.app, ctx.gameId, '多人现场');
    const fix = freshLocation(center.lat, center.lng);

    const preview = await claimCandidates(ctx.app, ctx.gameId, actor.token, fix);
    expect(preview.statusCode).toBe(200);
    const candidates = preview.body.candidates as Array<{ id: string; name: string }>;
    expect(candidates).toHaveLength(3);
    expect(candidates.map((c) => c.id)).toEqual(ctx.seeded.players.map((p) => p.id));

    const [unchangedGame] = await ctx.db.select().from(games).where(eq(games.id, ctx.gameId));
    expect(unchangedGame!.stateVersion).toBe(1);
    const unconsumed = await ctx.db
      .select()
      .from(claimFences)
      .where(eq(claimFences.gameId, ctx.gameId));
    expect(unconsumed.every((fence) => fence.consumedAt === null)).toBe(true);

    const outside = await claimCandidates(
      ctx.app,
      ctx.gameId,
      actor.token,
      freshLocation(center.lat + 0.05, center.lng + 0.05),
    );
    expect(outside.statusCode).toBe(200);
    expect(outside.body.candidates).toEqual([]);

    const selected = candidates[1]!;
    const claimed = await claim(ctx.app, ctx.gameId, actor.token, fix, undefined, selected.id);
    expect(claimed.statusCode).toBe(200);
    expect((claimed.body.player as { id: string }).id).toBe(selected.id);

    const fencesAfter = await ctx.db
      .select()
      .from(claimFences)
      .where(eq(claimFences.gameId, ctx.gameId));
    const consumed = fencesAfter.filter((fence) => fence.consumedAt !== null);
    expect(consumed).toHaveLength(1);
    expect(consumed[0]!.playerId).toBe(selected.id);

    const secondActor = await registerActor(ctx.app, ctx.gameId, '第二台现场设备');
    const remaining = await claimCandidates(ctx.app, ctx.gameId, secondActor.token, fix);
    expect(remaining.statusCode).toBe(200);
    expect(
      (remaining.body.candidates as Array<{ id: string }>).map((c) => c.id),
    ).toEqual(candidates.filter((c) => c.id !== selected.id).map((c) => c.id));

    const wrongSeat = await claim(ctx.app, ctx.gameId, secondActor.token, fix, undefined, selected.id);
    expect(wrongSeat.statusCode).toBe(409);
    expect((wrongSeat.body as { code: string }).code).toBe('CLAIM_UNAVAILABLE');
  });

  it('rejects claims outside fences, with poor accuracy, stale timestamps or future timestamps', async () => {
    const ctx = await setup();
    const target = ctx.seeded.players[0]!;
    const center = await fenceCenterFor(ctx.db, target.id);
    const actor = await registerActor(ctx.app, ctx.gameId, '测试机');

    const cases = [
      freshLocation(center.lat + 0.05, center.lng + 0.05), // far away
      freshLocation(center.lat, center.lng, { accuracy: 1001 }), // too imprecise
      freshLocation(center.lat, center.lng, { capturedAt: new Date(Date.now() - 31_000).toISOString() }),
      freshLocation(center.lat, center.lng, { capturedAt: new Date(Date.now() + 10_000).toISOString() }),
    ];
    for (const location of cases) {
      const res = await claim(ctx.app, ctx.gameId, actor.token, location);
      expect(res.statusCode).toBe(409);
      expect((res.body as { code: string }).code).toBe('CLAIM_UNAVAILABLE');
    }
    const nullLocation = await claim(ctx.app, ctx.gameId, actor.token, null);
    expect(nullLocation.statusCode).toBe(409);

    // Nothing consumed, no binding created, version unchanged.
    const [fence] = await ctx.db.select().from(claimFences).where(eq(claimFences.playerId, target.id));
    expect(fence!.consumedAt).toBeNull();
    expect(await countBindings(ctx.db, target.id)).toBe(0);
    const [game] = await ctx.db.select().from(games).where(eq(games.id, ctx.gameId));
    expect(game!.stateVersion).toBe(1);
  });

  it('keeps recognizing a bound device after it leaves the fence, ignoring location', async () => {
    const ctx = await setup();
    const target = ctx.seeded.players[0]!;
    const center = await fenceCenterFor(ctx.db, target.id);
    const actor = await registerActor(ctx.app, ctx.gameId, '离场设备');
    const first = await claim(ctx.app, ctx.gameId, actor.token, freshLocation(center.lat, center.lng));
    expect(first.statusCode).toBe(200);

    const farAway = await claim(
      ctx.app,
      ctx.gameId,
      actor.token,
      freshLocation(center.lat + 0.5, center.lng + 0.5, { accuracy: 9999, capturedAt: new Date(Date.now() - 600_000).toISOString() }),
    );
    expect(farAway.statusCode).toBe(200);
    expect((farAway.body.player as { id: string }).id).toBe(target.id);
    expect(farAway.body.stateVersion).toBe(2);

    const noLocation = await claim(ctx.app, ctx.gameId, actor.token, null);
    expect(noLocation.statusCode).toBe(200);
    expect((noLocation.body.player as { id: string }).id).toBe(target.id);
    expect(noLocation.body.stateVersion).toBe(2);

    const [game] = await ctx.db.select().from(games).where(eq(games.id, ctx.gameId));
    expect(game!.stateVersion).toBe(2);
  });

  it('replays idempotent claim requests and rejects key reuse with different input', async () => {
    const ctx = await setup();
    const target = ctx.seeded.players[0]!;
    const center = await fenceCenterFor(ctx.db, target.id);
    const actor = await registerActor(ctx.app, ctx.gameId, '幂等机');
    const location = freshLocation(center.lat, center.lng);
    const key = 'claim-key-0001';

    const first = await claim(ctx.app, ctx.gameId, actor.token, location, key);
    expect(first.statusCode).toBe(200);
    const replay = await claim(ctx.app, ctx.gameId, actor.token, location, key);
    expect(replay.statusCode).toBe(200);
    expect(replay.body).toEqual(first.body);

    const [game] = await ctx.db.select().from(games).where(eq(games.id, ctx.gameId));
    expect(game!.stateVersion).toBe(2);
    const idemRows = await ctx.db.execute(sql`select count(*)::int as count from idempotency_keys`);
    expect(Number((idemRows.rows[0] as { count: number }).count)).toBe(1);

    const conflict = await claim(
      ctx.app,
      ctx.gameId,
      actor.token,
      freshLocation(center.lat + 0.001, center.lng),
      key,
    );
    expect(conflict.statusCode).toBe(409);
    expect((conflict.body as { code: string }).code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('validates snapshot history pagination and formats game time through the theme calendar', async () => {
    const ctx = await setup();
    const target = ctx.seeded.players[0]!;
    const center = await fenceCenterFor(ctx.db, target.id);
    const actor = await registerActor(ctx.app, ctx.gameId, '史官');
    await claim(ctx.app, ctx.gameId, actor.token, freshLocation(center.lat, center.lng));

    const rows = [
      { turn: 1, gameTime: '190-01-01', summary: '第一回合', narrative: 'n1' },
      { turn: 2, gameTime: '190-04-01', summary: '第二回合', narrative: 'n2' },
      { turn: 3, gameTime: '190-07-01', summary: '第三回合', narrative: 'n3' },
    ];
    for (const row of rows) {
      await ctx.db.insert(historyEntries).values({
        id: uuidv7(),
        gameId: ctx.gameId,
        turnNumber: row.turn,
        gameTime: row.gameTime,
        summary: row.summary,
        narrative: row.narrative,
        events: [`事件${row.turn}`],
        orderResults: [{ orderId: `ord_${row.turn}`, verdict: 'executed', reason: 'ok' }],
      });
    }

    const headers = await authorizedHeaders(actor.token);
    const page1 = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/games/${ctx.gameId}/state?historyLimit=2`,
      headers,
    });
    expect(page1.statusCode).toBe(200);
    const s1 = page1.json();
    expect(s1.history.entries.map((e: { turn: number }) => e.turn)).toEqual([3, 2]);
    expect(s1.history.entries[0].gameTimeLabel).toBe('初平元年 · 秋');
    expect(s1.history.entries[1].gameTimeLabel).toBe('初平元年 · 夏');
    expect(s1.history.nextBeforeTurn).toBe(2);

    const page2 = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/games/${ctx.gameId}/state?historyLimit=2&historyBeforeTurn=2`,
      headers,
    });
    const s2 = page2.json();
    expect(s2.history.entries.map((e: { turn: number }) => e.turn)).toEqual([1]);
    expect(s2.history.entries[0].gameTimeLabel).toBe('初平元年 · 春');
    expect(s2.history.nextBeforeTurn).toBeNull();

    const badQuery = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/games/${ctx.gameId}/state?historyLimit=999`,
      headers,
    });
    expect(badQuery.statusCode).toBe(400);
    expect(badQuery.json().code).toBe('VALIDATION_ERROR');
  });

  it('supports the zombie theme end to end through the same engine and API', async () => {
    const { buildDemoSeed } = await import('./services/seed.js');
    const ctx = await setup({ seed: buildDemoSeed({ themeId: 'zombie-outbreak' }) });
    const target = ctx.seeded.players[0]!;
    const center = await fenceCenterFor(ctx.db, target.id);
    const actor = await registerActor(ctx.app, ctx.gameId, '幸存者的手机');
    const claimed = await claim(ctx.app, ctx.gameId, actor.token, freshLocation(center.lat, center.lng));
    expect(claimed.statusCode).toBe(200);

    const snap = (
      await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/games/${ctx.gameId}/state`,
        headers: await authorizedHeaders(actor.token),
      })
    ).json();
    expect(snap.theme.id).toBe('zombie-outbreak');
    expect(snap.theme.map.skin).toBe('night');
    expect(snap.game.gameTimeLabel).toBe('爆发后第 0 天');
    expect(snap.cities[0].attributes).toHaveProperty('infectionRisk');
    expect(JSON.stringify(snap)).not.toContain('infection_risk_bounds_placeholder');
  });
});
