import { and, eq, isNull } from 'drizzle-orm';
import type { LocationSample, PlayerDTO } from '@geo/contracts';
import {
  derivePairingCode,
  hashPairingCode,
  constantTimeEqual,
  createSessionToken,
  isValidLatLng,
  normalizePairingCode,
  pointInFence,
  randomToken,
  sha256Hex,
  uuidv7,
} from '@geo/core';
import {
  claimFences,
  deviceBindings,
  devices,
  games,
  pairingCodes,
  players,
  type AppDb,
  type DeviceBindingRow,
  type DeviceRow,
  type GameRow,
  type PlayerRow,
} from '@geo/db';
import type { AppConfig } from '../config.js';
import { buildProblem, AppError } from '../errors.js';
import type { Tx, WorkOutcome } from '../idempotency.js';
import { toPlayerDTO } from '../serializers.js';

type Executor = AppDb | Tx;

function asDb(executor: Executor): AppDb {
  return executor as AppDb;
}

interface BindingWithPlayer {
  binding: DeviceBindingRow;
  player: PlayerRow;
}

async function findActiveBinding(executor: Executor, deviceId: string): Promise<BindingWithPlayer | null> {
  const rows = await asDb(executor)
    .select({ binding: deviceBindings, player: players })
    .from(deviceBindings)
    .innerJoin(players, eq(players.id, deviceBindings.playerId))
    .where(and(eq(deviceBindings.deviceId, deviceId), isNull(deviceBindings.revokedAt)))
    .limit(1);
  return rows[0] ?? null;
}

async function requireActiveDevice(tx: Tx, deviceId: string, gameId: string): Promise<DeviceRow> {
  const [device] = await tx
    .select()
    .from(devices)
    .where(and(eq(devices.id, deviceId), eq(devices.gameId, gameId)))
    .limit(1);
  if (!device) throw new AppError('UNAUTHENTICATED', '设备凭证无效');
  if (device.revokedAt) throw new AppError('DEVICE_REVOKED');
  return device;
}

// ---------------------------------------------------------------------------
// Device registration & sessions
// ---------------------------------------------------------------------------

export async function registerDevice(
  db: AppDb,
  input: { gameId: string; label: string },
): Promise<{ deviceId: string; gameId: string; deviceCredential: string; registeredAt: string }> {
  const [game] = await db
    .select({ id: games.id })
    .from(games)
    .where(eq(games.id, input.gameId))
    .limit(1);
  if (!game) throw new AppError('GAME_NOT_FOUND');

  const now = new Date();
  const deviceId = uuidv7(now.getTime());
  const deviceCredential = randomToken(32);
  const credentialHash = sha256Hex(deviceCredential);

  await db.insert(devices).values({
    id: deviceId,
    gameId: input.gameId,
    label: input.label,
    credentialHash,
    registeredAt: now,
    lastSeenAt: null,
    revokedAt: null,
  });

  return {
    deviceId,
    gameId: input.gameId,
    deviceCredential,
    registeredAt: now.toISOString(),
  };
}

export async function createSession(
  db: AppDb,
  config: AppConfig,
  input: { gameId: string; deviceId: string; deviceCredential: string },
): Promise<{
  token: string;
  expiresAt: string;
  serverTime: string;
  device: { id: string; gameId: string; label: string };
  player: PlayerDTO | null;
  stateVersion: number | null;
}> {
  const [device] = await db
    .select()
    .from(devices)
    .where(and(eq(devices.id, input.deviceId), eq(devices.gameId, input.gameId)))
    .limit(1);
  if (!device) throw new AppError('UNAUTHENTICATED', '设备凭证无效');

  const candidateHash = sha256Hex(input.deviceCredential);
  if (!constantTimeEqual(candidateHash, device.credentialHash)) {
    throw new AppError('UNAUTHENTICATED', '设备凭证无效');
  }
  if (device.revokedAt) throw new AppError('DEVICE_REVOKED');

  const now = new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const expSec = nowSec + config.sessionTtlSeconds;
  const token = createSessionToken(
    { sub: device.id, gid: device.gameId, iat: nowSec, exp: expSec },
    config.sessionSecret,
  );

  const binding = await findActiveBinding(db, device.id);
  let stateVersion: number | null = null;
  if (binding) {
    const [game] = await db
      .select({ stateVersion: games.stateVersion })
      .from(games)
      .where(eq(games.id, device.gameId))
      .limit(1);
    stateVersion = game?.stateVersion ?? null;
  }

  await db.update(devices).set({ lastSeenAt: now }).where(eq(devices.id, device.id));

  return {
    token,
    expiresAt: new Date(expSec * 1000).toISOString(),
    serverTime: now.toISOString(),
    device: { id: device.id, gameId: device.gameId, label: device.label },
    player: binding ? toPlayerDTO(binding.player) : null,
    stateVersion,
  };
}

