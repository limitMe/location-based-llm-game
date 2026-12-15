import {
  GameConfigSchema,
  LatitudeSchema,
  LongitudeSchema,
  z,
  type GameConfig,
  type PolygonGeometry,
} from '@geo/contracts';
import {
  compileCircleFence,
  destinationPoint,
  isValidLatLng,
  normalizePolygonFence,
  uuidv7,
} from '@geo/core';
import {
  cities,
  claimFences,
  games,
  items,
  players,
  units,
  type AppDb,
} from '@geo/db';
import { normalizeThemeAttributes, type ThemeRegistry } from '@geo/themes';

const KeySchema = z
  .string()
  .min(1)
  .max(48)
  .regex(/^[A-Za-z0-9_-]+$/, 'key may only contain letters, digits, "_" and "-"');

const SeedCircleFenceSchema = z
  .object({
    type: z.literal('circle'),
    center: z.object({ lat: LatitudeSchema, lng: LongitudeSchema }),
    radiusMeters: z.number().positive().max(50_000),
  })
  .strict();

const SeedPolygonFenceSchema = z
  .object({
    type: z.literal('polygon'),
    geometry: z.unknown(),
  })
  .strict();

const SeedFenceSchema = z.discriminatedUnion('type', [SeedCircleFenceSchema, SeedPolygonFenceSchema]);

const SeedPlayerSchema = z
  .object({
    key: KeySchema,
    name: z.string().min(1).max(80),
    description: z.string().max(4000).default(''),
    rankLevel: z.number().int().min(0).max(100).default(1),
    rankTitle: z.string().max(60).default(''),
    avatarAssetId: z.string().max(200).nullable().default(null),
    status: z.enum(['unclaimed', 'active', 'disabled']).default('unclaimed'),
    attributes: z.record(z.string(), z.number().finite()).default({}),
    territory: z.unknown().nullable().optional(),
    fence: SeedFenceSchema.optional(),
  })
  .strict();

const SeedCitySchema = z
  .object({
    key: KeySchema,
    name: z.string().min(1).max(80),
    description: z.string().max(4000).default(''),
    isCapital: z.boolean().default(false),
    ownerKey: KeySchema.nullable().default(null),
    lat: LatitudeSchema,
    lng: LongitudeSchema,
    attributes: z.record(z.string(), z.number().finite()).default({}),
  })
  .strict();

const SeedUnitSchema = z
  .object({
    key: KeySchema,
    name: z.string().min(1).max(80),
    description: z.string().max(4000).default(''),
    type: z.string().min(1),
    controllerKey: KeySchema.nullable().default(null),
    locationCityKey: KeySchema.nullable().default(null),
    lat: LatitudeSchema.nullable().optional(),
    lng: LongitudeSchema.nullable().optional(),
    attributes: z.record(z.string(), z.number().finite()).default({}),
  })
  .strict();

const SeedItemSchema = z
  .object({
    key: KeySchema,
    name: z.string().min(1).max(80),
    description: z.string().max(4000).default(''),
    rarity: z.string().min(1),
    quantity: z.number().int().min(0),
    /** Owning player key; null means unaligned. */
    ownerKey: KeySchema.nullable().default(null),
    attributes: z.record(z.string(), z.number().finite()).default({}),
  })
  .strict();

const SeedConfigSchema = z
  .object({
    startAt: z.string().min(1),
    turnStep: z.object({
      amount: z.number().int().positive(),
      unit: z.enum(['days', 'months']),
    }),
    realTurnCapSeconds: z.number().int().positive().default(86_400),
    maxOrderChars: z.number().int().positive().max(4000).default(600),
    maxRepairAttempts: z.number().int().min(0).max(5).default(1),
    maxHistoryFull: z.number().int().min(1).max(50).default(10),
    claimMaxAccuracyMeters: z.number().positive().max(1000).default(1000),
    claimMaxAgeSeconds: z.number().int().positive().max(300).default(30),
    modelProfileId: z.string().max(100).nullable().default(null),
    houseRules: z.string().max(4000).default(''),
  })
  .strict();

