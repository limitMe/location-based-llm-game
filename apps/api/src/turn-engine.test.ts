import { and, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { GameSnapshotResponse, GameEvent } from '@geo/contracts';
import { games, historyEntries, players, resolutionAttempts, turnOrders, turnResolutions } from '@geo/db';
import { retryFailedTurn, type FakeResponder } from '@geo/engine';
import { FakeModelProvider } from '@geo/engine';
import {
  claim,
  createTestContext,
  fenceCenterFor,
  freshLocation,
  openSse,
  registerActor,
  waitFor,
  type DeviceActor,
  type TestContext,
} from './test/helpers.js';
import { buildDemoSeed } from './services/seed.js';

function buildSeed(overrides: { realTurnCapSeconds?: number; maxOrderChars?: number; maxRepairAttempts?: number } = {}) {
  const seed = structuredClone(buildDemoSeed());
  seed.config = {
    ...seed.config,
    realTurnCapSeconds: overrides.realTurnCapSeconds ?? 86_400,
    maxOrderChars: overrides.maxOrderChars ?? 60,
    maxRepairAttempts: overrides.maxRepairAttempts ?? 1,
  };
  return seed;
}

interface BoundPlayer extends DeviceActor {
  playerId: string;
  token: string;
}

async function bindPlayers(ctx: TestContext, count = 3): Promise<BoundPlayer[]> {
  const bound: BoundPlayer[] = [];
  for (const seat of ctx.seeded.players.slice(0, count)) {
    const actor = await registerActor(ctx.app, ctx.gameId, `玩家-${seat.key}`);
    const center = await fenceCenterFor(ctx.db, seat.id);
    const res = await claim(
      ctx.app,
      ctx.gameId,
      actor.token,
      freshLocation(center.lat, center.lng),
    );
    expect(res.statusCode).toBe(200);
    bound.push({ ...actor, playerId: seat.id, token: actor.token });
  }
  return bound;
}

function authHeaders(actor: BoundPlayer, extra: Record<string, string> = {}) {
  return { authorization: `Bearer ${actor.token}`, ...extra };
}

async function getSnapshot(ctx: TestContext, actor: BoundPlayer, query = ''): Promise<GameSnapshotResponse> {
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/games/${ctx.gameId}/state${query}`,
    headers: authHeaders(actor),
  });
  expect(res.statusCode).toBe(200);
  return res.json() as GameSnapshotResponse;
}

async function putOrders(
  ctx: TestContext,
  actor: BoundPlayer,
  turn: number,
  orders: Array<{ orderId: string; unitId: string; text: string }>,
  revision: number | null,
) {
  const headers = authHeaders(actor, revision === null ? {} : { 'if-match': String(revision) });
  const res = await ctx.app.inject({
    method: 'PUT',
    url: `/api/v1/games/${ctx.gameId}/turns/${turn}/orders/me`,
    headers,
    payload: { orders },
  });
  return { statusCode: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function confirmOrders(
  ctx: TestContext,
  actor: BoundPlayer,
  turn: number,
  revision: number,
  key: string,
) {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/v1/games/${ctx.gameId}/turns/${turn}/orders/me/confirm`,
    headers: authHeaders(actor, { 'idempotency-key': key }),
    payload: { revision },
  });
  return { statusCode: res.statusCode, body: res.json() as Record<string, unknown> };
}

function ownUnit(snapshot: GameSnapshotResponse, playerId: string) {
  const unit = snapshot.units.find((entry) => entry.controllerPlayerId === playerId);
  if (!unit) throw new Error(`No unit for ${playerId}`);
  return unit;
}

async function waitForTurn(ctx: TestContext, actor: BoundPlayer, turnNumber: number, phase: string, timeoutMs = 8000) {
  let snapshot: GameSnapshotResponse | null = null;
  await waitFor(async () => {
    snapshot = await getSnapshot(ctx, actor);
    return snapshot.game.turnNumber === turnNumber && snapshot.game.phase === phase;
  }, timeoutMs);
  return snapshot!;
}

