import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { and, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import type { GameModelResponse, GameSnapshotResponse } from '@geo/contracts';
import { games, resolutionAttempts, turnResolutions } from '@geo/db';
import {
  getAuditTrail,
  getGameUsageMetrics,
  processResolutionJob,
  retryFailedTurn,
  upsertModelProfile,
} from '@geo/engine';
import { defaultThemeRegistry } from '@geo/themes';
import {
  claim,
  createTestContext,
  fenceCenterFor,
  freshLocation,
  registerActor,
  waitFor,
  type DeviceActor,
  type TestContext,
} from './test/helpers.js';
import { buildDemoSeed } from './services/seed.js';

interface MockRequest {
  index: number;
  headers: IncomingHttpHeaders;
  body: {
    model: string;
    messages: Array<{ role: string; content: string }>;
    response_format?: { type: string; json_schema?: { name: string; strict: boolean; schema: unknown } };
    temperature?: number;
    max_tokens?: number;
  };
}

interface MockReply {
  status?: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

interface MockServer {
  url: string;
  requests: MockRequest[];
  setResponder(fn: (request: MockRequest) => MockReply | Promise<MockReply>): void;
  close(): Promise<void>;
}

async function startMockLlm(responder: (request: MockRequest) => MockReply | Promise<MockReply>): Promise<MockServer> {
  const requests: MockRequest[] = [];
  let currentResponder = responder;
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as MockRequest['body']) : ({} as MockRequest['body']);
    const record: MockRequest = {
      index: requests.length,
      headers: req.headers,
      body,
    };
    requests.push(record);
    try {
      const reply = await currentResponder(record);
      res.statusCode = reply.status ?? 200;
      res.setHeader('content-type', 'application/json');
      for (const [key, value] of Object.entries(reply.headers ?? {})) {
        res.setHeader(key, value);
      }
      res.end(JSON.stringify(reply.body));
    } catch (error) {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : String(error) } }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Mock LLM failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    requests,
    setResponder(fn) {
      currentResponder = fn;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

function chatReply(
  content: string | object,
  options: { requestId: string; promptTokens?: number; completionTokens?: number },
): MockReply {
  const promptTokens = options.promptTokens ?? 100;
  const completionTokens = options.completionTokens ?? 50;
  const raw = typeof content === 'string' ? content : JSON.stringify(content);
  return {
    status: 200,
    headers: { 'x-request-id': options.requestId },
    body: {
      id: `chatcmpl-${options.requestId}`,
      model: 'mock-llm',
      choices: [{ index: 0, message: { role: 'assistant', content: raw }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    },
  };
}

function makeSeed(overrides: { modelProfileId?: string | null; maxRepairAttempts?: number; maxOrderChars?: number } = {}) {
  const seed = structuredClone(buildDemoSeed());
  seed.config = {
    ...seed.config,
    modelProfileId: overrides.modelProfileId === undefined ? 'mock-openai' : overrides.modelProfileId,
    maxOrderChars: overrides.maxOrderChars ?? 120,
    maxRepairAttempts: overrides.maxRepairAttempts ?? 1,
  };
  return seed;
}

interface BoundPlayer extends DeviceActor {
  playerId: string;
  token: string;
}

async function bindPlayers(ctx: TestContext, count = 2): Promise<BoundPlayer[]> {
  const bound: BoundPlayer[] = [];
  for (const seat of ctx.seeded.players.slice(0, count)) {
    const actor = await registerActor(ctx.app, ctx.gameId, `P2玩家-${seat.key}`);
    const center = await fenceCenterFor(ctx.db, seat.id);
    const res = await claim(ctx.app, ctx.gameId, actor.token, freshLocation(center.lat, center.lng));
    expect(res.statusCode).toBe(200);
    bound.push({ ...actor, playerId: seat.id, token: actor.token });
  }
  return bound;
}

function authHeaders(actor: BoundPlayer, extra: Record<string, string> = {}) {
  return { authorization: `Bearer ${actor.token}`, ...extra };
}

async function getSnapshot(ctx: TestContext, actor: BoundPlayer): Promise<GameSnapshotResponse> {
  const res = await ctx.app.inject({
    method: 'GET',
    url: `/api/v1/games/${ctx.gameId}/state`,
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

async function confirmOrders(ctx: TestContext, actor: BoundPlayer, turn: number, revision: number, key: string) {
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

function makeProposal(options: {
  orderIds: string[];
  unitId?: string;
  reason?: string;
  summary?: string;
  narrative?: string;
  currentNarrative?: string;
  keyFacts?: string[];
  openThreads?: string[];
  operations?: unknown[];
}) {
  return {
    orderResults: options.orderIds.map((orderId) => ({
      orderId,
      verdict: 'executed',
      reason: options.reason ?? '已执行',
    })),
    operations: options.operations ?? [],
    historyEntry: {
      summary: options.summary ?? '回合战报',
      narrative: options.narrative ?? '回合完整叙事',
      events: ['事件一'],
    },
    currentState: {
      narrative: options.currentNarrative ?? '新的世界概览',
      keyFacts: options.keyFacts ?? ['关键事实'],
      openThreads: options.openThreads ?? ['悬念'],
    },
  };
}

afterEach(() => {
  // tests restore their own env vars
});

describe('P2 real OpenAI-compatible adjudication pipeline', () => {
  it('settles two consecutive turns via HTTP provider, feeds history/current_state into turn 2 and records audit + token/cost metrics', async () => {
    const secret = 'sk-p2-test-secret-12345';
    const previousSecret = process.env.P2_TEST_API_KEY;
    process.env.P2_TEST_API_KEY = secret;
    const mock = await startMockLlm(() => {
      throw new Error('Responder not configured');
    });
    const ctx = await createTestContext({ seed: makeSeed(), worker: {} });
    try {
      await upsertModelProfile(ctx.db, {
        id: 'mock-openai',
        provider: 'openai-compatible',
        baseUrl: mock.url,
        model: 'mock-model',
        secretRef: 'env:P2_TEST_API_KEY',
        timeoutSeconds: 10,
        params: {
          temperature: 0.2,
          maxInputTokens: 9000,
          pricing: { inputPerMillion: 2, outputPerMillion: 4 },
        },
      });
      const [a, b] = await bindPlayers(ctx, 2);
      const s0 = await getSnapshot(ctx, a!);
      const unitA = ownUnit(s0, a!.playerId);
      const unitB = ownUnit(s0, b!.playerId);

      // --- Turn 1 -----------------------------------------------------------
      mock.setResponder((request) => {
        expect(request.headers.authorization).toBe(`Bearer ${secret}`);
        const userText = request.body.messages.find((m) => m.role === 'user')!.content;
        expect(userText).toContain('在许昌休整并募兵');
        expect(userText).toContain('## L4');
        expect(request.body.response_format).toMatchObject({
          type: 'json_schema',
          json_schema: { name: 'TurnResolutionProposal', strict: true },
        });
        expect(request.body.temperature).toBe(0.2);
        return chatReply(
          makeProposal({
            orderIds: ['ord_t1_a', 'ord_t1_b'],
            operations: [
              {
                op: 'attr.add',
                entity: `unit:${unitA.id}`,
                changes: { troops: 1 },
                sourceOrderId: 'ord_t1_a',
              },
            ],
            summary: '第一回合战报摘要',
            narrative: '第一回合完整叙事：曹军休整。',
            currentNarrative: '第二回合开始时的世界概览',
            keyFacts: ['第一回合关键事实'],
            openThreads: ['第一回合悬念'],
          }),
          { requestId: 'req_turn_1', promptTokens: 1000, completionTokens: 500 },
        );
      });
      await putOrders(ctx, a!, 1, [{ orderId: 'ord_t1_a', unitId: unitA.id, text: '在许昌休整并募兵' }], 0);
      await putOrders(ctx, b!, 1, [{ orderId: 'ord_t1_b', unitId: unitB.id, text: '从徐州出发前往许昌' }], 0);
      expect((await confirmOrders(ctx, a!, 1, 1, 'p2-t1-confirm-a')).statusCode).toBe(200);
      const t1End = await confirmOrders(ctx, b!, 1, 1, 'p2-t1-confirm-b');
      expect(t1End.body.phase).toBe('resolving');
      const turn2 = await waitForTurn(ctx, a!, 2, 'frozen');
      expect(turn2.game.gameTime).toBe('0190-04-01');
      expect(turn2.history.entries).toHaveLength(1);
      expect(turn2.history.entries[0]).toMatchObject({
        turn: 1,
        summary: '第一回合战报摘要',
        narrative: '第一回合完整叙事：曹军休整。',
      });
      expect(turn2.history.entries[0]!.orderResults).toHaveLength(2);
      expect(turn2.currentState).toMatchObject({
        narrative: '第二回合开始时的世界概览',
        keyFacts: ['第一回合关键事实'],
        updatedAtTurn: 1,
      });
      expect(turn2.units.find((u) => u.id === unitA.id)!.attributes.troops).toBe(
        unitA.attributes.troops! + 1,
      );

      // --- Turn 2: history + current_state from turn 1 must be in the prompt --
      mock.setResponder((request) => {
        const userText = request.body.messages.find((m) => m.role === 'user')!.content;
        expect(userText).toContain('第一回合战报摘要');
        expect(userText).toContain('第一回合完整叙事：曹军休整。');
        expect(userText).toContain('第二回合开始时的世界概览');
        expect(userText).toContain('第一回合关键事实');
        expect(userText).toContain('第一回合悬念');
        expect(userText).toContain('ord_t2_a');
        const l4 = userText.split('## L4')[1]!;
        expect(l4).toContain('"turnNumber":2');
        return chatReply(
          makeProposal({
            orderIds: ['ord_t2_a', 'ord_t2_b'],
            operations: [
              {
                op: 'attr.add',
                entity: `unit:${unitA.id}`,
                changes: { troops: 2 },
                sourceOrderId: 'ord_t2_a',
              },
            ],
            summary: '第二回合战报摘要',
            narrative: '第二回合完整叙事：继续休整。',
            currentNarrative: '第三回合世界概览',
            keyFacts: ['第二回合关键事实'],
          }),
          { requestId: 'req_turn_2', promptTokens: 2000, completionTokens: 1000 },
        );
      });
      await putOrders(ctx, a!, 2, [{ orderId: 'ord_t2_a', unitId: unitA.id, text: '继续休整' }], 0);
      await putOrders(ctx, b!, 2, [{ orderId: 'ord_t2_b', unitId: unitB.id, text: '继续驻守许昌' }], 0);
      expect((await confirmOrders(ctx, a!, 2, 1, 'p2-t2-confirm-a')).statusCode).toBe(200);
      expect((await confirmOrders(ctx, b!, 2, 1, 'p2-t2-confirm-b')).statusCode).toBe(200);
      const turn3 = await waitForTurn(ctx, a!, 3, 'frozen');
      expect(turn3.game.gameTime).toBe('0190-07-01');
      expect(turn3.history.entries).toHaveLength(2);
      expect(turn3.history.entries.find((e) => e.turn === 2)).toMatchObject({
        summary: '第二回合战报摘要',
        narrative: '第二回合完整叙事：继续休整。',
      });
      expect(turn3.currentState).toMatchObject({
        narrative: '第三回合世界概览',
        updatedAtTurn: 2,
      });
      expect(turn3.units.find((u) => u.id === unitA.id)!.attributes.troops).toBe(
        unitA.attributes.troops! + 3,
      );
      expect(mock.requests).toHaveLength(2);

      // Audit trail contains full attempt evidence, usage and cost; never the API key.
      const trail = await getAuditTrail(ctx.db, { gameId: ctx.gameId });
      expect(trail).toHaveLength(2);
      expect(trail.map((r) => r.status)).toEqual(['succeeded', 'succeeded']);
      const attempts = trail.flatMap((r) => r.attempts);
      expect(attempts).toHaveLength(2);
      expect(attempts[0]).toMatchObject({
        attemptNumber: 1,
        repairRound: 0,
        provider: 'openai-compatible',
        model: 'mock-llm',
        providerRequestId: 'req_turn_1',
        inputTokens: 1000,
        outputTokens: 500,
        totalTokens: 1500,
        estimatedCostUsd: 0.004,
        validationErrors: null,
      });
      expect(attempts[1]).toMatchObject({
        providerRequestId: 'req_turn_2',
        inputTokens: 2000,
        outputTokens: 1000,
        totalTokens: 3000,
        estimatedCostUsd: 0.008,
      });
      for (const attempt of attempts) {
        expect(attempt.params).toMatchObject({
          profileId: 'mock-openai',
          provider: 'openai-compatible',
          structuredOutputMode: 'json_schema',
          promptVersion: 'p2-l0-v1',
          themeVersion: '0.1.0',
          themePromptVersion: '0.1.0',
        });
        expect(attempt.promptText).toContain('## L0');
        expect(attempt.promptText).toContain('## L4');
        expect(attempt.promptText).not.toContain(secret);
        expect(attempt.rawOutput).toBeTruthy();
        expect(attempt.parsedOutput).toBeTruthy();
        expect(attempt.durationMs).toBeGreaterThanOrEqual(0);
        expect(attempt.params).not.toHaveProperty('apiKey');
        expect(attempt.params).not.toHaveProperty('secret');
      }
      expect(trail[0]!.inputHash).toMatch(/^[0-9a-f]{64}$/);

      // Metrics via engine helper and authenticated API (redacted profile).
      const metrics = await getGameUsageMetrics(ctx.db, ctx.gameId);
      expect(metrics).toMatchObject({
        attempts: 2,
        repairAttempts: 0,
        resolutionsSucceeded: 2,
        resolutionsFailed: 0,
        inputTokens: 3000,
        outputTokens: 1500,
        totalTokens: 4500,
        estimatedCostUsd: 0.012,
      });
      expect(metrics.avgDurationMs).not.toBeNull();

      const modelRes = await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/games/${ctx.gameId}/model`,
        headers: authHeaders(a!),
      });
      expect(modelRes.statusCode).toBe(200);
      expect(modelRes.body).not.toContain(secret);
      expect(modelRes.body).not.toContain('promptText');
      expect(modelRes.body).not.toContain('rawOutput');
      const modelBody = modelRes.json() as GameModelResponse;
      expect(modelBody.profile).toMatchObject({
        id: 'mock-openai',
        provider: 'openai-compatible',
        model: 'mock-model',
        baseUrl: mock.url,
        secretRef: 'env:P2_TEST_API_KEY',
        secretSource: 'env',
        secretConfigured: true,
      });
      expect(modelBody.profile.params).toMatchObject({
        temperature: 0.2,
        maxInputTokens: 9000,
        pricing: { inputPerMillion: 2, outputPerMillion: 4 },
      });
      expect(modelBody.profile).not.toHaveProperty('apiKey');
      expect(modelBody.metrics).toMatchObject({
        attempts: 2,
        resolutionsSucceeded: 2,
        inputTokens: 3000,
        outputTokens: 1500,
        totalTokens: 4500,
        estimatedCostUsd: 0.012,
      });
      expect(modelBody.dailyUsage.length).toBeGreaterThanOrEqual(1);
      expect(modelBody.dailyUsage[0]!.attempts).toBe(2);

      // Replaying the already-settled resolution must not advance the world again.
      const beforeReplay = await getSnapshot(ctx, a!);
      const replay = await processResolutionJob(
        { db: ctx.db, themes: defaultThemeRegistry },
        { gameId: ctx.gameId, turnNumber: 2 },
      );
      expect(replay.status).toBe('skipped');
      const afterReplay = await getSnapshot(ctx, a!);
      expect(afterReplay.stateVersion).toBe(beforeReplay.stateVersion);
      expect(afterReplay.game.turnNumber).toBe(3);
      expect(mock.requests).toHaveLength(2);
    } finally {
      await ctx.close();
      await mock.close();
      if (previousSecret === undefined) delete process.env.P2_TEST_API_KEY;
      else process.env.P2_TEST_API_KEY = previousSecret;
    }
  });

  it('feeds validation errors back to the model for a repair round and records both attempts', async () => {
    const mock = await startMockLlm(() => ({ status: 500, body: { error: 'not configured' } }));
    const ctx = await createTestContext({ seed: makeSeed({ maxRepairAttempts: 1 }), worker: {} });
    try {
      await upsertModelProfile(ctx.db, {
        id: 'mock-openai',
        provider: 'openai-compatible',
        baseUrl: mock.url,
        model: 'mock-model',
        timeoutSeconds: 10,
        params: { structuredOutput: 'json_object' },
      });
      const [a, b] = await bindPlayers(ctx, 2);
      const s0 = await getSnapshot(ctx, a!);
      const unitA = ownUnit(s0, a!.playerId);
      const unitB = ownUnit(s0, b!.playerId);

      const invalidProposal = makeProposal({
        orderIds: ['ord_repair_a', 'ord_repair_b'],
        operations: [
          {
            op: 'attr.add',
            entity: `unit:${unitA.id}`,
            changes: { loyalty: 999 },
            sourceOrderId: 'ord_repair_a',
          },
        ],
        summary: '非法提案',
      });
      const validProposal = makeProposal({
        orderIds: ['ord_repair_a', 'ord_repair_b'],
        operations: [
          {
            op: 'attr.add',
            entity: `unit:${unitA.id}`,
            changes: { troops: 7 },
            sourceOrderId: 'ord_repair_a',
          },
        ],
        summary: '修复后的战报',
        narrative: '修复后叙事',
        currentNarrative: '修复后的世界',
      });

      mock.setResponder((request) => {
        const userText = request.body.messages.find((m) => m.role === 'user')!.content;
        expect(request.body.response_format).toEqual({ type: 'json_object' });
        if (request.index === 0) {
          expect(userText).not.toContain('## Repair');
          return chatReply(invalidProposal, { requestId: 'req_repair_0', promptTokens: 500, completionTokens: 100 });
        }
        expect(userText).toContain('## Repair');
        expect(userText).toContain('VALIDATION_ERRORS');
        expect(userText).toContain('loyalty');
        expect(userText).toContain('must be <= 100');
        expect(userText).toContain('PREVIOUS_OUTPUT');
        return chatReply(validProposal, { requestId: 'req_repair_1', promptTokens: 600, completionTokens: 120 });
      });

      await putOrders(ctx, a!, 1, [{ orderId: 'ord_repair_a', unitId: unitA.id, text: '挑战忠诚上限' }], 0);
      await putOrders(ctx, b!, 1, [{ orderId: 'ord_repair_b', unitId: unitB.id, text: '驻守' }], 0);
      await confirmOrders(ctx, a!, 1, 1, 'p2-repair-confirm-a');
      await confirmOrders(ctx, b!, 1, 1, 'p2-repair-confirm-b');
      const turn2 = await waitForTurn(ctx, a!, 2, 'frozen');
      expect(turn2.history.entries).toHaveLength(1);
      expect(turn2.history.entries[0]!.summary).toBe('修复后的战报');
      expect(turn2.units.find((u) => u.id === unitA.id)!.attributes.troops).toBe(
        unitA.attributes.troops! + 7,
      );
      expect(turn2.units.find((u) => u.id === unitA.id)!.attributes.loyalty).toBeGreaterThanOrEqual(0);

      const rows = await ctx.db
        .select()
        .from(resolutionAttempts)
        .where(
          eq(
            resolutionAttempts.resolutionId,
            (
              await ctx.db
                .select({ id: turnResolutions.id })
                .from(turnResolutions)
                .where(and(eq(turnResolutions.gameId, ctx.gameId), eq(turnResolutions.turnNumber, 1)))
            )[0]!.id,
          ),
        )
        .orderBy(resolutionAttempts.attemptNumber);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        attemptNumber: 1,
        repairRound: 0,
        providerRequestId: 'req_repair_0',
        inputTokens: 500,
        outputTokens: 100,
        totalTokens: 600,
      });
      expect(rows[0]!.validationErrors).toBeTruthy();
      expect(rows[0]!.params).not.toHaveProperty('repairRound');
      expect(rows[1]).toMatchObject({
        attemptNumber: 2,
        repairRound: 1,
        providerRequestId: 'req_repair_1',
        inputTokens: 600,
        outputTokens: 120,
        totalTokens: 720,
      });
      expect(rows[1]!.validationErrors).toBeNull();
      expect(rows[1]!.params).toMatchObject({ repairRound: 1 });
      expect(rows[1]!.promptText).toContain('## Repair');
      expect(rows[0]!.promptText).not.toContain('## Repair');

      const metrics = await getGameUsageMetrics(ctx.db, ctx.gameId);
      expect(metrics).toMatchObject({
        attempts: 2,
        repairAttempts: 1,
        resolutionsSucceeded: 1,
        resolutionsFailed: 0,
        inputTokens: 1100,
        outputTokens: 220,
        totalTokens: 1320,
      });
    } finally {
      await ctx.close();
      await mock.close();
    }
  });

  it('fails without touching the world after repair exhaustion, then succeeds on retry from the same snapshot', async () => {
    const mock = await startMockLlm(() => ({ status: 500, body: { error: 'not configured' } }));
    const ctx = await createTestContext({ seed: makeSeed({ maxRepairAttempts: 1 }), worker: {} });
    try {
      await upsertModelProfile(ctx.db, {
        id: 'mock-openai',
        provider: 'openai-compatible',
        baseUrl: mock.url,
        model: 'mock-model',
        timeoutSeconds: 10,
        params: {},
      });
      const [a, b] = await bindPlayers(ctx, 2);
      const before = await getSnapshot(ctx, a!);
      const unitA = ownUnit(before, a!.playerId);
      const unitB = ownUnit(before, b!.playerId);
      const invalid = (summary: string) =>
        makeProposal({
          orderIds: ['ord_fail_a', 'ord_fail_b'],
          operations: [
            {
              op: 'attr.add',
              entity: `unit:${unitA.id}`,
              changes: { troops: -999999999 },
              sourceOrderId: 'ord_fail_a',
            },
          ],
          summary,
        });
      let validCalls = 0;
      mock.setResponder((request) => {
        if (request.index < 2) {
          return chatReply(invalid(`非法${request.index}`), {
            requestId: `req_fail_${request.index}`,
            promptTokens: 100,
            completionTokens: 20,
          });
        }
        validCalls += 1;
        return chatReply(
          makeProposal({
            orderIds: ['ord_fail_a', 'ord_fail_b'],
            operations: [
              {
                op: 'attr.add',
                entity: `unit:${unitA.id}`,
                changes: { troops: 9 },
                sourceOrderId: 'ord_fail_a',
              },
            ],
            summary: '重试成功战报',
            narrative: '重试成功叙事',
            currentNarrative: '重试后的世界',
          }),
          { requestId: 'req_retry_success', promptTokens: 300, completionTokens: 80 },
        );
      });

      await putOrders(ctx, a!, 1, [{ orderId: 'ord_fail_a', unitId: unitA.id, text: '裁军' }], 0);
      await putOrders(ctx, b!, 1, [{ orderId: 'ord_fail_b', unitId: unitB.id, text: '操练' }], 0);
      await confirmOrders(ctx, a!, 1, 1, 'p2-fail-confirm-a');
      await confirmOrders(ctx, b!, 1, 1, 'p2-fail-confirm-b');

      await waitFor(async () => {
        const [game] = await ctx.db.select().from(games).where(eq(games.id, ctx.gameId));
        return game!.phase === 'failed';
      }, 8000);
      const failed = await getSnapshot(ctx, a!);
      expect(failed.game).toMatchObject({
        turnNumber: 1,
        phase: 'failed',
        gameTime: before.game.gameTime,
      });
      expect(failed.stateVersion).toBeGreaterThan(before.stateVersion);
      expect(failed.history.entries).toHaveLength(0);
      expect(failed.currentState).toEqual(before.currentState);
      expect(failed.units).toEqual(before.units);
      expect(mock.requests).toHaveLength(2);

      const [resolution] = await ctx.db
        .select()
        .from(turnResolutions)
        .where(and(eq(turnResolutions.gameId, ctx.gameId), eq(turnResolutions.turnNumber, 1)));
      expect(resolution!.status).toBe('failed');
      expect(resolution!.attemptCount).toBe(2);
      const failedTrail = await getAuditTrail(ctx.db, { gameId: ctx.gameId, turnNumber: 1 });
      expect(failedTrail[0]!.attempts).toHaveLength(2);
      expect(failedTrail[0]!.attempts.every((entry) => entry.repairRound >= 0)).toBe(true);
      expect(failedTrail[0]!.attempts[0]!.repairRound).toBe(0);
      expect(failedTrail[0]!.attempts[1]!.repairRound).toBe(1);
      expect(failedTrail[0]!.attempts[1]!.promptText).toContain('## Repair');
      const failedMetrics = await getGameUsageMetrics(ctx.db, ctx.gameId);
      expect(failedMetrics).toMatchObject({
        attempts: 2,
        repairAttempts: 1,
        resolutionsFailed: 1,
        resolutionsSucceeded: 0,
      });

      // Admin retry reuses the same frozen snapshot and resolution row.
      const retry = await retryFailedTurn(ctx.db, { gameId: ctx.gameId, turnNumber: 1 });
      expect(retry.resolutionId).toBe(resolution!.id);
      await ctx.queue!.enqueueResolution(ctx.gameId, 1);
      const settled = await waitForTurn(ctx, a!, 2, 'frozen');
      expect(settled.game.gameTime).toBe('0190-04-01');
      expect(settled.history.entries).toHaveLength(1);
      expect(settled.history.entries[0]!.summary).toBe('重试成功战报');
      expect(settled.currentState.narrative).toBe('重试后的世界');
      expect(settled.units.find((u) => u.id === unitA.id)!.attributes.troops).toBe(
        unitA.attributes.troops! + 9,
      );
      expect(validCalls).toBe(1);
      expect(mock.requests).toHaveLength(3);

      const [after] = await ctx.db
        .select()
        .from(turnResolutions)
        .where(eq(turnResolutions.id, resolution!.id));
      expect(after!.status).toBe('succeeded');
      expect(after!.inputHash).toBe(resolution!.inputHash);
      expect(after!.attemptCount).toBe(3);
      const successTrail = await getAuditTrail(ctx.db, { gameId: ctx.gameId, turnNumber: 1 });
      expect(successTrail[0]!.attempts).toHaveLength(3);
      expect(successTrail[0]!.attempts[2]).toMatchObject({
        attemptNumber: 3,
        repairRound: 0,
        providerRequestId: 'req_retry_success',
        validationErrors: null,
      });
      const metricsAfter = await getGameUsageMetrics(ctx.db, ctx.gameId);
      expect(metricsAfter).toMatchObject({
        attempts: 3,
        resolutionsSucceeded: 1,
        resolutionsFailed: 0,
        inputTokens: 500,
        outputTokens: 120,
        totalTokens: 620,
      });

      // Same snapshot replay after success must be skipped.
      const stateBefore = await getSnapshot(ctx, a!);
      const replay = await processResolutionJob(
        { db: ctx.db, themes: defaultThemeRegistry },
        { gameId: ctx.gameId, turnNumber: 1 },
      );
      expect(replay.status).toBe('skipped');
      const stateAfter = await getSnapshot(ctx, a!);
      expect(stateAfter.stateVersion).toBe(stateBefore.stateVersion);
      expect(stateAfter.game.turnNumber).toBe(2);
      expect(mock.requests).toHaveLength(3);
    } finally {
      await ctx.close();
      await mock.close();
    }
  });
});