// ---------------------------------------------------------------------------
// Geofence claim (runs inside a game-locked transaction)
// ---------------------------------------------------------------------------

function claimUnavailable(): WorkOutcome {
  return {
    status: 409,
    body: buildProblem('CLAIM_UNAVAILABLE', {
      detail: '当前无法通过定位认领。请到达指定地点并在开阔处重试；如果已有可信设备，请使用配对码。',
    }),
  };
}

function isUsableClaimLocation(game: GameRow, location: LocationSample, now: Date): boolean {
  if (!isValidLatLng(location.lat, location.lng)) return false;
  const capturedMs = new Date(location.capturedAt).getTime();
  if (!Number.isFinite(capturedMs)) return false;
  const ageMs = now.getTime() - capturedMs;
  if (location.accuracy > game.config.claimMaxAccuracyMeters) return false;
  if (ageMs > game.config.claimMaxAgeSeconds * 1000) return false;
  if (ageMs < -5000) return false;
  return true;
}

export async function findClaimCandidatesInTx(
  tx: Tx,
  game: GameRow,
  params: { deviceId: string; location?: LocationSample | null; now: Date },
): Promise<WorkOutcome> {
  const { deviceId, location, now } = params;
  await requireActiveDevice(tx, deviceId, game.id);
  const unavailable = claimUnavailable();
  if (!location || !isUsableClaimLocation(game, location, now)) return unavailable;

  const rows = await tx
    .select({ player: players, fence: claimFences })
    .from(claimFences)
    .innerJoin(players, eq(players.id, claimFences.playerId))
    .where(
      and(
        eq(claimFences.gameId, game.id),
        isNull(claimFences.consumedAt),
        eq(players.status, 'unclaimed'),
      ),
    )
    .orderBy(claimFences.id);
  return {
    status: 200,
    body: {
      candidates: rows
        .filter((row) => pointInFence(location.lat, location.lng, row.fence.geometry))
        .map((row) => toPlayerDTO(row.player)),
      serverTime: now.toISOString(),
    },
  };
}