describe('P1 turn engine: drafts, state machine, deadline and settlement', () => {
  it('supports optimistic draft locking, owner-only orders, character limits and confirm idempotency', async () => {
    const ctx = await createTestContext({ seed: buildSeed(), worker: {} });
    try {
      const [a, b] = await bindPlayers(ctx, 3);
      const s0 = await getSnapshot(ctx, a!);
      expect(s0.turn).toMatchObject({
        number: 1,
        phase: 'frozen',
        deadlineAt: null,
        maxOrderChars: 60,
        confirmation: { confirmed: 0, total: 3 },
        myOrder: { revision: 0, orders: [], confirmedAt: null, confirmedOrders: null },
      });
      const unitA = ownUnit(s0, a!.playerId);
      const unitB = ownUnit(s0, b!.playerId);

      const missingIfMatch = await putOrders(ctx, a!, 1, [{ orderId: 'ord_a', unitId: unitA.id, text: '休整' }], null);
      expect(missingIfMatch.statusCode).toBe(400);
      expect(missingIfMatch.body.code).toBe('VALIDATION_ERROR');

      const otherUnit = await putOrders(ctx, a!, 1, [{ orderId: 'ord_x', unitId: unitB.id, text: '休整' }], 0);
      expect(otherUnit.statusCode).toBe(400);
      expect(otherUnit.body.code).toBe('VALIDATION_ERROR');

      const tooLong = await putOrders(
        ctx,
        a!,
        1,
        [{ orderId: 'ord_a', unitId: unitA.id, text: '令'.repeat(61) }],
        0,
      );
      expect(tooLong.statusCode).toBe(400);

      const emptyText = await putOrders(ctx, a!, 1, [{ orderId: 'ord_a', unitId: unitA.id, text: '   ' }], 0);
      expect(emptyText.statusCode).toBe(400);

      const dupUnit = await putOrders(
        ctx,
        a!,
        1,
        [
          { orderId: 'ord_1', unitId: unitA.id, text: '一' },
          { orderId: 'ord_2', unitId: unitA.id, text: '二' },
        ],
        0,
      );
      expect(dupUnit.statusCode).toBe(400);

      const saved = await putOrders(ctx, a!, 1, [{ orderId: 'ord_a', unitId: unitA.id, text: '  休整并募兵  ' }], 0);
      expect(saved.statusCode).toBe(200);
      expect(saved.body).toMatchObject({
        turnNumber: 1,
        revision: 1,
        orders: [{ orderId: 'ord_a', unitId: unitA.id, text: '休整并募兵' }],
        confirmedAt: null,
      });

      const stale = await putOrders(ctx, a!, 1, [{ orderId: 'ord_a', unitId: unitA.id, text: '再次修改' }], 0);
      expect(stale.statusCode).toBe(409);
      expect(stale.body.code).toBe('REVISION_CONFLICT');

      // Draft saves do not advance stateVersion.
      const afterDraft = await getSnapshot(ctx, a!);
      expect(afterDraft.stateVersion).toBe(s0.stateVersion);
      expect(afterDraft.turn.myOrder.revision).toBe(1);
      expect(afterDraft.turn.myOrder.orders[0]!.text).toBe('休整并募兵');

      const wrongRevision = await confirmOrders(ctx, a!, 1, 0, 'confirm-a-0001');
      expect(wrongRevision.statusCode).toBe(409);
      expect(wrongRevision.body.code).toBe('REVISION_CONFLICT');

      const confirmed = await confirmOrders(ctx, a!, 1, 1, 'confirm-a-0002');
      expect(confirmed.statusCode).toBe(200);
      expect(confirmed.body).toMatchObject({
        turnNumber: 1,
        phase: 'collecting',
        confirmation: { confirmed: 1, total: 3 },
      });
      expect(typeof confirmed.body.deadlineAt).toBe('string');

      // Replay with the same key and body returns the exact original result.
      const replay = await confirmOrders(ctx, a!, 1, 1, 'confirm-a-0002');
      expect(replay.statusCode).toBe(200);
      expect(replay.body).toEqual(confirmed.body);

      const conflict = await confirmOrders(ctx, a!, 1, 0, 'confirm-a-0002');
      expect(conflict.statusCode).toBe(409);
      expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');

      // A confirmed player is locked while collecting, and a new key gets TURN_CLOSED.
      const lockedDraft = await putOrders(ctx, a!, 1, [{ orderId: 'ord_a', unitId: unitA.id, text: '改' }], 1);
      expect(lockedDraft.statusCode).toBe(409);
      expect(lockedDraft.body.code).toBe('TURN_CLOSED');
      const secondConfirm = await confirmOrders(ctx, a!, 1, 1, 'confirm-a-0003');
      expect(secondConfirm.statusCode).toBe(409);
      expect(secondConfirm.body.code).toBe('TURN_CLOSED');

      // Confirmation requires Idempotency-Key.
      const noKey = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/games/${ctx.gameId}/turns/1/orders/me/confirm`,
        headers: authHeaders(b!),
        payload: { revision: 0 },
      });
      expect(noKey.statusCode).toBe(400);
    } finally {
      await ctx.close();
    }
  });

  it('keeps FROZEN with standby-only confirmations, allows replacing standby, then settles early when all confirmed', async () => {
    const ctx = await createTestContext({ seed: buildSeed(), worker: {} });
    try {
      const [a, b, c] = await bindPlayers(ctx, 3);
      const s0 = await getSnapshot(ctx, a!);
      const unitA = ownUnit(s0, a!.playerId);
      const unitB = ownUnit(s0, b!.playerId);
      const unitC = ownUnit(s0, c!.playerId);

      const events: GameEvent[] = [];
      const sseAbort = new AbortController();
      const stream = await openSse(ctx.baseUrl, ctx.gameId, a!.token, null, sseAbort.signal);
      const reading = (async () => {
        try {
          for (;;) {
            const message = await stream.reader.next();
            if (message.event === 'resync') continue;
            const parsed = JSON.parse(message.data) as GameEvent;
            events.push(parsed);
          }
        } catch {
          // stream closed by the test
        }
      })();

      // Everyone confirms empty = standby, still FROZEN with no deadline.
      for (const actor of [a!, b!, c!]) {
        const res = await confirmOrders(ctx, actor, 1, 0, `standby-${actor.playerId.slice(-4)}`);
        expect(res.statusCode).toBe(200);
        expect(res.body).toMatchObject({ phase: 'frozen', deadlineAt: null });
      }
      let snapshot = await getSnapshot(ctx, a!);
      expect(snapshot.game.phase).toBe('frozen');
      expect(snapshot.game.deadlineAt).toBeNull();
      expect(snapshot.turn.confirmation).toEqual({ confirmed: 3, total: 3 });
      const staleResolutionCount = await ctx.db
        .select({ id: turnResolutions.id })
        .from(turnResolutions)
        .where(eq(turnResolutions.gameId, ctx.gameId));
      expect(staleResolutionCount).toHaveLength(0);

      // Frozen standby can be replaced by editing the draft (clears standby confirm).
      const reopened = await putOrders(ctx, a!, 1, [{ orderId: 'ord_a', unitId: unitA.id, text: '在许昌休整并募兵' }], 0);
      expect(reopened.statusCode).toBe(200);
      expect(reopened.body).toMatchObject({ revision: 1, confirmedAt: null });
      snapshot = await getSnapshot(ctx, a!);
      expect(snapshot.turn.confirmation).toEqual({ confirmed: 2, total: 3 });
      expect(snapshot.turn.myOrder.confirmedAt).toBeNull();

      // B also drafts an order; C stays standby.
      const bDraft = await putOrders(ctx, b!, 1, [{ orderId: 'ord_b', unitId: unitB.id, text: '从徐州出发前往许昌' }], 0);
      expect(bDraft.statusCode).toBe(200);
      snapshot = await getSnapshot(ctx, a!);
      expect(snapshot.turn.confirmation).toEqual({ confirmed: 1, total: 3 });

      const aConfirm = await confirmOrders(ctx, a!, 1, 1, 'confirm-a-early-1');
      expect(aConfirm.statusCode).toBe(200);
      expect(aConfirm.body).toMatchObject({
        phase: 'collecting',
        confirmation: { confirmed: 2, total: 3 },
      });
      const deadlineAt = Date.parse(aConfirm.body.deadlineAt as string);
      expect(deadlineAt).toBeGreaterThan(Date.now());

      // B confirms -> still collecting because C standby was locked at the transition
      // (B + C = 2/3, A = 1/3? Actually A already confirmed so B makes 3/3 -> resolves).
      // Let's check counts: A(order) + B(standby) + C? C had not replaced standby, so
      // C is still standby-confirmed -> B's confirm completes all 3.
      const bConfirm = await confirmOrders(ctx, b!, 1, 1, 'confirm-b-early-1');
      expect(bConfirm.statusCode).toBe(200);
      expect(bConfirm.body).toMatchObject({ phase: 'resolving', confirmation: { confirmed: 3, total: 3 } });

      await waitFor(async () => {
        const snap = await getSnapshot(ctx, a!);
        return snap.game.turnNumber === 2 && snap.game.phase === 'frozen';
      }, 8000);

      await waitFor(() => events.some((event) => event.type === 'turn.resolved'), 4000);
      sseAbort.abort();
      await reading;

      const eventTypes = events.map((event) => event.type);
      expect(eventTypes).toEqual(
        expect.arrayContaining([
          'orders.confirmed',
          'turn.collecting',
          'turn.resolving',
          'turn.resolved',
        ]),
      );
      expect(JSON.stringify(events)).not.toContain('在许昌休整并募兵');
      expect(JSON.stringify(events)).not.toContain('从徐州出发前往许昌');

      snapshot = await getSnapshot(ctx, a!);
      expect(snapshot.game).toMatchObject({
        turnNumber: 2,
        phase: 'frozen',
        deadlineAt: null,
        gameTime: '0190-04-01',
        gameTimeLabel: '初平元年 · 夏',
      });
      expect(snapshot.turn.myOrder).toEqual({
        revision: 0,
        orders: [],
        confirmedAt: null,
        confirmedOrders: null,
      });
      expect(snapshot.turn.confirmation).toEqual({ confirmed: 0, total: 3 });
      expect(snapshot.history.entries).toHaveLength(1);
      const entry = snapshot.history.entries[0]!;
      expect(entry).toMatchObject({ turn: 1, gameTime: '0190-01-01' });
      expect(entry.orderResults).toHaveLength(2);
      expect(entry.orderResults.map((r) => r.orderText).sort()).toEqual(
        ['从徐州出发前往许昌', '在许昌休整并募兵'].sort(),
      );
      for (const result of entry.orderResults) {
        expect(result.verdict).toBe('executed');
        expect(result.playerName).toBeTruthy();
        expect(result.unitName).toBeTruthy();
      }
      expect(snapshot.currentState.updatedAtTurn).toBe(1);
      const updatedUnitA = snapshot.units.find((unit) => unit.id === unitA.id)!;
      expect(updatedUnitA.attributes.troops).toBe(unitA.attributes.troops! + 10);
      const movedUnitB = snapshot.units.find((unit) => unit.id === unitB.id)!;
      const xuchang = snapshot.cities.find((city) => city.name === '许昌')!;
      expect(movedUnitB.locationCityId).toBe(xuchang.id);

      const [resolution] = await ctx.db
        .select()
        .from(turnResolutions)
        .where(and(eq(turnResolutions.gameId, ctx.gameId), eq(turnResolutions.turnNumber, 1)));
      expect(resolution!.status).toBe('succeeded');
      expect(resolution!.inputHash).toMatch(/^[0-9a-f]{64}$/);
      const input = resolution!.inputSnapshot as {
        orders: Array<{ orderId: string; text: string }>;
        entities: { cities: unknown[] };
        currentState: { narrative: string };
      };
      expect(input.orders.map((o) => o.orderId).sort()).toEqual(['ord_a', 'ord_b']);
      expect(input.entities.cities.length).toBe(snapshot.cities.length);

      const attempts = await ctx.db
        .select()
        .from(resolutionAttempts)
        .where(eq(resolutionAttempts.resolutionId, resolution!.id));
      expect(attempts).toHaveLength(1);
      expect(attempts[0]!.validationErrors).toBeNull();
      expect(attempts[0]!.rawOutput).toBeTruthy();

      // Confirming on a closed turn with a fresh key returns TURN_CLOSED.
      const closedConfirm = await confirmOrders(ctx, c!, 1, 0, 'confirm-c-late-0001');
      expect(closedConfirm.statusCode).toBe(409);
      expect(closedConfirm.body.code).toBe('TURN_CLOSED');

      const orderRow = await ctx.db
        .select()
        .from(turnOrders)
        .where(and(eq(turnOrders.gameId, ctx.gameId), eq(turnOrders.playerId, c!.playerId)));
      expect(orderRow[0]?.confirmedOrders).toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  it('seals at the deadline and settles only confirmed non-empty orders (unconfirmed and standby excluded)', async () => {
    const ctx = await createTestContext({
      seed: buildSeed({ realTurnCapSeconds: 1 }),
      worker: { pollingIntervalSeconds: 0.5 },
    });
    try {
      const [a, b, c] = await bindPlayers(ctx, 3);
      const s0 = await getSnapshot(ctx, a!);
      const unitA = ownUnit(s0, a!.playerId);
      const unitB = ownUnit(s0, b!.playerId);

      const events: GameEvent[] = [];
      const sseAbort = new AbortController();
      const stream = await openSse(ctx.baseUrl, ctx.gameId, a!.token, null, sseAbort.signal);
      const reading = (async () => {
        try {
          for (;;) {
            const message = await stream.reader.next();
            const parsed = JSON.parse(message.data) as GameEvent;
            events.push(parsed);
          }
        } catch {
          // closed
        }
      })();

      await putOrders(ctx, a!, 1, [{ orderId: 'ord_a_deadline', unitId: unitA.id, text: '固守许昌' }], 0);
      const aConfirm = await confirmOrders(ctx, a!, 1, 1, 'confirm-deadline-a');
      expect(aConfirm.statusCode).toBe(200);
      expect(aConfirm.body.phase).toBe('collecting');
      expect((aConfirm.body.confirmation as { confirmed: number; total: number }).confirmed).toBe(1);
      expect((aConfirm.body.confirmation as { total: number }).total).toBe(3);
      const deadlineAt = Date.parse(aConfirm.body.deadlineAt as string);
      expect(deadlineAt - Date.now()).toBeLessThanOrEqual(1100);

      // B later confirms standby (revision 0, empty draft) -> still collecting 2/3.
      void unitB;
      const bConfirm = await confirmOrders(ctx, b!, 1, 0, 'confirm-deadline-b');
      expect(bConfirm.statusCode).toBe(200);
      expect(bConfirm.body).toMatchObject({
        phase: 'collecting',
        confirmation: { confirmed: 2, total: 3 },
      });

      // C never confirms; after deadline the pg-boss job seals and resolves.
      const snapshot = await waitForTurn(ctx, a!, 2, 'frozen', 8000);
      await waitFor(() => events.some((event) => event.type === 'turn.resolved'), 4000);
      sseAbort.abort();
      await reading;

      expect(snapshot.history.entries).toHaveLength(1);
      expect(snapshot.history.entries[0]!.orderResults).toHaveLength(1);
      expect(snapshot.history.entries[0]!.orderResults[0]).toMatchObject({
        orderId: 'ord_a_deadline',
        orderText: '固守许昌',
      });
      // B confirmed standby and C never confirmed, so neither adds order text.
      expect(JSON.stringify(snapshot.history.entries[0])).not.toContain('ord_b_deadline');

      // C can now join the next turn normally (participants reset on FROZEN).
      const s2 = await getSnapshot(ctx, c!);
      expect(s2.turn.number).toBe(2);
      expect(s2.turn.confirmation).toEqual({ confirmed: 0, total: 3 });

      // Drafting a third player's order during the next frozen turn still works;
      // drafting for a closed turn fails.
      const closed = await putOrders(ctx, c!, 1, [], 0);
      expect(closed.statusCode).toBe(409);
      expect(closed.body.code).toBe('TURN_CLOSED');
    } finally {
      await ctx.close();
    }
  });

  it('serializes concurrent confirmations into exactly one resolution and one turn advance', async () => {
    const ctx = await createTestContext({ seed: buildSeed() });
    try {
      const [a, b] = await bindPlayers(ctx, 2);
      const s0 = await getSnapshot(ctx, a!);
      const unitA = ownUnit(s0, a!.playerId);
      const unitB = ownUnit(s0, b!.playerId);
      await putOrders(ctx, a!, 1, [{ orderId: 'ord_ca', unitId: unitA.id, text: '操练' }], 0);
      await putOrders(ctx, b!, 1, [{ orderId: 'ord_cb', unitId: unitB.id, text: '屯田' }], 0);

      const [ra, rb] = await Promise.all([
        confirmOrders(ctx, a!, 1, 1, 'concurrent-confirm-a'),
        confirmOrders(ctx, b!, 1, 1, 'concurrent-confirm-b'),
      ]);
      expect([ra.statusCode, rb.statusCode]).toEqual([200, 200]);
      const phases = [ra.body.phase, rb.body.phase].sort();
      expect(phases).toEqual(['collecting', 'resolving']);

      // Exactly one pending resolution and one resolving transition.
      const resolutions = await ctx.db
        .select()
        .from(turnResolutions)
        .where(eq(turnResolutions.gameId, ctx.gameId));
      expect(resolutions).toHaveLength(1);
      const [game] = await ctx.db.select().from(games).where(eq(games.id, ctx.gameId));
      expect(game!.phase).toBe('resolving');
      expect(game!.turnNumber).toBe(1);
      expect(game!.stateVersion).toBe(s0.stateVersion + 2);
    } finally {
      await ctx.close();
    }
  });

  it('freezes the participant set when entering COLLECTING; mid-collecting claims join next turn', async () => {
    const ctx = await createTestContext({ seed: buildSeed(), worker: {} });
    try {
      const [a, b] = await bindPlayers(ctx, 2);
      const thirdSeat = ctx.seeded.players[2]!;
      const s0 = await getSnapshot(ctx, a!);
      const unitA = ownUnit(s0, a!.playerId);
      await putOrders(ctx, a!, 1, [{ orderId: 'ord_participant_a', unitId: unitA.id, text: '巩固城防' }], 0);
      const aConfirm = await confirmOrders(ctx, a!, 1, 1, 'confirm-participant-a');
      expect(aConfirm.statusCode).toBe(200);
      expect(aConfirm.body).toMatchObject({ phase: 'collecting', confirmation: { confirmed: 1, total: 2 } });

      // Third player claims during COLLECTING: not a participant of this turn.
      const lateActor = await registerActor(ctx.app, ctx.gameId, '迟到玩家');
      const center = await fenceCenterFor(ctx.db, thirdSeat.id);
      const lateClaim = await claim(ctx.app, ctx.gameId, lateActor.token, freshLocation(center.lat, center.lng));
      expect(lateClaim.statusCode).toBe(200);
      const latePlayer: BoundPlayer = { ...lateActor, playerId: thirdSeat.id, token: lateActor.token };
      const lateSnapshot = await getSnapshot(ctx, latePlayer);
      expect(lateSnapshot.turn.phase).toBe('collecting');
      expect(lateSnapshot.turn.confirmation).toEqual({ confirmed: 1, total: 2 });

      const lateUnit = ownUnit(lateSnapshot, thirdSeat.id);
      const lateDraft = await putOrders(ctx, latePlayer, 1, [{ orderId: 'ord_late', unitId: lateUnit.id, text: '也想行动' }], 0);
      expect(lateDraft.statusCode).toBe(409);
      expect(lateDraft.body.code).toBe('TURN_CLOSED');
      const lateConfirm = await confirmOrders(ctx, latePlayer, 1, 0, 'confirm-late-participant');
      expect(lateConfirm.statusCode).toBe(409);
      expect(lateConfirm.body.code).toBe('TURN_CLOSED');

      // B's standby confirmation completes the frozen participant set and settles the turn.
      const bConfirm = await confirmOrders(ctx, b!, 1, 0, 'confirm-participant-b');
      expect(bConfirm.statusCode).toBe(200);
      expect(bConfirm.body).toMatchObject({ phase: 'resolving', confirmation: { confirmed: 2, total: 2 } });
      const next = await waitForTurn(ctx, a!, 2, 'frozen', 8000);
      expect(next.history.entries[0]!.orderResults).toHaveLength(1);
      expect(next.history.entries[0]!.orderResults[0]!.orderId).toBe('ord_participant_a');

      // The late player participates from the next turn.
      const lateNext = await getSnapshot(ctx, latePlayer);
      expect(lateNext.turn.number).toBe(2);
      expect(lateNext.turn.confirmation).toEqual({ confirmed: 0, total: 3 });
      const lateDraftNext = await putOrders(ctx, latePlayer, 2, [{ orderId: 'ord_late_next', unitId: lateUnit.id, text: '下回合开始行动' }], 0);
      expect(lateDraftNext.statusCode).toBe(200);
    } finally {
      await ctx.close();
    }
  });

  it('rejects invalid model proposals without touching the world, then retries from the same frozen snapshot', async () => {
    let calls = 0;
    const responder: FakeResponder = (_request, ctx) => {
      calls += 1;
      const snapshot = ctx.snapshot!;
      const order = snapshot.orders[0]!;
      if (ctx.callIndex < 2) {
        // Structurally valid output with an illegal operation (out-of-range loyalty).
        return {
          orderResults: snapshot.orders.map((entry) => ({
            orderId: entry.orderId,
            verdict: 'executed',
            reason: '试图灌顶忠诚',
          })),
          operations: [
            {
              op: 'attr.add',
              entity: `unit:${order.unitId}`,
              changes: { loyalty: 999 },
              sourceOrderId: order.orderId,
            },
          ],
          historyEntry: { summary: '非法', narrative: '非法操作', events: ['非法'] },
          currentState: { narrative: '不该被写入', keyFacts: [], openThreads: [] },
        };
      }
      return {
        orderResults: snapshot.orders.map((entry) => ({
          orderId: entry.orderId,
          verdict: 'executed',
          reason: '修复后执行成功',
        })),
        operations: [
          {
            op: 'attr.add',
            entity: `unit:${order.unitId}`,
            changes: { troops: 5 },
            sourceOrderId: order.orderId,
          },
        ],
        historyEntry: { summary: '重试成功', narrative: '修复后的裁决落库。', events: ['残兵补充'] },
        currentState: { narrative: '重试后的世界。', keyFacts: ['重试成功'], openThreads: [] },
      };
    };
    const provider = new FakeModelProvider({ responder });
    const ctx = await createTestContext({
      seed: buildSeed({ maxRepairAttempts: 1 }),
      worker: { provider },
    });
    try {
      const [a, b] = await bindPlayers(ctx, 2);
      const before = await getSnapshot(ctx, a!);
      const unitA = ownUnit(before, a!.playerId);

      const events: GameEvent[] = [];
      const sseAbort = new AbortController();
      const stream = await openSse(ctx.baseUrl, ctx.gameId, a!.token, null, sseAbort.signal);
      const reading = (async () => {
        try {
          for (;;) {
            const message = await stream.reader.next();
            events.push(JSON.parse(message.data) as GameEvent);
          }
        } catch {
          // closed
        }
      })();

      await putOrders(ctx, a!, 1, [{ orderId: 'ord_fail_1', unitId: unitA.id, text: '休整' }], 0);
      await confirmOrders(ctx, a!, 1, 1, 'confirm-fail-a');
      await putOrders(ctx, b!, 1, [{ orderId: 'ord_fail_2', unitId: ownUnit(before, b!.playerId).id, text: '操练' }], 0);
      await confirmOrders(ctx, b!, 1, 1, 'confirm-fail-b');

      await waitFor(async () => {
        const [game] = await ctx.db.select().from(games).where(eq(games.id, ctx.gameId));
        return game!.phase === 'failed';
      }, 8000);
      await waitFor(() => events.some((event) => event.type === 'turn.failed'), 4000);
      sseAbort.abort();
      await reading;
      expect(JSON.stringify(events)).toContain('turn.failed');

      expect(calls).toBe(2); // initial attempt + 1 repair attempt
      const failedSnap = await getSnapshot(ctx, a!);
      expect(failedSnap.game).toMatchObject({
        turnNumber: 1,
        phase: 'failed',
        gameTime: before.game.gameTime,
        deadlineAt: null,
      });
      expect(failedSnap.history.entries).toHaveLength(0);
      expect(failedSnap.currentState).toEqual(before.currentState);
      expect(failedSnap.units.find((unit) => unit.id === unitA.id)!.attributes).toEqual(unitA.attributes);
      expect(failedSnap.units).toHaveLength(before.units.length);
      // Locks remain: no draft edits or confirmations in FAILED.
      const editFailed = await putOrders(ctx, a!, 1, [{ orderId: 'ord_fail_1', unitId: unitA.id, text: '改' }], 1);
      expect(editFailed.statusCode).toBe(409);
      expect(editFailed.body.code).toBe('TURN_CLOSED');

      const [resolutionBefore] = await ctx.db
        .select()
        .from(turnResolutions)
        .where(and(eq(turnResolutions.gameId, ctx.gameId), eq(turnResolutions.turnNumber, 1)));
      expect(resolutionBefore!.status).toBe('failed');
      expect(resolutionBefore!.attemptCount).toBe(2);
      const snapshotHash = resolutionBefore!.inputHash;
      const attemptsBefore = await ctx.db
        .select()
        .from(resolutionAttempts)
        .where(eq(resolutionAttempts.resolutionId, resolutionBefore!.id));
      expect(attemptsBefore).toHaveLength(2);
      for (const attempt of attemptsBefore) {
        expect(attempt.validationErrors).toBeTruthy();
      }
      // Attempt 1 is the initial call; attempt 2 carries repair metadata.
      expect(attemptsBefore[0]!.params).not.toHaveProperty('repairRound');
      expect(attemptsBefore[1]!.params).toMatchObject({ repairRound: 1 });

      // Admin retry: same frozen snapshot, back to RESOLVING, third provider call succeeds.
      const retry = await retryFailedTurn(ctx.db, { gameId: ctx.gameId, turnNumber: 1 });
      expect(retry.retried).toBe(true);
      await ctx.queue!.enqueueResolution(ctx.gameId, 1);

      const settled = await waitForTurn(ctx, a!, 2, 'frozen', 8000);
      expect(settled.game.gameTime).toBe('0190-04-01');
      expect(settled.history.entries).toHaveLength(1);
      expect(settled.history.entries[0]!.summary).toBe('重试成功');
      expect(settled.history.entries[0]!.orderResults).toHaveLength(2);
      // currentState updatedAtTurn is bound by the backend, narrative from the model.
      expect(settled.currentState.narrative).toBe('重试后的世界。');
      expect(settled.units.find((unit) => unit.id === unitA.id)!.attributes.troops).toBe(
        unitA.attributes.troops! + 5,
      );

      const [resolutionAfter] = await ctx.db
        .select()
        .from(turnResolutions)
        .where(eq(turnResolutions.id, resolutionBefore!.id));
      expect(resolutionAfter!.inputHash).toBe(snapshotHash);
      expect(resolutionAfter!.status).toBe('succeeded');
      expect(resolutionAfter!.attemptCount).toBe(3);
      expect(calls).toBe(3);

      // Retrying or replaying an already settled turn is rejected / skipped and never advances twice.
      await expect(retryFailedTurn(ctx.db, { gameId: ctx.gameId, turnNumber: 1 })).rejects.toThrow();
      const stateBeforeReplay = await getSnapshot(ctx, a!);
      // Replay the same resolution job via a duplicate queue entry; worker must skip it.
      const { processResolutionJob } = await import('@geo/engine');
      const replayOutcome = await processResolutionJob(
        { db: ctx.db, themes: (await import('@geo/themes')).defaultThemeRegistry, provider },
        { gameId: ctx.gameId, turnNumber: 1 },
      );
      expect(replayOutcome.status).toBe('skipped');
      const stateAfterReplay = await getSnapshot(ctx, a!);
      expect(stateAfterReplay.game).toMatchObject({
        turnNumber: stateBeforeReplay.game.turnNumber,
        gameTime: stateBeforeReplay.game.gameTime,
      });
      expect(stateAfterReplay.stateVersion).toBe(stateBeforeReplay.stateVersion);
      // History remains append-only with a single entry for turn 1.
      const historyRows = await ctx.db
        .select()
        .from(historyEntries)
        .where(and(eq(historyEntries.gameId, ctx.gameId), eq(historyEntries.turnNumber, 1)));
      expect(historyRows).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });
});
