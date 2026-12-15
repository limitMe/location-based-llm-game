import { describe, expect, it } from 'vitest';
import type { TurnResolutionProposal } from '@geo/contracts';
import { defaultThemeRegistry } from '@geo/themes';
import { buildPromptSections, FakeModelProvider } from './index.js';
import { reduceTurn } from './reducer.js';
import type { TurnInputSnapshot } from './types.js';
import { validateProposal } from './validation.js';

const theme = defaultThemeRegistry.get('three-kingdoms', '0.1.0');
const PLAYER_A = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a201';
const PLAYER_B = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a202';
const GAME_ID = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a200';
const CITY_1 = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a211';
const CITY_2 = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a212';
const UNIT_1 = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a221';
const UNIT_2 = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a222';
const ITEM_1 = '01937b7c-3d2e-7a4b-8c5d-6e7f8091a231';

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
  const unit2 = {
    id: UNIT_2,
    gameId: GAME_ID,
    name: '关羽部',
    description: '精锐',
    attributes: { troops: 1800, loyalty: 98, valor: 97 },
    type: 'leader',
    controllerPlayerId: PLAYER_B,
    locationCityId: CITY_2,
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
          territory: null,
          createdTurn: 1,
          updatedTurn: 1,
        },
        {
          id: PLAYER_B,
          gameId: GAME_ID,
          name: '刘备',
          description: '蜀',
          rankLevel: 2,
          rankTitle: '别部司马',
          avatarAssetId: null,
          status: 'active',
          attributes: { experience: 60, prestige: 55 },
          territory: null,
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
          ownerPlayerId: PLAYER_B,
          lat: 31.24,
          lng: 121.48,
          createdTurn: 1,
          updatedTurn: 1,
        },
      ],
      units: [unit1, unit2],
      items: [
        {
          id: ITEM_1,
          gameId: GAME_ID,
          name: '粮草',
          description: '军粮',
          attributes: { quality: 60 },
          rarity: 'common',
          quantity: 10,
          ownerPlayerId: PLAYER_A,
          createdTurn: 1,
          updatedTurn: 1,
        },
      ],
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
      {
        orderId: 'ord_a2',
        playerId: PLAYER_A,
        playerName: '曹操',
        unitId: UNIT_1,
        text: 'x',
      },
    ],
    createdAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  };
}

function validProposal(): TurnResolutionProposal {
  return {
    orderResults: [{ orderId: 'ord_a1', verdict: 'executed', reason: '休整完成' }],
    operations: [
      {
        op: 'attr.add',
        entity: `unit:${UNIT_1}`,
        changes: { troops: 100 },
        sourceOrderId: 'ord_a1',
      },
    ],
    historyEntry: {
      summary: '曹军休整。',
      narrative: '夏侯惇部在许昌休整，补充兵员。',
      events: ['夏侯惇部补充兵员'],
    },
    currentState: {
      narrative: '曹操据许昌，兵马渐盛。',
      keyFacts: ['许昌兵员补充'],
      openThreads: ['袁绍动向不明'],
    },
  };
}

function singleOrderSnapshot(text = '休整'): TurnInputSnapshot {
  const snap = makeSnapshot();
  const order = { ...snap.orders[0]!, text };
  return { ...snap, orders: [order] };
}