export async function claimSeatInTx(
  tx: Tx,
  game: GameRow,
  params: { deviceId: string; location?: LocationSample | null; playerId?: string; now: Date },
): Promise<WorkOutcome> {
  const { deviceId, location, playerId, now } = params;
  await requireActiveDevice(tx, deviceId, game.id);

  // Already-bound devices are recognized regardless of location or original fence.
  const existing = await findActiveBinding(tx, deviceId);
  if (existing) {
    if (existing.player.gameId !== game.id) throw new AppError('INTERNAL_ERROR');
    return {
      status: 200,
      body: {
        bound: true,
        player: toPlayerDTO(existing.player),
        stateVersion: game.stateVersion,
        serverTime: now.toISOString(),
      },
    };
  }

  const unavailable = claimUnavailable();
  if (!location || !isUsableClaimLocation(game, location, now)) return unavailable;

  const fences = await tx
    .select()
    .from(claimFences)
    .where(and(eq(claimFences.gameId, game.id), isNull(claimFences.consumedAt)))
    .orderBy(claimFences.id)
    .for('update');

  const matchingFences = fences.filter((candidate) =>
    pointInFence(location.lat, location.lng, candidate.geometry),
  );
  const fence = playerId
    ? matchingFences.find((candidate) => candidate.playerId === playerId)
    : matchingFences[0];
  if (!fence) return unavailable;

  // Activate the seat only if it is still unclaimed.
  const [activated] = await tx
    .update(players)
    .set({ status: 'active', updatedAt: now, updatedTurn: game.turnNumber })
    .where(
      and(
        eq(players.id, fence.playerId),
        eq(players.gameId, game.id),
        eq(players.status, 'unclaimed'),
      ),
    )
    .returning();
  if (!activated) return unavailable;

  const [consumed] = await tx
    .update(claimFences)
    .set({ consumedAt: now, consumedByDeviceId: deviceId })
    .where(and(eq(claimFences.id, fence.id), isNull(claimFences.consumedAt)))
    .returning({ id: claimFences.id });
  if (!consumed) {
    // Game row lock should make this unreachable; roll back rather than half-claim.
    throw new AppError('INTERNAL_ERROR', '围栏状态发生并发冲突');
  }

  await tx.insert(deviceBindings).values({
    id: uuidv7(now.getTime()),
    gameId: game.id,
    deviceId,
    playerId: activated.id,
    boundVia: 'claim',
    pairingCodeId: null,
    boundAt: now,
    revokedAt: null,
    createdAt: now,
  });

  const [updatedGame] = await tx
    .update(games)
    .set({ stateVersion: game.stateVersion + 1, updatedAt: now })
    .where(eq(games.id, game.id))
    .returning({ stateVersion: games.stateVersion });
  const stateVersion = updatedGame!.stateVersion;

  return {
    status: 200,
    body: {
      bound: true,
      player: toPlayerDTO(activated),
      stateVersion,
      serverTime: now.toISOString(),
    },
    effects: [
      {
        type: 'event',
        gameId: game.id,
        event: {
          type: 'player.joined',
          stateVersion,
          playerId: activated.id,
          playerName: activated.name,
          via: 'claim',
        },
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Trusted device pairing
// ---------------------------------------------------------------------------

interface StoredPairingBody {
  pairingId: string;
  expiresAt: string;
  ttlSeconds: number;
}

export function hydratePairingResponse(
  config: AppConfig,
  storedBody: unknown,
): { code: string; expiresAt: string; ttlSeconds: number } {
  const stored = storedBody as StoredPairingBody;
  return {
    code: derivePairingCode(config.pairingSecret, stored.pairingId),
    expiresAt: stored.expiresAt,
    ttlSeconds: stored.ttlSeconds,
  };
}

export async function issuePairingInTx(
  tx: Tx,
  config: AppConfig,
  params: { gameId: string; playerId: string; deviceId: string; ttlSeconds: number; now: Date },
): Promise<WorkOutcome> {
  const { gameId, playerId, deviceId, ttlSeconds, now } = params;
  await requireActiveDevice(tx, deviceId, gameId);
  const actor = await findActiveBinding(tx, deviceId);
  if (!actor || actor.player.gameId !== gameId || actor.player.id !== playerId) {
    throw new AppError('DEVICE_UNBOUND');
  }

  const pairingId = uuidv7(now.getTime());
  const code = derivePairingCode(config.pairingSecret, pairingId);
  const codeHash = hashPairingCode(config.pairingSecret, code);
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

  await tx.insert(pairingCodes).values({
    id: pairingId,
    gameId,
    playerId,
    createdByDeviceId: deviceId,
    codeHash,
    expiresAt,
    consumedAt: null,
    consumedByDeviceId: null,
    createdAt: now,
  });

  // Plaintext code is returned once; only the keyed hash and id are persisted.
  return {
    status: 201,
    body: { code, expiresAt: expiresAt.toISOString(), ttlSeconds },
    storedBody: { pairingId, expiresAt: expiresAt.toISOString(), ttlSeconds } satisfies StoredPairingBody,
  };
}

export async function redeemPairingInTx(
  tx: Tx,
  config: AppConfig,
  params: { game: GameRow; deviceId: string; rawCode: string; now: Date },
): Promise<WorkOutcome> {
  const { game, deviceId, rawCode, now } = params;
  const invalid: WorkOutcome = {
    status: 400,
    body: buildProblem('PAIRING_CODE_INVALID', {
      detail: '配对码无效、已过期或已被使用。',
    }),
  };

  const device = await requireActiveDevice(tx, deviceId, game.id);
  const normalized = normalizePairingCode(rawCode);
  if (!normalized) return invalid;

  const codeHash = hashPairingCode(config.pairingSecret, normalized);
  const [pairing] = await tx
    .select()
    .from(pairingCodes)
    .where(and(eq(pairingCodes.codeHash, codeHash), eq(pairingCodes.gameId, game.id)))
    .limit(1);
  if (!pairing) return invalid;
  if (pairing.consumedAt !== null || pairing.expiresAt.getTime() <= now.getTime()) return invalid;

  // The issuing device must still be trusted and bound to the same player.
  const [issuer] = await tx
    .select({ device: devices, binding: deviceBindings })
    .from(devices)
    .innerJoin(deviceBindings, eq(deviceBindings.deviceId, devices.id))
    .where(eq(devices.id, pairing.createdByDeviceId))
    .limit(1);
  if (
    !issuer ||
    issuer.device.revokedAt !== null ||
    issuer.binding.revokedAt !== null ||
    issuer.binding.playerId !== pairing.playerId
  ) {
    return invalid;
  }

  const [player] = await tx
    .select()
    .from(players)
    .where(and(eq(players.id, pairing.playerId), eq(players.gameId, game.id)))
    .limit(1);
  if (!player || player.status !== 'active') return invalid;

  const existing = await findActiveBinding(tx, deviceId);
  if (existing) {
    if (existing.binding.playerId !== pairing.playerId) {
      return {
        status: 409,
        body: buildProblem('DEVICE_ALREADY_BOUND', { detail: '此设备已绑定到其他玩家。' }),
      };
    }
    // Same player already bound: consume the code and return success without a new binding.
    await tx
      .update(pairingCodes)
      .set({ consumedAt: now, consumedByDeviceId: deviceId })
      .where(and(eq(pairingCodes.id, pairing.id), isNull(pairingCodes.consumedAt)));
    return {
      status: 200,
      body: {
        bound: true,
        player: toPlayerDTO(existing.player),
        deviceId,
        stateVersion: game.stateVersion,
        serverTime: now.toISOString(),
      },
    };
  }

  const [consumedCode] = await tx
    .update(pairingCodes)
    .set({ consumedAt: now, consumedByDeviceId: deviceId })
    .where(and(eq(pairingCodes.id, pairing.id), isNull(pairingCodes.consumedAt)))
    .returning({ id: pairingCodes.id });
  if (!consumedCode) return invalid;

  await tx.insert(deviceBindings).values({
    id: uuidv7(now.getTime()),
    gameId: game.id,
    deviceId,
    playerId: player.id,
    boundVia: 'pairing',
    pairingCodeId: pairing.id,
    boundAt: now,
    revokedAt: null,
    createdAt: now,
  });

  const [updatedGame] = await tx
    .update(games)
    .set({ stateVersion: game.stateVersion + 1, updatedAt: now })
    .where(eq(games.id, game.id))
    .returning({ stateVersion: games.stateVersion });
  const stateVersion = updatedGame!.stateVersion;

  return {
    status: 200,
    body: {
      bound: true,
      player: toPlayerDTO(player),
      deviceId,
      stateVersion,
      serverTime: now.toISOString(),
    },
    effects: [
      {
        type: 'event',
        gameId: game.id,
        event: {
          type: 'device.paired',
          stateVersion,
          playerId: player.id,
          deviceId,
          deviceLabel: device.label,
          via: 'pairing',
        },
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Trusted device revocation
// ---------------------------------------------------------------------------

export async function revokeDevice(
  db: AppDb,
  params: { gameId: string; actorDeviceId: string; playerId: string; targetDeviceId: string; now?: Date },
): Promise<WorkOutcome> {
  const now = params.now ?? new Date();
  return db.transaction(async (tx) => {
    const [game] = await tx
      .select()
      .from(games)
      .where(eq(games.id, params.gameId))
      .for('update');
    if (!game) throw new AppError('GAME_NOT_FOUND');

    const [actor] = await tx
      .select({ device: devices, binding: deviceBindings })
      .from(devices)
      .innerJoin(deviceBindings, eq(deviceBindings.deviceId, devices.id))
      .where(eq(devices.id, params.actorDeviceId))
      .limit(1);
    if (!actor || actor.device.revokedAt !== null) throw new AppError('DEVICE_REVOKED');
    if (
      actor.binding.revokedAt !== null ||
      actor.binding.gameId !== params.gameId ||
      actor.binding.playerId !== params.playerId
    ) {
      throw new AppError('DEVICE_UNBOUND');
    }

    const [target] = await tx
      .select({ device: devices, binding: deviceBindings })
      .from(deviceBindings)
      .innerJoin(devices, eq(devices.id, deviceBindings.deviceId))
      .where(
        and(
          eq(deviceBindings.deviceId, params.targetDeviceId),
          eq(deviceBindings.gameId, params.gameId),
          eq(deviceBindings.playerId, params.playerId),
          isNull(deviceBindings.revokedAt),
          isNull(devices.revokedAt),
        ),
      )
      .limit(1);
    if (!target) throw new AppError('DEVICE_NOT_FOUND', '该设备不存在或已被撤销');

    const activeBindings = await tx
      .select({ id: deviceBindings.id })
      .from(deviceBindings)
      .innerJoin(devices, eq(devices.id, deviceBindings.deviceId))
      .where(
        and(
          eq(deviceBindings.gameId, params.gameId),
          eq(deviceBindings.playerId, params.playerId),
          isNull(deviceBindings.revokedAt),
          isNull(devices.revokedAt),
        ),
      );
    if (activeBindings.length <= 1) {
      throw new AppError('LAST_DEVICE', '不能撤销最后一台可信设备。请先添加新的可信设备。');
    }

    await tx.update(devices).set({ revokedAt: now }).where(eq(devices.id, params.targetDeviceId));
    await tx
      .update(deviceBindings)
      .set({ revokedAt: now })
      .where(eq(deviceBindings.id, target.binding.id));

    const [updatedGame] = await tx
      .update(games)
      .set({ stateVersion: game.stateVersion + 1, updatedAt: now })
      .where(eq(games.id, params.gameId))
      .returning({ stateVersion: games.stateVersion });
    const stateVersion = updatedGame!.stateVersion;

    return {
      status: 200,
      body: {
        revokedDeviceId: params.targetDeviceId,
        stateVersion,
        serverTime: now.toISOString(),
      },
      effects: [
        {
          type: 'event',
          gameId: params.gameId,
          event: {
            type: 'device.revoked',
            stateVersion,
            playerId: params.playerId,
            deviceId: params.targetDeviceId,
          },
        },
        { type: 'close-device-connections', gameId: params.gameId, deviceId: params.targetDeviceId },
      ],
    };
  });
}