export const SeedGameSchema = z
  .object({
    title: z.string().min(1).max(120),
    themeId: z.string().min(1),
    themeVersion: z.string().min(1).optional(),
    config: SeedConfigSchema,
    currentState: z
      .object({
        narrative: z.string().max(8000).default(''),
        keyFacts: z.array(z.string().max(500)).max(50).default([]),
        openThreads: z.array(z.string().max(500)).max(50).default([]),
      })
      .strict()
      .optional(),
    players: z.array(SeedPlayerSchema).min(1).max(64),
    cities: z.array(SeedCitySchema).max(256).default([]),
    units: z.array(SeedUnitSchema).max(2048).default([]),
    items: z.array(SeedItemSchema).max(4096).default([]),
  })
  .strict();

export type SeedGameInput = z.infer<typeof SeedGameSchema>;
export type SeedGameDraft = z.input<typeof SeedGameSchema>;

export interface SeedResult {
  gameId: string;
  title: string;
  themeId: string;
  themeVersion: string;
  players: Array<{ id: string; key: string; name: string; status: string }>;
  cities: Array<{ id: string; key: string; name: string }>;
  units: Array<{ id: string; key: string; name: string }>;
  items: Array<{ id: string; key: string; name: string }>;
  fenceIds: string[];
}

function assertUniqueKeys(label: string, keys: string[]): void {
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) throw new Error(`Duplicate ${label} key "${key}"`);
    seen.add(key);
  }
}

/**
 * Create a complete game from a validated seed document: game row, player
 * seats, claim fences (overlaps allowed so nearby players can choose a seat),
 * cities, units and items.
 * Everything is inserted in one transaction; any validation error aborts
 * before touching the database.
 */
