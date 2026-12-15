import { afterEach, describe, expect, it } from 'vitest';
import { createPgliteDatabase, type DatabaseHandle } from '@geo/db';
import { defaultThemeRegistry } from '@geo/themes';
import {
  buildChatPrompt,
  buildPromptSections,
  computeEstimatedCostUsd,
  createSecretResolver,
  decryptSecret,
  deleteVaultSecret,
  encryptSecret,
  estimateTokens,
  fakeProfileSummary,
  getProposalJsonSchema,
  normalizeStrictProposalNulls,
  OpenAICompatibleProvider,
  parseJsonLenient,
  parseSecretRef,
  resolveModelProfile,
  sanitizeProfileParams,
  setVaultSecret,
  toStrictJsonSchema,
  validateProposal,
  deleteModelProfile,
  listModelProfiles,
  resolveModelProfile as resolveProfile,
  upsertModelProfile,
  type GenerateStructuredRequest,
  type TurnInputSnapshot,
} from './index.js';

const theme = defaultThemeRegistry.get('three-kingdoms', '0.1.0');
const GAME_ID = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a200';
const PLAYER_A = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a201';
const CITY_1 = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a211';
const CITY_2 = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a212';
const UNIT_1 = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a221';

const handles: DatabaseHandle[] = [];
afterEach(async () => {
  while (handles.length > 0) await handles.pop()!.close();
});

