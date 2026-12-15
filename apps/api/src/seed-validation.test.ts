import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  claimFences,
  createPgliteDatabase,
  games,
  historyEntries,
  type DatabaseHandle,
} from '@geo/db';
import { uuidv7 } from '@geo/core';
import { defaultThemeRegistry } from '@geo/themes';
import { buildDemoSeed, seedGame } from './services/seed.js';
import { createTestContext, registerDevice, type TestContext } from './test/helpers.js';

const handles: DatabaseHandle[] = [];
async function freshDb(): Promise<DatabaseHandle> {
  const handle = await createPgliteDatabase();
  await handle.migrate();
  handles.push(handle);
  return handle;
}
afterEach(async () => {
  while (handles.length > 0) await handles.pop()!.close();
});

function demoClone(): Record<string, any> {
  return JSON.parse(JSON.stringify(buildDemoSeed())) as Record<string, any>;
}

async function countGames(handle: DatabaseHandle): Promise<number> {
  const [row] = await handle.db.select({ count: sql<number>`cast(count(*) as int)` }).from(games);
  return Number(row!.count);
}

async function expectSeedRejected(handle: DatabaseHandle, input: unknown, pattern: RegExp): Promise<void> {
  const before = await countGames(handle);
  await expect(seedGame(handle.db, defaultThemeRegistry, input)).rejects.toThrow(pattern);
  // A rejected seed must not leave a partial game behind.
  expect(await countGames(handle)).toBe(before);
}

