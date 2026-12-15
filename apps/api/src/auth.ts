import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { verifySessionToken, type SessionTokenPayload } from '@geo/core';
import {
  deviceBindings,
  devices,
  players,
  type AppDb,
  type DeviceBindingRow,
  type DeviceRow,
  type PlayerRow,
} from '@geo/db';
import type { AppConfig } from './config.js';
import { AppError } from './errors.js';

export interface AuthContext {
  device: DeviceRow;
  binding: DeviceBindingRow | null;
  player: PlayerRow | null;
  session: SessionTokenPayload;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

export interface AuthHooks {
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  requireBound: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function createAuthHooks(db: AppDb, config: AppConfig): AuthHooks {
  const authenticate = async (request: FastifyRequest): Promise<void> => {
    const header = request.headers.authorization;
    if (!header) throw new AppError('UNAUTHENTICATED', '缺少设备会话');
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!match) throw new AppError('UNAUTHENTICATED', '无效的会话凭证');
    const token = match[1]!.trim();

    const verified = verifySessionToken(token, config.sessionSecret);
    if (!verified.ok) {
      if (verified.reason === 'expired') {
        throw new AppError('SESSION_EXPIRED', '会话已过期，请重新交换会话');
      }
      throw new AppError('UNAUTHENTICATED', '无效的会话凭证');
    }
    const session = verified.payload;

    const params = (request.params ?? {}) as { gameId?: unknown };
    const routeGameId = typeof params.gameId === 'string' ? params.gameId : null;
    if (routeGameId && session.gid !== routeGameId) {
      throw new AppError('UNAUTHENTICATED', '会话与游戏不匹配');
    }

    const [device] = await db.select().from(devices).where(eq(devices.id, session.sub)).limit(1);
    if (!device || device.gameId !== session.gid || (routeGameId !== null && device.gameId !== routeGameId)) {
      throw new AppError('UNAUTHENTICATED', '设备不存在');
    }
    if (device.revokedAt) throw new AppError('DEVICE_REVOKED', '此设备已被撤销');

    const rows = await db
      .select({ binding: deviceBindings, player: players })
      .from(deviceBindings)
      .innerJoin(players, eq(players.id, deviceBindings.playerId))
      .where(and(eq(deviceBindings.deviceId, device.id), isNull(deviceBindings.revokedAt)))
      .limit(1);
    const row = rows[0];
    const binding = row?.binding ?? null;
    const player = row?.player ?? null;
    if (player && player.gameId !== device.gameId) {
      throw new AppError('INTERNAL_ERROR', '设备绑定数据不一致');
    }

    request.auth = { device, binding, player, session };
  };

  const requireBound = async (request: FastifyRequest): Promise<void> => {
    if (!request.auth?.binding || !request.auth.player) {
      throw new AppError('DEVICE_UNBOUND', '设备尚未绑定玩家，请先完成认领或输入配对码');
    }
  };

  return { authenticate, requireBound };
}