function makeSnapshot(overrides: Partial<TurnInputSnapshot> = {}): TurnInputSnapshot {
  const unit1 = {
    id: UNIT_1,
    gameId: GAME_ID,
    name: '夏侯惇部',
    description: '精锐',
    attributes: { troops: 3200, loyalty: 92, valor: 86 },
    type: 'leader',
    controllerPlayerId: PLAYER_A,
    locationCityId: CITY_1,
    lat: null,
    lng: null,
    createdTurn: 1,
    updatedTurn: 1,
  };
  return {
    schemaVersion: 1,
    gameId: GAME_ID,
    gameTitle: '测试局',
    themeId: 'three-kingdoms',
    themeVersion: '0.1.0',
    turnNumber: 1,
    gameTime: '190-01-01',
    gameTimeLabel: '初平元年 · 春',
    nextGameTime: '190-04-01',
    nextGameTimeLabel: '初平元年 · 夏',
    config: {
      turnStep: { amount: 3, unit: 'months' },
      realTurnCapSeconds: 86400,
      maxOrderChars: 600,
      maxRepairAttempts: 1,
      maxHistoryFull: 10,
      houseRules: '',
    },
    currentState: {
      narrative: '天下大乱。',
      keyFacts: ['汉室倾颓'],
      openThreads: ['玉玺下落不明'],
      updatedAtTurn: 0,
    },
    entities: {
      players: [
        {
          id: PLAYER_A,
          gameId: GAME_ID,
          name: '曹操',
          description: '魏',
          rankLevel: 3,
          rankTitle: '奋武将军',
          avatarAssetId: null,
          status: 'active',
          attributes: { experience: 120, prestige: 80 },
          createdTurn: 1,
          updatedTurn: 1,
        },
      ],
      cities: [
        {
          id: CITY_1,
          gameId: GAME_ID,
          name: '许昌',
          description: '都城',
          attributes: { defense: 78, food: 900, order: 72 },
          isCapital: true,
          ownerPlayerId: PLAYER_A,
          lat: 31.23,
          lng: 121.47,
          createdTurn: 1,
          updatedTurn: 1,
        },
        {
          id: CITY_2,
          gameId: GAME_ID,
          name: '徐州',
          description: '重镇',
          attributes: { defense: 52, food: 650, order: 66 },
          isCapital: false,
          ownerPlayerId: null,
          lat: 31.24,
          lng: 121.48,
          createdTurn: 1,
          updatedTurn: 1,
        },
      ],
      units: [unit1],
      items: [],
    },
    history: { recent: [], olderSummaries: [] },
    orders: [
      {
        orderId: 'ord_a1',
        playerId: PLAYER_A,
        playerName: '曹操',
        unitId: UNIT_1,
        unit: unit1,
        text: '在许昌休整并补充兵员',
      },
    ],
    createdAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

function historyEntry(turn: number, marker: string) {
  return {
    id: `01937b7c-3d2e-7a4b-8c5d-6e7f8091${String(300 + turn).padStart(4, '0')}`,
    gameId: GAME_ID,
    turn,
    gameTime: `190-${String(turn).padStart(2, '0')}-01`,
    gameTimeLabel: `第${turn}回合`,
    summary: `${marker} 摘要内容 `.repeat(4),
    narrative: `${marker} 叙事内容 `.repeat(20),
    events: [`${marker} 事件`],
    orderResults: [],
    createdAt: '2026-12-15T00:00:00.000Z',
  };
}

function strictFriendlyProposal() {
  const unit = makeSnapshot().entities.units[0]!;
  return {
    orderResults: [{ orderId: 'ord_a1', verdict: 'executed', reason: '休整完成' }],
    operations: [
      {
        op: 'attr.add',
        entity: `unit:${unit.id}`,
        changes: { troops: 10 },
        sourceOrderId: 'ord_a1',
      },
      {
        op: 'entity.update',
        entity: `unit:${unit.id}`,
        changes: {
          name: '虎豹骑',
          description: null,
          rankTitle: null,
          rankLevel: null,
          isCapital: null,
          type: null,
          rarity: null,
        },
        sourceOrderId: null,
      },
    ],
    historyEntry: { summary: '休整', narrative: '全军休整。', events: ['补充兵员'] },
    currentState: { narrative: '许昌兵精粮足。', keyFacts: ['补充兵员'], openThreads: [] },
  };
}

describe('P2 ContextBuilder: L0–L4, token estimates and history budget', () => {
  it('orders sections L0–L4, includes the JSON schema in L0 and reports token metadata', () => {
    const snapshot = makeSnapshot();
    const prompt = buildPromptSections(snapshot, theme);
    expect(prompt.sections.map((s) => s.id)).toEqual(['L0', 'L1', 'L2', 'L3', 'L4']);
    expect(prompt.sections[0]!.content).toContain('输出 JSON Schema');
    expect(prompt.sections[0]!.content).toContain('"orderResults"');
    expect(prompt.metadata.tokenBudget).toBeGreaterThan(0);
    expect(prompt.metadata.estimatedTokens).toBeGreaterThan(0);
    expect(prompt.metadata.truncated).toBe(false);
    expect(Object.keys(prompt.metadata.sectionTokens)).toEqual(['L0', 'L1', 'L2', 'L3', 'L4']);
    expect(prompt.metadata.sectionTokens.L4).toBeGreaterThan(0);

    const chat = buildChatPrompt(prompt.sections);
    expect(chat.system).toContain('## L0');
    expect(chat.system).toContain('## L1');
    expect(chat.system).toContain('## L2');
    expect(chat.system).not.toContain('## L4');
    expect(chat.user).toContain('## L3');
    expect(chat.user).toContain('## L4');
    expect(chat.user).toContain('在许昌休整并补充兵员');

    const repaired = buildChatPrompt(prompt.sections, {
      previousOutput: '{"bad":true}',
      errors: [{ path: 'orderResults', message: 'missing verdict' }],
    });
    expect(repaired.user).toContain('## Repair');
    expect(repaired.user).toContain('missing verdict');
    expect(repaired.user).toContain('{"bad":true}');
  });

  it('never drops current_state, orders or entities and trims oldest history first under a tight budget', () => {
    const recent = [historyEntry(8, 'RECENT8'), historyEntry(9, 'RECENT9'), historyEntry(10, 'RECENT10')];
    const olderSummaries = [1, 2, 3, 4, 5].map((turn) => ({
      turn,
      gameTime: `190-${String(turn).padStart(2, '0')}-01`,
      gameTimeLabel: `旧${turn}`,
      summary: `OLD${turn} 摘要内容 `.repeat(4),
    }));
    const snapshot = makeSnapshot({
      history: { recent, olderSummaries },
      currentState: {
        narrative: '完整世界概览不可裁剪',
        keyFacts: ['关键事实A'],
        openThreads: ['未决之事B'],
        updatedAtTurn: 7,
      },
    });

    const full = buildPromptSections(snapshot, theme, { tokenBudget: 100_000 });
    expect(full.metadata.truncated).toBe(false);
    const l3Full = full.sections.find((s) => s.id === 'L3')!.data as { history: { recent: unknown[]; olderSummaries: unknown[] } };
    expect(l3Full.history.recent).toHaveLength(3);
    expect(l3Full.history.olderSummaries).toHaveLength(5);

    const fixedOnly = buildPromptSections(
      makeSnapshot({ history: { recent: [], olderSummaries: [] }, currentState: snapshot.currentState }),
      theme,
      { tokenBudget: 100_000 },
    ).metadata.estimatedTokens;
    // Budget allows mandatory layers plus roughly 1–2 history summary lines.
    const tightBudget = fixedOnly + 90;
    const tight = buildPromptSections(snapshot, theme, { tokenBudget: tightBudget });
    expect(tight.metadata.truncated).toBe(true);
    expect(tight.metadata.estimatedTokens).toBeLessThanOrEqual(tightBudget);
    expect(tight.metadata.droppedHistoryCount).toBeGreaterThan(0);

    const l3 = tight.sections.find((s) => s.id === 'L3')!;
    const l3Data = l3.data as {
      entities: { cities: Array<{ id: string }>; units: Array<{ id: string }> };
      currentState: { narrative: string; keyFacts: string[]; openThreads: string[] };
      history: {
        recent: Array<{ turn: number; summary: string }>;
        olderSummaries: Array<{ turn: number; summary: string }>;
        truncated: boolean;
      };
    };
    expect(l3Data.entities.cities.map((c) => c.id)).toEqual([CITY_1, CITY_2]);
    expect(l3Data.entities.units.map((u) => u.id)).toEqual([UNIT_1]);
    expect(l3Data.currentState.narrative).toBe('完整世界概览不可裁剪');
    expect(l3Data.currentState.keyFacts).toEqual(['关键事实A']);
    expect(l3Data.currentState.openThreads).toEqual(['未决之事B']);
    // L4 retains the full confirmed order text regardless of the history budget.
    const l4 = tight.sections.find((s) => s.id === 'L4')!;
    expect(l4.content).toContain('在许昌休整并补充兵员');
    expect(l4.content).toContain('ord_a1');
    // History is trimmed from the oldest end: any kept summary must be newer
    // than the dropped oldest OLD1.. entries.
    const keptTurns = [
      ...l3Data.history.recent.map((e) => e.turn),
      ...l3Data.history.olderSummaries.map((e) => e.turn),
    ];
    expect(keptTurns.every((turn) => turn >= 7)).toBe(true);
    const serialized = JSON.stringify(l3Data.history);
    expect(serialized).not.toContain('OLD1 ');
    expect(l3Data.history.truncated).toBe(true);
  });

  it('estimates tokens deterministically for CJK and ASCII text', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('你好世界')).toBe(4);
    expect(estimateTokens('abcdefgh')).toBe(2);
    expect(estimateTokens('你好abcd')).toBe(3);
  });
});