describe('P0 seeding, migrations and schema invariants', () => {
  it('allows overlapping fences between unclaimed seats so nearby players can choose', async () => {
    const handle = await freshDb();
    const input = demoClone();
    input.players[1].fence = JSON.parse(JSON.stringify(input.players[0].fence));
    const result = await seedGame(handle.db, defaultThemeRegistry, input);
    expect(result.fenceIds).toHaveLength(3);
    expect(await countGames(handle)).toBe(1);
  });

  it('supports polygon fences and validates required fences per seat status', async () => {
    const handle = await freshDb();
    const input = demoClone();
    const c = input.players[0].fence.center;
    // Replace first player's circle fence with a polygon (unclosed ring is auto-closed).
    input.players[0].fence = {
      type: 'polygon',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [c.lng - 0.0005, c.lat - 0.0005],
            [c.lng + 0.0005, c.lat - 0.0005],
            [c.lng + 0.0005, c.lat + 0.0005],
            [c.lng - 0.0005, c.lat + 0.0005],
          ],
        ],
      },
    };
    // Second player active without a fence is allowed.
    input.players[1].status = 'active';
    delete input.players[1].fence;
    const result = await seedGame(handle.db, defaultThemeRegistry, input);
    expect(result.gameId).toBeTruthy();

    const fences = await handle.db.select().from(claimFences).where(eq(claimFences.gameId, result.gameId));
    expect(fences).toHaveLength(2);
    const polygonFence = fences.find((f) => f.playerId === result.players[0]!.id)!;
    expect(polygonFence.kind).toBe('polygon');
    expect(polygonFence.geometry.coordinates[0]![0]).toEqual(polygonFence.geometry.coordinates[0]!.at(-1));

    const activeWithFence = demoClone();
    activeWithFence.players[0].status = 'active';
    await expectSeedRejected(handle, activeWithFence, /must not define a claim fence/);

    const missingFence = demoClone();
    delete missingFence.players[0].fence;
    await expectSeedRejected(handle, missingFence, /must define a claim fence/);
  });

  it('persists initial player territory polygons and rejects invalid geometry', async () => {
    const handle = await freshDb();
    const input = demoClone();
    // Unclosed ring is normalized and persisted on the player.
    const ring = input.players[0].territory.coordinates[0];
    ring.pop();
    const result = await seedGame(handle.db, defaultThemeRegistry, input);
    const rows = await handle.db.execute(
      sql`select territory from players where id = ${result.players[0]!.id}`,
    ).then((r) => r.rows as Array<{ territory: { type: string; coordinates: number[][][] } }>);
    const territory = rows[0]!.territory;
    expect(territory.type).toBe('Polygon');
    expect(territory.coordinates[0]![0]).toEqual(territory.coordinates[0]!.at(-1));

    const bad = demoClone();
    bad.players[0].territory = { type: 'Point', coordinates: [121.47, 31.23] };
    await expectSeedRejected(handle, bad, /invalid territory/);
  });

  it('validates theme attributes without silent clamping and rejects unknown keys/types', async () => {
    const handle = await freshDb();

    const unknownKey = demoClone();
    unknownKey.players[0].attributes = { experience: 10, mana: 5 };
    await expectSeedRejected(handle, unknownKey, /unknown player attribute "mana"/);

    const outOfRange = demoClone();
    outOfRange.units[0].attributes = { troops: 3200, loyalty: 101, valor: 80 };
    await expectSeedRejected(handle, outOfRange, /must be <= 100/);

    const fractional = demoClone();
    fractional.players[0].attributes = { experience: 10.5, prestige: 0 };
    await expectSeedRejected(handle, fractional, /must be an integer/);

    const negative = demoClone();
    negative.cities[0].attributes = { defense: 78, food: -1, order: 72 };
    await expectSeedRejected(handle, negative, /must be >= 0/);

    const wrongType = demoClone();
    wrongType.units[0].type = 'dragon';
    await expectSeedRejected(handle, wrongType, /unknown type "dragon"/);

    const wrongRarity = demoClone();
    wrongRarity.items[0].rarity = 'mythic';
    await expectSeedRejected(handle, wrongRarity, /unknown rarity "mythic"/);

    const missingThemeVersion = demoClone();
    missingThemeVersion.themeVersion = '9.9.9';
    await expectSeedRejected(handle, missingThemeVersion, /not registered/);

    const unknownRef = demoClone();
    unknownRef.units[0].locationCityKey = 'nowhere';
    await expectSeedRejected(handle, unknownRef, /unknown locationCityKey/);

    const badUnitLocation = demoClone();
    badUnitLocation.units[0] = { ...badUnitLocation.units[0], lat: 31.2, lng: 121.4 };
    await expectSeedRejected(handle, badUnitLocation, /cannot have both locationCityKey and lat\/lng/);
  });

  it('fills missing attributes with theme defaults and validates numeric dictionaries', async () => {
    const handle = await freshDb();
    const input = demoClone();
    input.players[0].attributes = { experience: 5 }; // prestige defaults to 0
    const result = await seedGame(handle.db, defaultThemeRegistry, input);
    const zombieInput = JSON.parse(JSON.stringify(buildDemoSeed({ themeId: 'zombie-outbreak' })));
    zombieInput.players[0].attributes = { experience: 7 };
    const zombieResult = await seedGame(handle.db, defaultThemeRegistry, zombieInput);
    expect(result.themeId).toBe('three-kingdoms');
    expect(zombieResult.themeId).toBe('zombie-outbreak');

    const [playerRow] = await handle.db.execute(
      sql`select attributes from players where id = ${result.players[0]!.id}`,
    ).then((r) => r.rows as Array<{ attributes: Record<string, number> }>);
    expect(playerRow!.attributes).toEqual({ experience: 5, prestige: 0 });
    const [zombieRow] = await handle.db.execute(
      sql`select attributes from players where id = ${zombieResult.players[0]!.id}`,
    ).then((r) => r.rows as Array<{ attributes: Record<string, number> }>);
    expect(zombieRow!.attributes).toEqual({ experience: 7, reputation: 0 });
  });

  it('applies migrations idempotently and enforces append-only history in the database', async () => {
    const handle = await freshDb();
    await handle.migrate();
    await handle.migrate();
    const rows = await handle.db.execute(sql`select name from schema_migrations order by name`);
    expect(rows.rows.map((r) => (r as { name: string }).name)).toEqual([
      '0000_init.sql',
      '0001_history_immutable.sql',
      '0002_p1_turn_engine.sql',
      '0003_relax_claim_accuracy.sql',
      '0004_p2_model_provider.sql',
      '0005_player_territory.sql',
      '0006_item_owner_player.sql',
    ]);

    const input = demoClone();
    const seeded = await seedGame(handle.db, defaultThemeRegistry, input);
    const id = uuidv7();
    await handle.db.insert(historyEntries).values({
      id,
      gameId: seeded.gameId,
      turnNumber: 1,
      gameTime: '190-01-01',
      summary: 's',
      narrative: 'n',
      events: [],
      orderResults: [],
    });
    await expect(
      handle.db.update(historyEntries).set({ summary: 'changed' }).where(eq(historyEntries.id, id)),
    ).rejects.toThrow();
    await expect(
      handle.db.delete(historyEntries).where(eq(historyEntries.id, id)),
    ).rejects.toThrow();
    const [row] = await handle.db.select().from(historyEntries).where(eq(historyEntries.id, id));
    expect(row!.summary).toBe('s');
  });

  it('enforces database check constraints for unit location and item ownership', async () => {
    const handle = await freshDb();
    const seeded = await seedGame(handle.db, defaultThemeRegistry, demoClone());
    await expect(
      handle.db.execute(
        sql`insert into units (id, game_id, name, description, attributes, type, lat) values (${uuidv7()}, ${seeded.gameId}, 'bad', '', '{}'::jsonb, 'leader', 31.2)`,
      ),
    ).rejects.toThrow();
    await expect(
      handle.db.execute(
        sql`insert into items (id, game_id, name, description, attributes, rarity, quantity, owner_player_id) values (${uuidv7()}, ${seeded.gameId}, 'bad', '', '{}'::jsonb, 'common', 1, ${uuidv7()})`,
      ),
    ).rejects.toThrow();
  });

  it('rate limits device registration with 429 RATE_LIMITED and Retry-After', async () => {
    const ctx: TestContext = await createTestContext({
      configOverrides: {
        rateLimit: {
          enabled: true,
          windowSeconds: 60,
          claimPerDevice: 8,
          claimPerIp: 30,
          redeemPerDevice: 10,
          redeemPerIp: 30,
          registerDevicePerIp: 2,
          createSessionPerIp: 60,
          createPairingPerDevice: 15,
        },
      },
    });
    try {
      await registerDevice(ctx.app, ctx.gameId, 'a');
      await registerDevice(ctx.app, ctx.gameId, 'b');
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/devices',
        payload: { gameId: ctx.gameId, label: 'c' },
      });
      expect(res.statusCode).toBe(429);
      expect(res.json().code).toBe('RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await ctx.close();
    }
  });
});