describe('Validator', () => {
  it('accepts a well-formed proposal and reports no issues', () => {
    const snapshot = singleOrderSnapshot();
    const result = validateProposal(validProposal(), snapshot, theme);
    expect(result.ok).toBe(true);
  });

  it('requires exactly one verdict per confirmed order and rejects unknown orderIds', () => {
    const snapshot = singleOrderSnapshot();
    const missing = { ...validProposal(), orderResults: [] };
    const r1 = validateProposal(missing, snapshot, theme);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.errors.some((e) => e.message.includes('missing verdict'))).toBe(true);

    const unknown = {
      ...validProposal(),
      orderResults: [
        ...validProposal().orderResults,
        { orderId: 'ord_unknown', verdict: 'executed', reason: 'x' },
      ],
    };
    const r2 = validateProposal(unknown, snapshot, theme);
    expect(r2.ok).toBe(false);

    const dup = {
      ...validProposal(),
      orderResults: [...validProposal().orderResults, ...validProposal().orderResults],
    };
    expect(validateProposal(dup, snapshot, theme).ok).toBe(false);
  });

  it('rejects operations sourced from a rejected order', () => {
    const snapshot = singleOrderSnapshot();
    const proposal = validProposal();
    proposal.orderResults = [{ orderId: 'ord_a1', verdict: 'rejected', reason: '不可能' }];
    const result = validateProposal(proposal, snapshot, theme);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.message.includes('rejected order'))).toBe(true);
  });

  it('rejects out-of-range, fractional integer, unknown attributes and unknown keys without clamping', () => {
    const snapshot = singleOrderSnapshot();
    const cases = [
      { op: 'attr.add' as const, entity: `unit:${UNIT_1}`, changes: { loyalty: 100 } }, // 192 > 100
      { op: 'attr.set' as const, entity: `unit:${UNIT_1}`, changes: { troops: 12.5 } },
      { op: 'attr.set' as const, entity: `unit:${UNIT_1}`, changes: { arrows: 5 } },
      { op: 'attr.set' as const, entity: `unit:${UNIT_1}`, changes: { troops: -1 } },
    ];
    for (const op of cases) {
      const proposal = { ...validProposal(), operations: [op] };
      const result = validateProposal(proposal, snapshot, theme);
      expect(result.ok, JSON.stringify(op)).toBe(false);
    }
  });

  it('rejects unknown entity references, forbidden fields and attempts to modify time/history', () => {
    const snapshot = singleOrderSnapshot();
    const unknownEntity = {
      ...validProposal(),
      operations: [
        { op: 'attr.add', entity: `unit:01937b7c-3d2e-7a4b-8c5d-6e7f8091a2ff`, changes: { troops: 1 } },
      ],
    };
    expect(validateProposal(unknownEntity, snapshot, theme).ok).toBe(false);

    const timeField = {
      ...validProposal(),
      gameTime: '220-01-01',
    };
    expect(validateProposal(timeField, snapshot, theme).ok).toBe(false);

    const wrongField = {
      ...validProposal(),
      operations: [
        { op: 'entity.update', entity: `city:${CITY_1}`, changes: { rankLevel: 5 } },
      ],
    };
    expect(validateProposal(wrongField, snapshot, theme).ok).toBe(false);
  });

  it('enforces ownership permission, item quantity bounds and create rules', () => {
    const snapshot = singleOrderSnapshot();
    const wrongOwner = {
      ...validProposal(),
      operations: [{ op: 'ownership.set', entity: `city:${CITY_1}`, ownerPlayerId: '01937b7c-3d2e-7a4b-8c5d-6e7f8091a2ff' }],
    };
    expect(validateProposal(wrongOwner, snapshot, theme).ok).toBe(false);

    const negativeItem = {
      ...validProposal(),
      operations: [{ op: 'item.adjust', entity: `item:${ITEM_1}`, delta: -11 }],
    };
    expect(validateProposal(negativeItem, snapshot, theme).ok).toBe(false);

    const unknownUnitType = {
      ...validProposal(),
      operations: [
        {
          op: 'entity.create',
          entityType: 'unit',
          ref: 'new_one',
          data: {
            name: '新军',
            type: 'invalid-type',
            controllerPlayerId: PLAYER_A,
            locationCityId: CITY_1,
          },
        },
      ],
    };
    expect(validateProposal(unknownUnitType, snapshot, theme).ok).toBe(false);

    const cityCreate = {
      ...validProposal(),
      operations: [
        {
          op: 'entity.create',
          entityType: 'city',
          ref: 'new_city',
          data: { name: '新都' },
        },
      ],
    };
    expect(validateProposal(cityCreate, snapshot, theme).ok).toBe(false);

    const unknownItemOwner = {
      ...validProposal(),
      operations: [
        {
          op: 'ownership.set',
          entity: `item:${ITEM_1}`,
          ownerPlayerId: '01937b7c-3d2e-7a4b-8c5d-6e7f8091a2ff',
        },
      ],
    };
    expect(validateProposal(unknownItemOwner, snapshot, theme).ok).toBe(false);

    const legacyHolderField = {
      ...validProposal(),
      operations: [
        { op: 'ownership.set', entity: `item:${ITEM_1}`, holder: { type: 'unit', id: UNIT_1 } },
      ],
    };
    expect(validateProposal(legacyHolderField, snapshot, theme).ok).toBe(false);
  });
});

