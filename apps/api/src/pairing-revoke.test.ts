import { and, eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { SseParser, type SseMessage } from '@geo/contracts';
import { hashPairingCode, normalizePairingCode } from '@geo/core';
import {
  deviceBindings,
  devices,
  games,
  pairingCodes,
  players,
  type AppDb,
} from '@geo/db';
import {
  authorizedHeaders,
  claim,
  createSession,
  createTestContext,
  fenceCenterFor,
  freshLocation,
  openSse,
  registerActor,
  type TestContext,
} from './test/helpers.js';

const contexts: TestContext[] = [];
async function setup(...args: Parameters<typeof createTestContext>): Promise<TestContext> {
  const ctx = await createTestContext(...args);
  contexts.push(ctx);
  return ctx;
}
afterEach(async () => {
  while (contexts.length > 0) await contexts.pop()!.close();
});

async function claimPlayer(ctx: TestContext, playerIndex: number, label: string) {
  const target = ctx.seeded.players[playerIndex]!;
  const center = await fenceCenterFor(ctx.db, target.id);
  const actor = await registerActor(ctx.app, ctx.gameId, label);
  const res = await claim(ctx.app, ctx.gameId, actor.token, freshLocation(center.lat, center.lng));
  expect(res.statusCode).toBe(200);
  actor.playerId = target.id;
  return actor;
}

async function createPairing(
  ctx: TestContext,
  token: string,
  payload: Record<string, unknown> = {},
  idempotencyKey?: string,
) {
  const headers: Record<string, string> = await authorizedHeaders(token);
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/games/${ctx.gameId}/me/device-pairings`,
    headers,
    payload,
  });
  return { statusCode: res.statusCode, body: res.json() as { code: string; expiresAt: string; ttlSeconds: number; [key: string]: unknown } };
}

async function redeem(
  ctx: TestContext,
  token: string,
  code: string,
  idempotencyKey?: string,
) {
  const headers: Record<string, string> = await authorizedHeaders(token);
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/games/${ctx.gameId}/device-pairings/${encodeURIComponent(code)}/redeem`,
    headers,
  });
  return { statusCode: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function revoke(ctx: TestContext, token: string, deviceId: string) {
  const res = await ctx.app.inject({
    method: 'DELETE',
    url: `/api/v1/games/${ctx.gameId}/me/devices/${deviceId}`,
    headers: await authorizedHeaders(token),
  });
  return { statusCode: res.statusCode, body: res.json() as Record<string, unknown> };
}

function parseMessage(message: SseMessage): { type: string; payload: Record<string, unknown> } {
  return { type: message.event ?? '', payload: JSON.parse(message.data) as Record<string, unknown> };
}

describe('P0 trusted devices: pairing, redemption, revocation, SSE', () => {
  it('issues one-time pairing codes idempotently, stores only keyed hashes, and pairs a second browser', async () => {
    const ctx = await setup();
    const owner = await claimPlayer(ctx, 0, '主设备');

    const list = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/games/${ctx.gameId}/me/devices`,
      headers: await authorizedHeaders(owner.token),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().devices).toHaveLength(1);
    expect(list.json().devices[0]).toMatchObject({
      id: owner.deviceId,
      label: '主设备',
      boundVia: 'claim',
      isCurrent: true,
    });
    expect(list.json().devices[0].lastSeenAt).toBeTruthy();

    const key = 'pairing-key-0001';
    const created = await createPairing(ctx, owner.token, { ttlSeconds: 300 }, key);
    expect(created.statusCode).toBe(201);
    expect(created.body.code).toMatch(/^\d{6}$/);
    expect(created.body.ttlSeconds).toBe(300);
    const ttlMs = new Date(created.body.expiresAt).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(250_000);
    expect(ttlMs).toBeLessThanOrEqual(300_000);

    const replay = await createPairing(ctx, owner.token, { ttlSeconds: 300 }, key);
    expect(replay.statusCode).toBe(201);
    expect(replay.body).toEqual(created.body);

    const conflict = await createPairing(ctx, owner.token, { ttlSeconds: 600 }, key);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');

    const rows = await ctx.db.select().from(pairingCodes).where(eq(pairingCodes.playerId, owner.playerId!));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.codeHash).not.toContain(created.body.code);
    expect(rows[0]!.codeHash).not.toBe(created.body.code);
    expect(rows[0]!.consumedAt).toBeNull();
    const idemRows = await ctx.db.execute(sql`select response_body::text as body from idempotency_keys`);
    expect(String((idemRows.rows[0] as { body: string }).body)).not.toContain(created.body.code);

    // Default body-less request also works and expires in three minutes.
    const defaultTtl = await createPairing(ctx, owner.token);
    expect(defaultTtl.statusCode).toBe(201);
    expect(defaultTtl.body.ttlSeconds).toBe(180);
    const defaultTtlMs = new Date(defaultTtl.body.expiresAt).getTime() - Date.now();
    expect(defaultTtlMs).toBeGreaterThan(175_000);
    expect(defaultTtlMs).toBeLessThanOrEqual(180_000);
    expect(defaultTtl.body.code).not.toBe(created.body.code);

    // New browser: invalid code first (uniform failure), then valid code.
    const second = await registerActor(ctx.app, ctx.gameId, '备用浏览器');
    const invalid = await redeem(ctx, second.token, '12345A');
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body.code).toBe('PAIRING_CODE_INVALID');

    const normalizedInput = ` ${created.body.code.slice(0, 3)}-${created.body.code.slice(3)} `;
    const redeemed = await redeem(ctx, second.token, normalizedInput);
    expect(redeemed.statusCode).toBe(200);
    expect(redeemed.body.bound).toBe(true);
    expect((redeemed.body.player as { id: string }).id).toBe(owner.playerId);
    expect(redeemed.body.deviceId).toBe(second.deviceId);
    expect(redeemed.body.stateVersion).toBe(3);

    const [binding] = await ctx.db.select().from(deviceBindings).where(eq(deviceBindings.deviceId, second.deviceId));
    expect(binding!.playerId).toBe(owner.playerId);
    expect(binding!.boundVia).toBe('pairing');

    // Both devices now see the same player and can read the snapshot.
    const secondSession = await createSession(ctx.app, ctx.gameId, second.deviceId, second.credential);
    expect(secondSession.player?.id).toBe(owner.playerId);
    const snap = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/games/${ctx.gameId}/state`,
      headers: await authorizedHeaders(second.token),
    });
    expect(snap.statusCode).toBe(200);
    expect(snap.json().me.player.id).toBe(owner.playerId);
    expect(snap.json().me.deviceId).toBe(second.deviceId);

    const devicesNow = (
      await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/games/${ctx.gameId}/me/devices`,
        headers: await authorizedHeaders(second.token),
      })
    ).json().devices;
    expect(devicesNow).toHaveLength(2);
    expect(devicesNow.find((d: { id: string }) => d.id === second.deviceId).isCurrent).toBe(true);
    expect(devicesNow.find((d: { id: string }) => d.id === owner.deviceId).isCurrent).toBe(false);

    // Code cannot be redeemed twice, even with the same session.
    const reuse = await redeem(ctx, second.token, created.body.code, 'redeem-reuse-key-1');
    expect(reuse.statusCode).toBe(400);
    expect(reuse.body.code).toBe('PAIRING_CODE_INVALID');

    const third = await registerActor(ctx.app, ctx.gameId, '第三台');
    const reuseOther = await redeem(ctx, third.token, created.body.code);
    expect(reuseOther.statusCode).toBe(400);
    expect(reuseOther.body.code).toBe('PAIRING_CODE_INVALID');
    const [thirdBinding] = await ctx.db.select().from(deviceBindings).where(eq(deviceBindings.deviceId, third.deviceId));
    expect(thirdBinding).toBeUndefined();
  });

  it('replays idempotent redemption and rejects devices already bound to another player', async () => {
    const ctx = await setup();
    const owner = await claimPlayer(ctx, 0, '主设备');
    const other = await claimPlayer(ctx, 1, '另一方');

    const p1 = await createPairing(ctx, owner.token);
    const intruder = await registerActor(ctx.app, ctx.gameId, '冒牌设备');
    // Intruder is already bound to another player -> 409, code remains usable afterwards.
    const wrongOwner = await redeem(ctx, other.token, p1.body.code);
    expect(wrongOwner.statusCode).toBe(409);
    expect(wrongOwner.body.code).toBe('DEVICE_ALREADY_BOUND');
    const p1Hash = hashPairingCode(ctx.config.pairingSecret, normalizePairingCode(p1.body.code)!);
    const [p1Row] = await ctx.db.select().from(pairingCodes).where(eq(pairingCodes.codeHash, p1Hash));
    expect(p1Row!.consumedAt).toBeNull();
    void intruder;

    const newcomer = await registerActor(ctx.app, ctx.gameId, '新浏览器');
    const redeemKey = 'redeem-key-0001';
    const first = await redeem(ctx, newcomer.token, p1.body.code, redeemKey);
    expect(first.statusCode).toBe(200);
    expect(first.body.stateVersion).toBe(4);

    const replay = await redeem(ctx, newcomer.token, p1.body.code, redeemKey);
    expect(replay.statusCode).toBe(200);
    expect(replay.body).toEqual(first.body);

    const bindings = await ctx.db
      .select()
      .from(deviceBindings)
      .where(and(eq(deviceBindings.playerId, owner.playerId!), eq(deviceBindings.gameId, ctx.gameId)));
    expect(bindings).toHaveLength(2);
    const [game] = await ctx.db.select().from(games).where(eq(games.id, ctx.gameId));
    expect(game!.stateVersion).toBe(4);

    // A fresh code redeemed by a device already bound to the same player succeeds without adding a binding.
    const p2 = await createPairing(ctx, owner.token);
    const samePlayer = await redeem(ctx, newcomer.token, p2.body.code);
    expect(samePlayer.statusCode).toBe(200);
    expect(samePlayer.body.stateVersion).toBe(4);
    const bindingsAfter = await ctx.db
      .select()
      .from(deviceBindings)
      .where(eq(deviceBindings.playerId, owner.playerId!));
    expect(bindingsAfter).toHaveLength(2);
  });

  it('treats expired, unknown and issuer-revoked pairing codes uniformly', async () => {
    const ctx = await setup();
    const owner = await claimPlayer(ctx, 0, '主设备');

    const expired = await createPairing(ctx, owner.token, { ttlSeconds: 60 });
    const expiredHash = hashPairingCode(
      ctx.config.pairingSecret,
      normalizePairingCode(expired.body.code)!,
    );
    await ctx.db
      .update(pairingCodes)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(pairingCodes.codeHash, expiredHash));
    const a2 = await registerActor(ctx.app, ctx.gameId, '过期测试机');
    const expiredRes = await redeem(ctx, a2.token, expired.body.code);
    expect(expiredRes.statusCode).toBe(400);
    expect(expiredRes.body.code).toBe('PAIRING_CODE_INVALID');

    const unknown = await redeem(ctx, a2.token, '000000');
    expect(unknown.statusCode).toBe(400);
    expect(unknown.body.code).toBe('PAIRING_CODE_INVALID');

    // Pair a second device, then create an outstanding code and revoke the issuing device.
    const codeForSecond = await createPairing(ctx, owner.token);
    const second = await registerActor(ctx.app, ctx.gameId, '第二设备');
    expect((await redeem(ctx, second.token, codeForSecond.body.code)).statusCode).toBe(200);

    const outstanding = await createPairing(ctx, owner.token);
    const selfRevoke = await revoke(ctx, owner.token, owner.deviceId);
    expect(selfRevoke.statusCode).toBe(200);

    const third = await registerActor(ctx.app, ctx.gameId, '待配对设备');
    const afterIssuerRevoked = await redeem(ctx, third.token, outstanding.body.code);
    expect(afterIssuerRevoked.statusCode).toBe(400);
    expect(afterIssuerRevoked.body.code).toBe('PAIRING_CODE_INVALID');

    // Second device (the one still trusted) can still issue usable codes.
    const freshCode = await createPairing(ctx, second.token);
    const freshRedeem = await redeem(ctx, third.token, freshCode.body.code);
    expect(freshRedeem.statusCode).toBe(200);
    expect((freshRedeem.body.player as { id: string }).id).toBe(owner.playerId);
  });

  it('protects the last trusted device, scopes revocation to the owner, and revokes immediately', async () => {
    const ctx = await setup();
    const owner = await claimPlayer(ctx, 0, '主设备');
    const rival = await claimPlayer(ctx, 1, '对手设备');

    const last = await revoke(ctx, owner.token, owner.deviceId);
    expect(last.statusCode).toBe(409);
    expect(last.body.code).toBe('LAST_DEVICE');

    const crossPlayer = await revoke(ctx, rival.token, owner.deviceId);
    expect(crossPlayer.statusCode).toBe(404);
    expect(crossPlayer.body.code).toBe('DEVICE_NOT_FOUND');

    // Add a second device to owner, then revoke it from the first device.
    const code = await createPairing(ctx, owner.token);
    const second = await registerActor(ctx.app, ctx.gameId, '备用手机');
    expect((await redeem(ctx, second.token, code.body.code)).statusCode).toBe(200);

    const revoked = await revoke(ctx, owner.token, second.deviceId);
    expect(revoked.statusCode).toBe(200);
    expect(revoked.body.revokedDeviceId).toBe(second.deviceId);
    expect(revoked.body.stateVersion).toBe(5);

    const [revokedDevice] = await ctx.db.select().from(devices).where(eq(devices.id, second.deviceId));
    expect(revokedDevice!.revokedAt).toBeInstanceOf(Date);

    // Every credential of the revoked device stops working immediately.
    const state = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/games/${ctx.gameId}/state`,
      headers: await authorizedHeaders(second.token),
    });
    expect(state.statusCode).toBe(401);
    expect(state.json().code).toBe('DEVICE_REVOKED');

    const newSession = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      payload: { gameId: ctx.gameId, deviceId: second.deviceId, deviceCredential: second.credential },
    });
    expect(newSession.statusCode).toBe(401);
    expect(newSession.json().code).toBe('DEVICE_REVOKED');

    const list = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/games/${ctx.gameId}/me/devices`,
      headers: await authorizedHeaders(owner.token),
    });
    expect(list.json().devices).toHaveLength(1);

    // Revoking the only remaining device is now refused.
    expect((await revoke(ctx, owner.token, owner.deviceId)).body.code).toBe('LAST_DEVICE');
  });

  it('streams player.joined, device.paired and device.revoked over SSE and closes revoked connections', async () => {
    const ctx = await setup();
    const owner = await claimPlayer(ctx, 0, '主机');
    const stream = await openSse(ctx.baseUrl, ctx.gameId, owner.token);
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get('content-type')).toContain('text/event-stream');

    // Another browser claims the second seat: everyone sees a content-free player.joined event.
    const player2 = ctx.seeded.players[1]!;
    const center2 = await fenceCenterFor(ctx.db, player2.id);
    const secondActor = await registerActor(ctx.app, ctx.gameId, '刘备的手机');
    const claimed = await claim(ctx.app, ctx.gameId, secondActor.token, freshLocation(center2.lat, center2.lng));
    expect(claimed.statusCode).toBe(200);

    const joined = parseMessage(await stream.reader.next((m) => m.event === 'player.joined'));
    expect(joined.type).toBe('player.joined');
    expect(joined.payload).toMatchObject({
      type: 'player.joined',
      playerId: player2.id,
      playerName: '刘备',
      via: 'claim',
      stateVersion: 3,
    });
    expect(joined.payload.occurredAt).toBeTruthy();
    const joinedRaw = JSON.stringify(joined.payload);
    for (const forbidden of ['lat', 'lng', 'accuracy', 'capturedAt', 'geometry']) {
      expect(joinedRaw).not.toContain(forbidden);
    }

    // Pairing a third device emits device.paired.
    const code = await createPairing(ctx, owner.token);
    const third = await registerActor(ctx.app, ctx.gameId, '平板');
    const redeemed = await redeem(ctx, third.token, code.body.code);
    expect(redeemed.statusCode).toBe(200);
    const paired = parseMessage(
      await stream.reader.next((m) => m.event === 'device.paired' && m.data.includes(third.deviceId)),
    );
    expect(paired.payload).toMatchObject({
      type: 'device.paired',
      playerId: owner.playerId,
      deviceId: third.deviceId,
      deviceLabel: '平板',
      via: 'pairing',
      stateVersion: 4,
    });

    // Open a stream on the third device, then revoke it from the owner.
    const thirdStream = await openSse(ctx.baseUrl, ctx.gameId, third.token);
    expect(thirdStream.response.status).toBe(200);
    const revoked = await revoke(ctx, owner.token, third.deviceId);
    expect(revoked.statusCode).toBe(200);

    const revokedEvent = parseMessage(
      await stream.reader.next((m) => m.event === 'device.revoked'),
    );
    expect(revokedEvent.payload).toMatchObject({
      type: 'device.revoked',
      playerId: owner.playerId,
      deviceId: third.deviceId,
      stateVersion: 5,
    });

    const thirdEvent = parseMessage(
      await thirdStream.reader.next((m) => m.event === 'device.revoked'),
    );
    expect(thirdEvent.payload.deviceId).toBe(third.deviceId);
    await thirdStream.reader.expectClosed();
    await thirdStream.reader.cancel();

    // Revoked device cannot open a new stream.
    const denied = await fetch(`${ctx.baseUrl}/api/v1/games/${ctx.gameId}/events`, {
      headers: { authorization: `Bearer ${third.token}`, accept: 'text/event-stream' },
    });
    expect(denied.status).toBe(401);
    expect((await denied.json()).code).toBe('DEVICE_REVOKED');

    stream.reader.cancel();
  });

  it('replays missed SSE events via Last-Event-ID and requests resync for unknown epochs', async () => {
    const ctx = await setup();
    const owner = await claimPlayer(ctx, 0, '主机');

    // Capture the first event id, then disconnect.
    const firstStream = await openSse(ctx.baseUrl, ctx.gameId, owner.token);
    const player2 = ctx.seeded.players[1]!;
    const center2 = await fenceCenterFor(ctx.db, player2.id);
    const second = await registerActor(ctx.app, ctx.gameId, '第二人');
    await claim(ctx.app, ctx.gameId, second.token, freshLocation(center2.lat, center2.lng));
    const e1 = await firstStream.reader.next((m) => m.event === 'player.joined');
    expect(e1.id).toBeTruthy();
    firstStream.reader.cancel();

    // Two events happen while owner is offline.
    const code1 = await createPairing(ctx, owner.token);
    const devA = await registerActor(ctx.app, ctx.gameId, '设备A');
    await redeem(ctx, devA.token, code1.body.code);
    const code2 = await createPairing(ctx, owner.token);
    const devB = await registerActor(ctx.app, ctx.gameId, '设备B');
    await redeem(ctx, devB.token, code2.body.code);

    // Reconnect with Last-Event-ID: both missed events are replayed in order.
    const resumed = await openSse(ctx.baseUrl, ctx.gameId, owner.token, e1.id);
    expect(resumed.response.status).toBe(200);
    const r1 = parseMessage(await resumed.reader.next((m) => m.event === 'device.paired'));
    const r2 = parseMessage(
      await resumed.reader.next((m) => m.event === 'device.paired' && !m.data.includes(devA.deviceId)),
    );
    expect(r1.payload.deviceId).toBe(devA.deviceId);
    expect(r2.payload.deviceId).toBe(devB.deviceId);
    expect(r2.payload.stateVersion).toBe(5);
    resumed.reader.cancel();

    // Unknown server epoch -> resync event telling the client to refetch the snapshot.
    const resyncStream = await openSse(ctx.baseUrl, ctx.gameId, owner.token, 'deadbeef-99');
    const resync = parseMessage(await resyncStream.reader.next((m) => m.event === 'resync'));
    expect(resync.payload).toMatchObject({ type: 'resync', reason: 'server_epoch_changed' });
    resyncStream.reader.cancel();

    // Live events after replay still arrive.
    const live = await openSse(ctx.baseUrl, ctx.gameId, owner.token, e1.id);
    await live.reader.next((m) => m.event === 'device.paired');
    await live.reader.next((m) => m.event === 'device.paired');
    const code3 = await createPairing(ctx, owner.token);
    const devC = await registerActor(ctx.app, ctx.gameId, '设备C');
    await redeem(ctx, devC.token, code3.body.code);
    const liveEvent = parseMessage(
      await live.reader.next((m) => m.event === 'device.paired' && m.data.includes(devC.deviceId)),
    );
    expect(liveEvent.payload.deviceId).toBe(devC.deviceId);
    live.reader.cancel();
  });

  it('rejects SSE connections without a valid bound device session', async () => {
    const ctx = await setup();
    const unbound = await registerActor(ctx.app, ctx.gameId, '未绑定');
    const url = `${ctx.baseUrl}/api/v1/games/${ctx.gameId}/events`;

    const noAuth = await fetch(url);
    expect(noAuth.status).toBe(401);
    expect((await noAuth.json()).code).toBe('UNAUTHENTICATED');

    const notBound = await fetch(url, { headers: { authorization: `Bearer ${unbound.token}` } });
    expect(notBound.status).toBe(403);
    expect((await notBound.json()).code).toBe('DEVICE_UNBOUND');

    const garbage = await fetch(url, { headers: { authorization: 'Bearer not-a-token' } });
    expect(garbage.status).toBe(401);
    expect((await garbage.json()).code).toBe('UNAUTHENTICATED');
  });

  it('handles Last-Event-ID replay gaps with resync inside the hub', async () => {
    const { GameEventHub } = await import('./realtime/eventHub.js');
    const { SseParser: Parser } = await import('@geo/contracts');
    const hub = new GameEventHub({ epoch: 'epoch1', maxBuffer: 2 });
    const gid = 'g1';
    const sub = { gameId: gid, deviceId: 'd1', send() {}, close() {} };
    hub.subscribe(gid, sub);
    for (let i = 1; i <= 4; i += 1) {
      hub.publish(gid, {
        type: 'player.joined',
        stateVersion: i,
        playerId: '01937b7c-3d2e-7a4b-8c5d-6e7f8091a2b3',
        playerName: `P${i}`,
        via: 'claim',
      });
    }
    // Buffer holds events epoch1-3 and epoch1-4 only.
    const tooOld = hub.subscribe(gid, { ...sub, deviceId: 'd2' }, 'epoch1-1');
    expect(tooOld.replayFrames).toEqual([]);
    expect(tooOld.resyncFrame).toBeTruthy();
    const resyncMsg = new Parser().feed(tooOld.resyncFrame!)[0]!;
    expect(resyncMsg.event).toBe('resync');
    expect(JSON.parse(resyncMsg.data)).toMatchObject({ type: 'resync', reason: 'gap' });

    const justInTime = hub.subscribe(gid, { ...sub, deviceId: 'd3' }, 'epoch1-2');
    expect(justInTime.resyncFrame).toBeUndefined();
    const frames = justInTime.replayFrames;
    expect(frames).toHaveLength(2);
    const parser = new Parser();
    const parsed = parser.feed(frames.join(''));
    expect(parsed.map((m) => m.event)).toEqual(['player.joined', 'player.joined']);
    expect(parsed.map((m) => JSON.parse(m.data).stateVersion)).toEqual([3, 4]);

    const upToDate = hub.subscribe(gid, { ...sub, deviceId: 'd4' }, 'epoch1-4');
    expect(upToDate).toEqual({ replayFrames: [] });

    const wrongEpoch = hub.subscribe(gid, { ...sub, deviceId: 'd5' }, 'other-4');
    expect(JSON.parse(new Parser().feed(wrongEpoch.resyncFrame!)[0]!.data).reason).toBe(
      'server_epoch_changed',
    );

    hub.closeAll();
  });
});