describe('P2 structured output schema and normalization', () => {
  it('creates a strict schema with required properties and nullable optional fields', () => {
    const strict = toStrictJsonSchema(getProposalJsonSchema()) as {
      required: string[];
      additionalProperties: boolean;
      properties: {
        operations: { items: { anyOf: Array<{ required: string[]; properties: Record<string, unknown>; additionalProperties: boolean }> } };
      };
    };
    expect(strict.additionalProperties).toBe(false);
    expect(strict.required).toEqual(['orderResults', 'operations', 'historyEntry', 'currentState']);
    const firstOp = strict.properties.operations.items.anyOf[0]!;
    expect(firstOp.additionalProperties).toBe(false);
    expect(firstOp.required).toEqual(expect.arrayContaining(['op', 'entity', 'changes', 'sourceOrderId']));
    expect(firstOp.properties.sourceOrderId).toEqual({ anyOf: [{ type: 'string', minLength: 1, maxLength: 64 }, { type: 'null' }] });
  });

  it('normalizes transport nulls from strict mode before validation and keeps truly nullable fields', () => {
    const normalized = normalizeStrictProposalNulls(strictFriendlyProposal());
    const validation = validateProposal(normalized, makeSnapshot(), theme);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    const update = validation.proposal.operations[1]!;
    expect(update.op).toBe('entity.update');
    if (update.op === 'entity.update') {
      expect(update.changes).toEqual({ name: '虎豹骑' });
    }
    expect('sourceOrderId' in validation.proposal.operations[1]!).toBe(false);

    // ownerPlayerId: null is valid and must be preserved.
    const ownership = normalizeStrictProposalNulls({
      op: 'ownership.set',
      entity: `city:${CITY_1}`,
      ownerPlayerId: null,
      holder: null,
      sourceOrderId: null,
    }) as Record<string, unknown>;
    expect(ownership.ownerPlayerId).toBeNull();
    expect(ownership.holder).toBeNull();
    expect('sourceOrderId' in ownership).toBe(false);
  });

  it('parses JSON leniently from fenced blocks or surrounding prose', () => {
    expect(parseJsonLenient('```json\n{"a":1}\n```')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJsonLenient('prefix {"a":2} suffix')).toEqual({ ok: true, value: { a: 2 } });
    expect(parseJsonLenient('not json').ok).toBe(false);
    expect(parseJsonLenient('').ok).toBe(false);
  });
});