export async function seedGame(
  db: AppDb,
  themes: ThemeRegistry,
  rawInput: unknown,
  options: { now?: Date } = {},
): Promise<SeedResult> {
  const input = SeedGameSchema.parse(rawInput);
  const theme = themes.get(input.themeId, input.themeVersion);
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  // Increment the millisecond component per generated id so UUIDv7 ordering
  // follows seed order (players, cities, units, items) deterministically.
  let idCounter = 0;
  const nextId = () => uuidv7(nowMs + idCounter++);

  const start = theme.calendar.parse(input.config.startAt);
  const config: GameConfig = GameConfigSchema.parse(input.config);

  assertUniqueKeys('player', input.players.map((p) => p.key));
  assertUniqueKeys('city', input.cities.map((c) => c.key));
  assertUniqueKeys('unit', input.units.map((u) => u.key));
  assertUniqueKeys('item', input.items.map((i) => i.key));

  const gameId = nextId();

  // Players and fences ------------------------------------------------------
  const playerIdByKey = new Map<string, string>();
  const territoryByKey = new Map<string, PolygonGeometry | null>();
  for (const player of input.players) {
    playerIdByKey.set(player.key, nextId());
    let territory: PolygonGeometry | null = null;
    if (player.territory !== undefined && player.territory !== null) {
      try {
        territory = normalizePolygonFence(player.territory);
      } catch (error) {
        throw new Error(`Player "${player.key}" has invalid territory: ${(error as Error).message}`);
      }
    }
    territoryByKey.set(player.key, territory);
  }

  const playerRows = input.players.map((player) => {
    const attributes = normalizeThemeAttributes(theme, 'player', player.attributes);
    return {
      id: playerIdByKey.get(player.key)!,
      gameId,
      name: player.name,
      description: player.description,
      rankLevel: player.rankLevel,
      rankTitle: player.rankTitle,
      avatarAssetId: player.avatarAssetId,
      status: player.status,
      attributes,
      territory: territoryByKey.get(player.key) ?? null,
      createdTurn: 1,
      updatedTurn: 1,
      createdAt: now,
      updatedAt: now,
    };
  });

  interface FenceInsert {
    id: string;
    gameId: string;
    playerId: string;
    kind: 'circle' | 'polygon';
    centerLat: number | null;
    centerLng: number | null;
    radiusMeters: number | null;
    geometry: PolygonGeometry;
    createdAt: Date;
  }

  const fenceRows: FenceInsert[] = [];
  for (const player of input.players) {
    if (player.status === 'unclaimed' && !player.fence) {
      throw new Error(`Unclaimed player "${player.key}" must define a claim fence`);
    }
    if (player.status !== 'unclaimed' && player.fence) {
      throw new Error(`Player "${player.key}" is ${player.status} and must not define a claim fence`);
    }
    if (!player.fence) continue;

    if (player.fence.type === 'circle') {
      const { center, radiusMeters } = player.fence;
      const geometry = compileCircleFence(center, radiusMeters);
      fenceRows.push({
        id: nextId(),
        gameId,
        playerId: playerIdByKey.get(player.key)!,
        kind: 'circle',
        centerLat: center.lat,
        centerLng: center.lng,
        radiusMeters,
        geometry,
        createdAt: now,
      });
    } else {
      const geometry = normalizePolygonFence(player.fence.geometry);
      fenceRows.push({
        id: nextId(),
        gameId,
        playerId: playerIdByKey.get(player.key)!,
        kind: 'polygon',
        centerLat: null,
        centerLng: null,
        radiusMeters: null,
        geometry,
        createdAt: now,
      });
    }
  }

  // Cities ------------------------------------------------------------------
  const cityIdByKey = new Map<string, string>();
  for (const city of input.cities) cityIdByKey.set(city.key, nextId());

  const cityRows = input.cities.map((city) => {
    if (!isValidLatLng(city.lat, city.lng)) throw new Error(`City "${city.key}" has invalid coordinates`);
    let ownerPlayerId: string | null = null;
    if (city.ownerKey !== null) {
      ownerPlayerId = playerIdByKey.get(city.ownerKey) ?? null;
      if (!ownerPlayerId) throw new Error(`City "${city.key}" references unknown ownerKey "${city.ownerKey}"`);
    }
    return {
      id: cityIdByKey.get(city.key)!,
      gameId,
      name: city.name,
      description: city.description,
      attributes: normalizeThemeAttributes(theme, 'city', city.attributes),
      isCapital: city.isCapital,
      ownerPlayerId,
      lat: city.lat,
      lng: city.lng,
      createdTurn: 1,
      updatedTurn: 1,
      createdAt: now,
      updatedAt: now,
    };
  });

  // Units -------------------------------------------------------------------
  const unitIdByKey = new Map<string, string>();
  for (const unit of input.units) unitIdByKey.set(unit.key, nextId());
  const unitTypeIds = new Set(theme.manifest.unitTypes.map((entry) => entry.id));

  const unitRows = input.units.map((unit) => {
    if (!unitTypeIds.has(unit.type)) {
      throw new Error(`Unit "${unit.key}" has unknown type "${unit.type}" for theme ${theme.manifest.id}`);
    }
    let controllerPlayerId: string | null = null;
    if (unit.controllerKey !== null) {
      controllerPlayerId = playerIdByKey.get(unit.controllerKey) ?? null;
      if (!controllerPlayerId) {
        throw new Error(`Unit "${unit.key}" references unknown controllerKey "${unit.controllerKey}"`);
      }
    }
    let locationCityId: string | null = null;
    let lat: number | null = null;
    let lng: number | null = null;
    const hasCoords = unit.lat !== undefined && unit.lat !== null && unit.lng !== undefined && unit.lng !== null;
    const partialCoords =
      (unit.lat !== undefined && unit.lat !== null) !== (unit.lng !== undefined && unit.lng !== null);
    if (partialCoords) throw new Error(`Unit "${unit.key}" must provide both lat and lng or neither`);
    if (unit.locationCityKey !== null) {
      if (hasCoords) throw new Error(`Unit "${unit.key}" cannot have both locationCityKey and lat/lng`);
      locationCityId = cityIdByKey.get(unit.locationCityKey) ?? null;
      if (!locationCityId) {
        throw new Error(`Unit "${unit.key}" references unknown locationCityKey "${unit.locationCityKey}"`);
      }
    } else {
      if (!hasCoords) throw new Error(`Unit "${unit.key}" must specify a city location or lat/lng`);
      lat = unit.lat as number;
      lng = unit.lng as number;
      if (!isValidLatLng(lat, lng)) throw new Error(`Unit "${unit.key}" has invalid coordinates`);
    }
    return {
      id: unitIdByKey.get(unit.key)!,
      gameId,
      name: unit.name,
      description: unit.description,
      attributes: normalizeThemeAttributes(theme, 'unit', unit.attributes),
      type: unit.type,
      controllerPlayerId,
      locationCityId,
      lat,
      lng,
      createdTurn: 1,
      updatedTurn: 1,
      createdAt: now,
      updatedAt: now,
    };
  });

  // Items -------------------------------------------------------------------
  const itemRows = input.items.map((item) => {
    const rarityIds = new Set(theme.manifest.rarities.map((entry) => entry.id));
    if (!rarityIds.has(item.rarity)) {
      throw new Error(`Item "${item.key}" has unknown rarity "${item.rarity}" for theme ${theme.manifest.id}`);
    }
    let ownerPlayerId: string | null = null;
    if (item.ownerKey !== null) {
      ownerPlayerId = playerIdByKey.get(item.ownerKey) ?? null;
      if (!ownerPlayerId) {
        throw new Error(`Item "${item.key}" references unknown ownerKey "${item.ownerKey}"`);
      }
    }
    return {
      id: nextId(),
      gameId,
      name: item.name,
      description: item.description,
      attributes: normalizeThemeAttributes(theme, 'item', item.attributes),
      rarity: item.rarity,
      quantity: item.quantity,
      ownerPlayerId,
      createdTurn: 1,
      updatedTurn: 1,
      createdAt: now,
      updatedAt: now,
    };
  });

  // Insert everything atomically -------------------------------------------
  await db.transaction(async (tx) => {
    await tx.insert(games).values({
      id: gameId,
      title: input.title,
      themeId: theme.manifest.id,
      themeVersion: theme.manifest.version,
      gameTime: start.gameTime,
      turnNumber: 1,
      phase: 'frozen',
      stateVersion: 1,
      deadlineAt: null,
      config,
      currentState: {
        narrative: input.currentState?.narrative ?? '',
        keyFacts: input.currentState?.keyFacts ?? [],
        openThreads: input.currentState?.openThreads ?? [],
        updatedAtTurn: 0,
      },
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(players).values(playerRows);
    if (fenceRows.length > 0) {
      await tx.insert(claimFences).values(
        fenceRows.map((fence) => ({
          id: fence.id,
          gameId: fence.gameId,
          playerId: fence.playerId,
          kind: fence.kind,
          centerLat: fence.centerLat,
          centerLng: fence.centerLng,
          radiusMeters: fence.radiusMeters,
          geometry: fence.geometry,
          consumedAt: null,
          consumedByDeviceId: null,
          createdAt: fence.createdAt,
        })),
      );
    }
    if (cityRows.length > 0) await tx.insert(cities).values(cityRows);
    if (unitRows.length > 0) await tx.insert(units).values(unitRows);
    if (itemRows.length > 0) await tx.insert(items).values(itemRows);
  });

  return {
    gameId,
    title: input.title,
    themeId: theme.manifest.id,
    themeVersion: theme.manifest.version,
    players: playerRows.map((row, index) => ({
      id: row.id,
      key: input.players[index]!.key,
      name: row.name,
      status: row.status,
    })),
    cities: cityRows.map((row, index) => ({ id: row.id, key: input.cities[index]!.key, name: row.name })),
    units: unitRows.map((row, index) => ({ id: row.id, key: input.units[index]!.key, name: row.name })),
    items: itemRows.map((row, index) => ({ id: row.id, key: input.items[index]!.key, name: row.name })),
    fenceIds: fenceRows.map((fence) => fence.id),
  };
}

interface LocalPoint {
  x: number;
  y: number;
}

function clipLocalPolygon(
  polygon: LocalPoint[],
  normalX: number,
  normalY: number,
  limit: number,
): LocalPoint[] {
  const eps = 1e-9;
  const result: LocalPoint[] = [];
  for (let index = 0; index < polygon.length; index += 1) {
    const start = polygon[index]!;
    const end = polygon[(index + 1) % polygon.length]!;
    const startValue = normalX * start.x + normalY * start.y - limit;
    const endValue = normalX * end.x + normalY * end.y - limit;
    const startInside = startValue <= eps;
    const endInside = endValue <= eps;
    if (startInside && endInside) {
      result.push(end);
    } else if (startInside && !endInside) {
      const t = startValue / (startValue - endValue);
      result.push({
        x: start.x + (end.x - start.x) * t,
        y: start.y + (end.y - start.y) * t,
      });
    } else if (!startInside && endInside) {
      const t = startValue / (startValue - endValue);
      result.push(
        {
          x: start.x + (end.x - start.x) * t,
          y: start.y + (end.y - start.y) * t,
        },
        end,
      );
    }
  }
  return result;
}

/**
 * Build non-overlapping initial territory polygons for demo/scaffold seeds.
 * Each player receives the Voronoi cell of their anchor point clipped to a
 * local bounding square, so the cells partition the play area cleanly.
 */
export function buildInitialTerritories(
  center: { lat: number; lng: number },
  anchors: Array<{ key: string; lat: number; lng: number }>,
  options: { marginMeters?: number } = {},
): Map<string, PolygonGeometry> {
  const metersPerDegreeLat = 111_320;
  const metersPerDegreeLng =
    metersPerDegreeLat * Math.max(Math.cos((center.lat * Math.PI) / 180), 0.01);
  const local = anchors.map((anchor) => ({
    key: anchor.key,
    x: (anchor.lng - center.lng) * metersPerDegreeLng,
    y: (anchor.lat - center.lat) * metersPerDegreeLat,
  }));
  const maxDistance = local.reduce((max, point) => Math.max(max, Math.hypot(point.x, point.y)), 0);
  const halfExtent = maxDistance + (options.marginMeters ?? 520);
  const result = new Map<string, PolygonGeometry>();

  for (const anchor of local) {
    let polygon: LocalPoint[] = [
      { x: -halfExtent, y: -halfExtent },
      { x: halfExtent, y: -halfExtent },
      { x: halfExtent, y: halfExtent },
      { x: -halfExtent, y: halfExtent },
    ];
    for (const other of local) {
      if (other.key === anchor.key) continue;
      const normalX = other.x - anchor.x;
      const normalY = other.y - anchor.y;
      const limit =
        (other.x * other.x + other.y * other.y - anchor.x * anchor.x - anchor.y * anchor.y) / 2;
      polygon = clipLocalPolygon(polygon, normalX, normalY, limit);
      if (polygon.length < 3) break;
    }
    const ring: [number, number][] = [];
    const round = (value: number) => Number(value.toFixed(6));
    for (const point of polygon) {
      const lng = round(center.lng + point.x / metersPerDegreeLng);
      const lat = round(center.lat + point.y / metersPerDegreeLat);
      const previous = ring[ring.length - 1];
      if (previous && previous[0] === lng && previous[1] === lat) continue;
      ring.push([lng, lat]);
    }
    if (ring.length >= 3) {
      const first = ring[0]!;
      const last = ring[ring.length - 1]!;
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
      result.set(anchor.key, { type: 'Polygon', coordinates: [ring] });
    }
  }
  return result;
}

export interface DemoSeedOptions {
  themeId?: 'three-kingdoms' | 'zombie-outbreak';
  center?: { lat: number; lng: number };
}

/**
 * Demo game used for local development and smoke tests. Three seats with
 * small non-overlapping circular fences around `center` (defaults to
 * People's Square, Shanghai). Replace with your own init-game JSON for real play.
 */
export function buildDemoSeed(options: DemoSeedOptions = {}): SeedGameDraft {
  const themeId = options.themeId ?? 'three-kingdoms';
  const center = options.center ?? { lat: 31.2304, lng: 121.4737 };
  const fenceCenter = (bearing: number) => destinationPoint(center, 170, bearing);
  const at = (distance: number, bearing: number) => {
    const p = destinationPoint(center, distance, bearing);
    return { lat: Number(p.lat.toFixed(6)), lng: Number(p.lng.toFixed(6)) };
  };

  if (themeId === 'zombie-outbreak') {
    const c0 = fenceCenter(0);
    const c1 = fenceCenter(120);
    const c2 = fenceCenter(240);
    const schoolPos = at(420, 20);
    const hospitalPos = at(420, 140);
    const warehousePos = at(420, 250);
    const territories = buildInitialTerritories(center, [
      { key: 'chen', ...schoolPos },
      { key: 'lin', ...hospitalPos },
      { key: 'zhou', ...warehousePos },
    ]);
    return {
      title: '余烬据点 · 演示局',
      themeId: 'zombie-outbreak',
      themeVersion: '0.1.0',
      config: {
        startAt: '2026-01-01',
        turnStep: { amount: 7, unit: 'days' },
        realTurnCapSeconds: 86_400,
        maxOrderChars: 600,
        maxRepairAttempts: 1,
        maxHistoryFull: 10,
        claimMaxAccuracyMeters: 1000,
        claimMaxAgeSeconds: 30,
        modelProfileId: null,
        houseRules: '',
      },
      currentState: {
        narrative: '感染爆发后的第七天，城市只剩下零星的围墙与无线电噪声。三个据点各自清点着弹药与食物，谁先走出围墙，谁就可能失去一切。',
        keyFacts: ['港区广播塔仍在循环播放撤离编号', '城西仓库的卷帘门被人从里面焊死', '夜间感染者活动明显增多'],
        openThreads: ['市立医院的药品还能撑多久？', '广播塔的信号究竟是谁在发送？'],
      },
      players: [
        {
          key: 'chen',
          name: '陈队长',
          description: '退役消防员，带着一群街坊守住了第三中学。',
          rankLevel: 2,
          rankTitle: '临时营地',
          status: 'unclaimed',
          attributes: { experience: 80, reputation: 45 },
          territory: territories.get('chen') ?? null,
          fence: { type: 'circle', center: { lat: Number(c0.lat.toFixed(6)), lng: Number(c0.lng.toFixed(6)) }, radiusMeters: 55 },
        },
        {
          key: 'lin',
          name: '林医生',
          description: '市立医院急诊科医生，相信秩序比子弹更能让人活下去。',
          rankLevel: 1,
          rankTitle: '临时营地',
          status: 'unclaimed',
          attributes: { experience: 50, reputation: 60 },
          territory: territories.get('lin') ?? null,
          fence: { type: 'circle', center: { lat: Number(c1.lat.toFixed(6)), lng: Number(c1.lng.toFixed(6)) }, radiusMeters: 55 },
        },
        {
          key: 'zhou',
          name: '老周',
          description: '前物流司机，熟悉每一条能绕开感染区的巷子。',
          rankLevel: 2,
          rankTitle: '临时营地',
          status: 'unclaimed',
          attributes: { experience: 65, reputation: 35 },
          territory: territories.get('zhou') ?? null,
          fence: { type: 'circle', center: { lat: Number(c2.lat.toFixed(6)), lng: Number(c2.lng.toFixed(6)) }, radiusMeters: 55 },
        },
      ],
      cities: [
        {
          key: 'school',
          name: '第三中学',
          description: '围墙高、操场大，被改造成收容幸存者的主据点。',
          isCapital: true,
          ownerKey: 'chen',
          ...schoolPos,
          attributes: { defense: 62, ammo: 180, fuel: 60, food: 420, infectionRisk: 6 },
        },
        {
          key: 'hospital',
          name: '市立医院',
          description: '药房在地下二层，走廊里偶尔传来不属于病人的脚步声。',
          isCapital: false,
          ownerKey: 'lin',
          ...hospitalPos,
          attributes: { defense: 38, ammo: 40, fuel: 30, food: 150, infectionRisk: 22 },
        },
        {
          key: 'warehouse',
          name: '城西仓库',
          description: '卷帘门紧闭的物流仓库，里面的物资足够撑过整个冬天。',
          isCapital: false,
          ownerKey: 'zhou',
          ...warehousePos,
          attributes: { defense: 45, ammo: 90, fuel: 160, food: 260, infectionRisk: 12 },
        },
        {
          key: 'tower',
          name: '港区广播塔',
          description: '仍在间歇发射信号的中立设施，塔下聚集着不明身份的幸存者。',
          isCapital: false,
          ownerKey: null,
          ...at(430, 320),
          attributes: { defense: 25, ammo: 0, fuel: 20, food: 60, infectionRisk: 30 },
        },
      ],
      units: [
        {
          key: 'chen_leader',
          name: '消防志愿队',
          description: '由陈队长亲自带领的骨干，熟悉破拆与救援。',
          type: 'leader',
          controllerKey: 'chen',
          locationCityKey: 'school',
          attributes: { members: 14, morale: 78, ammo: 60 },
        },
        {
          key: 'chen_militia',
          name: '街坊民兵',
          description: '守在第三中学校门外的轮值队。',
          type: 'militia',
          controllerKey: 'chen',
          locationCityKey: 'school',
          attributes: { members: 22, morale: 62, ammo: 45 },
        },
        {
          key: 'lin_rescue',
          name: '急诊搜救组',
          description: '林医生带出的搜救小组，背着药箱而不是步枪。',
          type: 'rescue',
          controllerKey: 'lin',
          locationCityKey: 'hospital',
          attributes: { members: 9, morale: 70, ammo: 20 },
        },
        {
          key: 'zhou_engineer',
          name: '车队工程组',
          description: '在城外检修车辆与路障的机动小组。',
          type: 'engineer',
          controllerKey: 'zhou',
          ...at(700, 265),
          attributes: { members: 7, morale: 58, ammo: 35 },
        },
      ],
      items: [
        {
          key: 'school_food',
          name: '压缩口粮',
          description: '按人头定量配给的罐头与压缩饼干。',
          rarity: 'common',
          quantity: 16,
          ownerKey: 'chen',
          attributes: { potency: 55 },
        },
        {
          key: 'hospital_meds',
          name: '抗生素',
          description: '冷藏箱里仅剩的几盒广谱抗生素。',
          rarity: 'scarce',
          quantity: 4,
          ownerKey: 'lin',
          attributes: { potency: 85 },
        },
        {
          key: 'zhou_ammo',
          name: '步枪弹药',
          description: '封在铁皮箱里的军用规格子弹。',
          rarity: 'military',
          quantity: 6,
          ownerKey: 'zhou',
          attributes: { potency: 90 },
        },
      ],
    };
  }

  const c0 = fenceCenter(0);
  const c1 = fenceCenter(120);
  const c2 = fenceCenter(240);
  const xuchangPos = at(420, 20);
  const xuzhouPos = at(420, 140);
  const changshaPos = at(420, 250);
  const territories = buildInitialTerritories(center, [
    { key: 'cao', ...xuchangPos },
    { key: 'liu', ...xuzhouPos },
    { key: 'sun', ...changshaPos },
  ]);
  return {
    title: '三国割据 · 演示局',
    themeId: 'three-kingdoms',
    themeVersion: '0.1.0',
    config: {
      startAt: '190-01-01',
      turnStep: { amount: 3, unit: 'months' },
      realTurnCapSeconds: 86_400,
      maxOrderChars: 600,
      maxRepairAttempts: 1,
      maxHistoryFull: 10,
      claimMaxAccuracyMeters: 1000,
      claimMaxAgeSeconds: 30,
      modelProfileId: null,
      houseRules: '',
    },
    currentState: {
      narrative: '初平元年春，董卓乱政，关东群雄各怀心思。许昌、徐州、长沙三地都在观望，谁先落子，天下便往哪边倾斜。',
      keyFacts: ['传国玉玺流落洛阳，暂无归属', '关东诸侯名义上仍共讨董卓', '青州流民南下，徐州粮价见涨'],
      openThreads: ['洛阳宫室焦土之上，玉玺究竟在谁手中？', '袁绍与公孙瓒的盟约还能维持多久？'],
    },
    players: [
      {
        key: 'cao',
        name: '曹操',
        description: '治世之能臣，乱世之奸雄。据许昌，奉天子以令不臣。',
        rankLevel: 3,
        rankTitle: '奋武将军',
        status: 'unclaimed',
        attributes: { experience: 120, prestige: 80 },
        territory: territories.get('cao') ?? null,
        fence: { type: 'circle', center: { lat: Number(c0.lat.toFixed(6)), lng: Number(c0.lng.toFixed(6)) }, radiusMeters: 55 },
      },
      {
        key: 'liu',
        name: '刘备',
        description: '中山靖王之后，寄居徐州，仁德之名闻于乡里。',
        rankLevel: 2,
        rankTitle: '别部司马',
        status: 'unclaimed',
        attributes: { experience: 60, prestige: 55 },
        territory: territories.get('liu') ?? null,
        fence: { type: 'circle', center: { lat: Number(c1.lat.toFixed(6)), lng: Number(c1.lng.toFixed(6)) }, radiusMeters: 55 },
      },
      {
        key: 'sun',
        name: '孙坚',
        description: '江东猛虎，屯兵长沙，锐意北伐。',
        rankLevel: 3,
        rankTitle: '破虏将军',
        status: 'unclaimed',
        attributes: { experience: 90, prestige: 70 },
        territory: territories.get('sun') ?? null,
        fence: { type: 'circle', center: { lat: Number(c2.lat.toFixed(6)), lng: Number(c2.lng.toFixed(6)) }, radiusMeters: 55 },
      },
    ],
    cities: [
      {
        key: 'xuchang',
        name: '许昌',
        description: '颍川重镇，城高池深，曹操在此屯田养兵。',
        isCapital: true,
        ownerKey: 'cao',
        ...xuchangPos,
        attributes: { defense: 78, food: 900, order: 72 },
      },
      {
        key: 'xuzhou',
        name: '徐州',
        description: '富庶之地，刘备初领州事，人心未定。',
        isCapital: false,
        ownerKey: 'liu',
        ...xuzhouPos,
        attributes: { defense: 52, food: 650, order: 66 },
      },
      {
        key: 'changsha',
        name: '长沙',
        description: '荆南重镇，孙坚在此厉兵秣马。',
        isCapital: false,
        ownerKey: 'sun',
        ...changshaPos,
        attributes: { defense: 60, food: 700, order: 64 },
      },
      {
        key: 'luoyang',
        name: '洛阳',
        description: '旧都残破，宫室焚毁，传国玉玺据传流落于此。',
        isCapital: false,
        ownerKey: null,
        ...at(430, 320),
        attributes: { defense: 30, food: 120, order: 25 },
      },
    ],
    units: [
      {
        key: 'cao_xiahoudun',
        name: '夏侯惇部',
        description: '曹操麾下精锐，屯驻许昌。',
        type: 'leader',
        controllerKey: 'cao',
        locationCityKey: 'xuchang',
        attributes: { troops: 3200, loyalty: 92, valor: 86 },
      },
      {
        key: 'cao_qingzhou',
        name: '青州兵',
        description: '收编自青州的步兵，守备许昌四门。',
        type: 'infantry',
        controllerKey: 'cao',
        locationCityKey: 'xuchang',
        attributes: { troops: 2400, loyalty: 74, valor: 62 },
      },
      {
        key: 'liu_guanyu',
        name: '关羽部',
        description: '刘备义弟所领精锐，暂驻徐州。',
        type: 'leader',
        controllerKey: 'liu',
        locationCityKey: 'xuzhou',
        attributes: { troops: 1800, loyalty: 98, valor: 97 },
      },
      {
        key: 'liu_archers',
        name: '徐州弓手',
        description: '在城外三十里游弋的弓兵队。',
        type: 'archer',
        controllerKey: 'liu',
        ...at(700, 150),
        attributes: { troops: 900, loyalty: 70, valor: 58 },
      },
      {
        key: 'sun_chengpu',
        name: '程普部',
        description: '孙坚麾下老将，镇守长沙。',
        type: 'leader',
        controllerKey: 'sun',
        locationCityKey: 'changsha',
        attributes: { troops: 2100, loyalty: 88, valor: 80 },
      },
    ],
    items: [
      {
        key: 'xuchang_food',
        name: '粮草',
        description: '囤于许昌粮仓的粟米与草料。',
        rarity: 'common',
        quantity: 800,
        ownerKey: 'cao',
        attributes: { quality: 60 },
      },
      {
        key: 'imperial_seal',
        name: '传国玉玺',
        description: '据说随宫火失踪的汉室至宝，得之可正名分。',
        rarity: 'legendary',
        quantity: 1,
        ownerKey: null,
        attributes: { quality: 95 },
      },
      {
        key: 'liu_bows',
        name: '精制角弓',
        description: '徐州工匠所制，可装备弓手队。',
        rarity: 'fine',
        quantity: 40,
        ownerKey: 'liu',
        attributes: { quality: 75 },
      },
    ],
  };
}