describe('Reducer and FakeModelProvider', () => {
  it('FakeModelProvider produces a valid deterministic proposal that reduces to a new turn', async () => {
    const snapshot = singleOrderSnapshot();
    const prompt = buildPromptSections(snapshot, theme);
    expect(prompt.sections.map((s) => s.id)).toEqual(['L0', 'L1', 'L2', 'L3', 'L4']);
    const provider = new FakeModelProvider();
    const result = await provider.generateStructured({
      sections: prompt.sections,
      schemaName: 'TurnResolutionProposal',
      schema: {},
      profile: { id: 'fake', provider: 'fake', model: 'fake', params: {} },
    });
    const validation = validateProposal(result.parsed, snapshot, theme);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    const reduction = reduceTurn(snapshot, theme, validation.proposal, new Date('2026-12-15T10:00:00.000Z'));
    expect(reduction.newGameTime).toBe('190-04-01');
    expect(reduction.newGameTimeLabel).toBe('初平元年 · 夏');
    expect(reduction.currentState.updatedAtTurn).toBe(1);
    expect(reduction.historyEntry.turnNumber).toBe(1);
    expect(reduction.historyEntry.orderResults[0]).toMatchObject({
      orderId: 'ord_a1',
      verdict: 'executed',
      playerName: '曹操',
      unitName: '夏侯惇部',
      orderText: '休整',
    });
    const unitUpsert = reduction.upserts.units.find((unit) => unit.id === UNIT_1);
    expect(unitUpsert?.attributes.troops).toBe(3210);
    expect(unitUpsert?.updatedTurn).toBe(1);
  });

  it('reduces create/move/ownership/adjust/remove operations with temp refs and enriched history', () => {
    const snapshot = singleOrderSnapshot('奇袭徐州并带走粮草');
    const proposal: TurnResolutionProposal = {
      orderResults: [{ orderId: 'ord_a1', verdict: 'partial', reason: '完成了部分目标' }],
      operations: [
        {
          op: 'entity.create',
          entityType: 'unit',
          ref: 'raiders',
          data: {
            name: '奇袭队',
            type: 'cavalry',
            controllerPlayerId: PLAYER_A,
            locationCityId: CITY_1,
            attributes: { troops: 500 },
          },
          sourceOrderId: 'ord_a1',
        },
        {
          op: 'attr.add',
          entity: 'unit:new:raiders',
          changes: { valor: 5 },
        },
        {
          op: 'unit.move',
          entity: `unit:${UNIT_1}`,
          to: { cityId: CITY_2 },
        },
        {
          op: 'ownership.set',
          entity: `item:${ITEM_1}`,
          ownerPlayerId: PLAYER_A,
        },
        {
          op: 'item.adjust',
          entity: `item:${ITEM_1}`,
          delta: 5,
        },
        {
          op: 'entity.create',
          entityType: 'item',
          ref: 'scroll',
          data: { name: '密信', rarity: 'fine', quantity: 1 },
        },
        {
          op: 'ownership.set',
          entity: 'item:new:scroll',
          ownerPlayerId: PLAYER_A,
        },
        {
          op: 'entity.remove',
          entity: `unit:${UNIT_2}`,
        },
      ],
      historyEntry: { summary: '奇袭得手', narrative: '奇袭队夜袭徐州。', events: ['徐州震动'] },
      currentState: { narrative: '风云突变', keyFacts: ['奇袭队成立'], openThreads: [] },
    };
    const validation = validateProposal(proposal, snapshot, theme);
    expect(validation).toEqual(expect.objectContaining({ ok: true }));
    const reduction = reduceTurn(snapshot, theme, validation.ok ? validation.proposal : proposal, new Date());
    expect(reduction.upserts.units).toHaveLength(2); // created raiders + moved unit1
    const created = reduction.upserts.units.find((unit) => unit.name === '奇袭队')!;
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.attributes).toEqual({ troops: 500, loyalty: 70, valor: 65 });
    const moved = reduction.upserts.units.find((unit) => unit.id === UNIT_1)!;
    expect(moved.locationCityId).toBe(CITY_2);
    const item = reduction.upserts.items.find((entry) => entry.id === ITEM_1)!;
    expect(item.quantity).toBe(15);
    expect(item.ownerPlayerId).toBe(PLAYER_A);
    const newItem = reduction.upserts.items.find((entry) => entry.name === '密信')!;
    expect(newItem.ownerPlayerId).toBe(PLAYER_A);
    expect(reduction.removed.unitIds).toEqual([UNIT_2]);
    expect(reduction.historyEntry.orderResults[0]).toMatchObject({
      orderText: '奇袭徐州并带走粮草',
      verdict: 'partial',
      unitName: '夏侯惇部',
    });
  });

  it('FakeModelProvider supports scripted invalid responses and repair metadata', async () => {
    const snapshot = singleOrderSnapshot('移动前往徐州');
    const prompt = buildPromptSections(snapshot, theme);
    const provider = new FakeModelProvider({
      responder: (_request, ctx) => {
        if (ctx.callIndex === 0) return { orderResults: [] };
        return providerDefault(snapshot, ctx.callIndex);
      },
    });
    const first = await provider.generateStructured({
      sections: prompt.sections,
      schemaName: 'TurnResolutionProposal',
      schema: {},
      profile: { id: 'fake', provider: 'fake', model: 'fake', params: {} },
    });
    expect(validateProposal(first.parsed, snapshot, theme).ok).toBe(false);
    const second = await provider.generateStructured({
      sections: prompt.sections,
      schemaName: 'TurnResolutionProposal',
      schema: {},
      profile: { id: 'fake', provider: 'fake', model: 'fake', params: {} },
      repair: { previousOutput: first.rawText, errors: [{ path: 'orderResults', message: 'missing' }] },
    });
    expect(validateProposal(second.parsed, snapshot, theme).ok).toBe(true);
  });
});

function providerDefault(snapshot: TurnInputSnapshot, _call: number): unknown {
  const unit = snapshot.orders[0]!.unit;
  return {
    orderResults: snapshot.orders.map((order) => ({
      orderId: order.orderId,
      verdict: 'executed',
      reason: 'ok',
    })),
    operations: [
      { op: 'unit.move', entity: `unit:${unit.id}`, to: { cityId: CITY_2 }, sourceOrderId: snapshot.orders[0]!.orderId },
    ],
    historyEntry: { summary: 's', narrative: 'n', events: ['e'] },
    currentState: { narrative: 'n', keyFacts: [], openThreads: [] },
  };
}