describe('P2 OpenAI-compatible provider adapter', () => {
  it('uses JSON Schema strict first, falls back to JSON mode on rejection, parses strict nulls and computes cost', async () => {
    const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const proposal = strictFriendlyProposal();
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
      );
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ url: String(input), headers, body });
      if (requests.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'response_format json_schema is not supported by this model' } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-abc',
          model: 'mock-model-v1',
          choices: [
            {
              message: {
                role: 'assistant',
                content: `\`\`\`json\n${JSON.stringify(proposal)}\n\`\`\``,
              },
            },
          ],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 300,
            total_tokens: 1500,
            prompt_tokens_details: { cached_tokens: 200 },
            completion_tokens_details: { reasoning_tokens: 50 },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req_123' } },
      );
    }) as typeof fetch;

    const provider = new OpenAICompatibleProvider({ name: 'openrouter', fetchImpl: fakeFetch });
    const prompt = buildPromptSections(makeSnapshot(), theme);
    const chat = buildChatPrompt(prompt.sections);
    const request: GenerateStructuredRequest = {
      sections: prompt.sections,
      schemaName: 'TurnResolutionProposal',
      schema: getProposalJsonSchema(),
      prompt: chat,
      profile: {
        id: 'mock',
        provider: 'openrouter',
        baseUrl: 'https://mock.example/v1/',
        model: 'mock-model',
        apiKey: 'sk-secret-value',
        timeoutSeconds: 5,
        params: {
          temperature: 0.25,
          maxOutputTokens: 2048,
          pricing: { inputPerMillion: 1, outputPerMillion: 2 },
        },
      },
    };

    const result = await provider.generateStructured(request);
    expect(requests).toHaveLength(2);
    expect(requests[0]!.url).toBe('https://mock.example/v1/chat/completions');
    expect(requests[0]!.headers.authorization).toBe('Bearer sk-secret-value');
    expect(requests[0]!.body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'TurnResolutionProposal', strict: true },
    });
    expect(requests[0]!.body.temperature).toBe(0.25);
    expect(requests[0]!.body.max_tokens).toBe(2048);
    expect(requests[1]!.body.response_format).toEqual({ type: 'json_object' });
    expect((requests[0]!.body.messages as Array<{ role: string; content: string }>)[0]!.role).toBe('system');
    expect((requests[0]!.body.messages as Array<{ role: string; content: string }>)[1]!.content).toContain('## L4');

    expect(result.providerRequestId).toBe('req_123');
    expect(result.model).toBe('mock-model-v1');
    expect(result.structuredOutputMode).toBe('json_object');
    expect(result.parseError).toBeUndefined();
    expect(result.rawText).toContain('```json');
    // json_object mode does not strip nulls; strict mode normalization is
    // covered separately above.
    expect(result.tokenUsage).toMatchObject({
      inputTokens: 1200,
      outputTokens: 300,
      totalTokens: 1500,
      cachedInputTokens: 200,
      reasoningTokens: 50,
      estimatedCostUsd: 0.0018,
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(computeEstimatedCostUsd(1_000_000, 0, { pricing: { inputPerMillion: 1, outputPerMillion: 2 } })).toBe(1);
    expect(computeEstimatedCostUsd(100, 100, {})).toBeNull();
  });

  it('strips strict transport nulls when json_schema strict succeeds', async () => {
    const proposal = strictFriendlyProposal();
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          id: 'chatcmpl-strict',
          choices: [{ message: { content: JSON.stringify(proposal) } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { 'x-request-id': 'req_strict' } },
      )) as typeof fetch;
    const provider = new OpenAICompatibleProvider({ name: 'openai', fetchImpl: fakeFetch });
    const prompt = buildPromptSections(makeSnapshot(), theme);
    const result = await provider.generateStructured({
      sections: prompt.sections,
      schemaName: 'TurnResolutionProposal',
      schema: getProposalJsonSchema(),
      profile: {
        id: 'mock',
        provider: 'openai',
        baseUrl: 'https://mock.example/v1',
        model: 'mock',
        apiKey: 'sk-x',
        params: {},
      },
    });
    expect(result.structuredOutputMode).toBe('json_schema');
    expect(validateProposal(result.parsed, makeSnapshot(), theme).ok).toBe(true);
    expect(result.tokenUsage).toMatchObject({ inputTokens: 10, outputTokens: 5, totalTokens: 15 });
  });

  it('redacts API keys from HTTP errors and reports timeouts and invalid JSON', async () => {
    const failingFetch = (async () =>
      new Response('{"error":"invalid api key sk-top-secret-123"}', { status: 401 })) as typeof fetch;
    const provider = new OpenAICompatibleProvider({ name: 'deepseek', fetchImpl: failingFetch });
    const prompt = buildPromptSections(makeSnapshot(), theme);
    const profile = {
      id: 'ds',
      provider: 'deepseek',
      baseUrl: 'https://mock.example/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-top-secret-123',
      params: { structuredOutput: 'json_object' },
    };
    await expect(
      provider.generateStructured({
        sections: prompt.sections,
        schemaName: 'TurnResolutionProposal',
        schema: getProposalJsonSchema(),
        profile,
      }),
    ).rejects.toThrow(/Provider HTTP 401/);
    try {
      await provider.generateStructured({
        sections: prompt.sections,
        schemaName: 'TurnResolutionProposal',
        schema: getProposalJsonSchema(),
        profile,
      });
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain('sk-top-secret-123');
      expect(message).toContain('[REDACTED]');
    }

    const hangingFetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof fetch;
    const slowProvider = new OpenAICompatibleProvider({ name: 'openai', fetchImpl: hangingFetch });
    await expect(
      slowProvider.generateStructured({
        sections: prompt.sections,
        schemaName: 'TurnResolutionProposal',
        schema: getProposalJsonSchema(),
        profile: { ...profile, provider: 'openai', timeoutSeconds: 0.02, params: {} },
      }),
    ).rejects.toThrow(/timed out/);

    const badJsonFetch = (async () =>
      new Response(
        JSON.stringify({ id: 'x', choices: [{ message: { content: 'not-json-at-all' } }] }),
        { status: 200 },
      )) as typeof fetch;
    const badProvider = new OpenAICompatibleProvider({ name: 'openai', fetchImpl: badJsonFetch });
    const badResult = await badProvider.generateStructured({
      sections: prompt.sections,
      schemaName: 'TurnResolutionProposal',
      schema: getProposalJsonSchema(),
      profile: { ...profile, provider: 'openai', params: {} },
    });
    expect(badResult.parsed).toBeNull();
    expect(badResult.parseError).toBeTruthy();
    expect(badResult.rawText).toBe('not-json-at-all');
  });
});

describe('P2 ModelProfile, secret vault and resolver', () => {
  it('parses secret refs, encrypts/decrypts vault entries and rejects tampering or wrong keys', async () => {
    expect(parseSecretRef('env:OPENAI_API_KEY')).toEqual({ source: 'env', name: 'OPENAI_API_KEY' });
    expect(parseSecretRef('vault:openai-main')).toEqual({ source: 'vault', name: 'openai-main' });
    expect(() => parseSecretRef('plain-key')).toThrow();
    expect(() => parseSecretRef('env:bad-name')).toThrow();

    const encrypted = encryptSecret('vault-secret-value', 'master-key-0123456789');
    expect(encrypted.ciphertext).not.toContain('vault-secret-value');
    expect(encrypted.last4).toBe('alue');
    expect(decryptSecret(encrypted, 'master-key-0123456789')).toBe('vault-secret-value');
    expect(() => decryptSecret(encrypted, 'another-master-key-0123')).toThrow();
    const tampered = { ...encrypted, ciphertext: Buffer.from('tampered').toString('base64') };
    expect(() => decryptSecret(tampered, 'master-key-0123456789')).toThrow();

    const db = await createPgliteDatabase();
    handles.push(db);
    await db.migrate();
    const now = new Date('2026-12-15T10:00:00.000Z');
    const meta = await setVaultSecret(db.db, 'vault:test-key', 'sk-vault-plain-9999', 'master-key-0123456789', now);
    expect(meta).toMatchObject({ ref: 'vault:test-key', last4: '9999', rotatedAt: null });
    const resolver = createSecretResolver({
      db: db.db,
      env: { ENV_KEY: 'sk-env-1234' },
      masterKey: 'master-key-0123456789',
    });
    expect(await resolver.getSecret('vault:test-key')).toBe('sk-vault-plain-9999');
    expect(await resolver.getSecret('env:ENV_KEY')).toBe('sk-env-1234');
    expect(await resolver.getSecret('env:MISSING_KEY')).toBeNull();
    const described = await resolver.describe('vault:test-key');
    expect(described).toMatchObject({ source: 'vault', configured: true, last4: '9999' });
    expect(JSON.stringify(described)).not.toContain('sk-vault-plain-9999');
    expect(await resolver.getSecret('env:MISSING_KEY')).toBeNull();

    const rotatedMeta = await setVaultSecret(
      db.db,
      'vault:test-key',
      'sk-vault-rotated-7777',
      'master-key-0123456789',
      new Date('2026-12-15T11:00:00.000Z'),
    );
    expect(rotatedMeta.last4).toBe('7777');
    expect(rotatedMeta.rotatedAt).toBeTruthy();
    expect(await resolver.getSecret('vault:test-key')).toBe('sk-vault-rotated-7777');
    expect(await deleteVaultSecret(db.db, 'vault:test-key')).toBe(true);
    expect(await resolver.getSecret('vault:test-key')).toBeNull();
  });

  it('stores profiles without secret params, resolves env/vault secrets and redacts summaries', async () => {
    const db = await createPgliteDatabase();
    handles.push(db);
    await db.migrate();

    const sanitized = sanitizeProfileParams({
      temperature: 0.3,
      maxInputTokens: 8000,
      apiKey: 'should-not-persist',
      nested: { secretKey: 'nope', pricing: { inputPerMillion: 1 } },
    });
    expect(sanitized).toEqual({
      temperature: 0.3,
      maxInputTokens: 8000,
      nested: { pricing: { inputPerMillion: 1 } },
    });

    const profile = await upsertModelProfile(db.db, {
      id: 'deepseek-default',
      provider: 'deepseek',
      model: 'deepseek-chat',
      secretRef: 'env:TEST_P2_SECRET',
      timeoutSeconds: 30,
      params: { temperature: 0.3, maxInputTokens: 8000, pricing: { inputPerMillion: 0.27, outputPerMillion: 1.1 } },
    });
    expect(profile).toMatchObject({
      id: 'deepseek-default',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      timeoutSeconds: 30,
      secretRef: 'env:TEST_P2_SECRET',
    });
    expect(JSON.stringify(profile)).not.toContain('sk-env-key');
    expect(await listModelProfiles(db.db)).toHaveLength(1);

    const secrets = createSecretResolver({ db: db.db, env: { TEST_P2_SECRET: 'sk-env-key-4321' } });
    const resolved = await resolveProfile(db.db, 'deepseek-default', secrets);
    expect(resolved.isFake).toBe(false);
    expect(resolved.profile.apiKey).toBe('sk-env-key-4321');
    expect(resolved.profile.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(JSON.stringify(resolved.summary)).not.toContain('sk-env-key-4321');
    expect(resolved.summary.secretConfigured).toBe(true);
    expect(resolved.summary.secretSource).toBe('env');

    // Missing env secret fails clearly; fake fallback is used only when no
    // profile is configured or the id is explicitly fake-*.
    const missingSecrets = createSecretResolver({ db: db.db, env: {} });
    await expect(resolveProfile(db.db, 'deepseek-default', missingSecrets)).rejects.toMatchObject({
      code: 'MODEL_SECRET_MISSING',
    });
    await expect(resolveProfile(db.db, 'unknown-profile', missingSecrets)).rejects.toMatchObject({
      code: 'MODEL_PROFILE_NOT_FOUND',
    });
    const fake = await resolveProfile(db.db, null, missingSecrets);
    expect(fake.isFake).toBe(true);
    expect(fake.summary).toEqual(fakeProfileSummary(null));
    const fakeNamed = await resolveProfile(db.db, 'fake-default', missingSecrets);
    expect(fakeNamed.isFake).toBe(true);

    // Vault-backed profiles decrypt only during resolution.
    await setVaultSecret(db.db, 'vault:openai-main', 'sk-vault-openai-8888', 'vault-master-key-0123456');
    await upsertModelProfile(db.db, {
      id: 'openai-main',
      provider: 'openai',
      model: 'gpt-4o-mini',
      secretRef: 'vault:openai-main',
    });
    const vaultSecrets = createSecretResolver({
      db: db.db,
      env: {},
      masterKey: 'vault-master-key-0123456',
    });
    const vaultResolved = await resolveModelProfile(db.db, 'openai-main', vaultSecrets);
    expect(vaultResolved.profile.apiKey).toBe('sk-vault-openai-8888');
    expect(vaultResolved.summary.secretSource).toBe('vault');
    expect(vaultResolved.summary.secretConfigured).toBe(true);
    expect(await deleteModelProfile(db.db, 'openai-main')).toBe(true);
    expect(await deleteModelProfile(db.db, 'missing')).toBe(false);
  });
});
