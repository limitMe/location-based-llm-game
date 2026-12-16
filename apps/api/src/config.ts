import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface RateLimitConfig {
  enabled: boolean;
  windowSeconds: number;
  claimPerDevice: number;
  claimPerIp: number;
  redeemPerDevice: number;
  redeemPerIp: number;
  registerDevicePerIp: number;
  createSessionPerIp: number;
  createPairingPerDevice: number;
}

export interface AppConfig {
  host: string;
  port: number;
  databaseUrl?: string;
  pgliteDataDir?: string;
  sessionSecret: string;
  pairingSecret: string;
  sessionTtlSeconds: number;
  pairingTtlSecondsDefault: number;
  pairingMaxTtlSeconds: number;
  idempotencyTtlSeconds: number;
  webOrigin?: string;
  sseHeartbeatMs: number;
  outboxPollMs: number;
  inlineWorker?: boolean;
  logLevel: string;
  logger: boolean;
  rateLimit: RateLimitConfig;
}

function intEnv(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer`);
  }
  return parsed;
}

export function loadEnvFile(path = '.env'): void {
  // Load cwd .env first, then the repository root .env (apps/api/{src,dist}/config.ts
  // is three levels below the repo root). process.loadEnvFile never overrides
  // variables that are already set, so explicit shell env wins.
  const candidates = [path, fileURLToPath(new URL('../../../.env', import.meta.url))];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      (process as NodeJS.Process & { loadEnvFile?: (p?: string) => void }).loadEnvFile?.(candidate);
    } catch {
      // Ignore malformed .env in dev; missing secrets are reported by loadConfig.
    }
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const sessionSecret = env.SESSION_SECRET?.trim();
  const pairingSecret = env.PAIRING_SECRET?.trim();
  if (!sessionSecret || sessionSecret.length < 16) {
    throw new Error('SESSION_SECRET is required and must be at least 16 characters');
  }
  if (!pairingSecret || pairingSecret.length < 16) {
    throw new Error('PAIRING_SECRET is required and must be at least 16 characters');
  }

  const logger = env.LOGGER === undefined ? env.NODE_ENV !== 'test' : env.LOGGER === 'true';
  const databaseUrl = env.DATABASE_URL?.trim() || undefined;

  return {
    host: env.HOST?.trim() || '0.0.0.0',
    port: intEnv(env.PORT, 3000, 'PORT'),
    ...(databaseUrl ? { databaseUrl } : {}),
    ...(env.PGLITE_DATA_DIR?.trim() ? { pgliteDataDir: env.PGLITE_DATA_DIR.trim() } : {}),
    sessionSecret,
    pairingSecret,
    sessionTtlSeconds: intEnv(env.SESSION_TTL_SECONDS, 3600, 'SESSION_TTL_SECONDS'),
    pairingTtlSecondsDefault: intEnv(env.PAIRING_TTL_SECONDS, 180, 'PAIRING_TTL_SECONDS'),
    pairingMaxTtlSeconds: intEnv(env.PAIRING_MAX_TTL_SECONDS, 1800, 'PAIRING_MAX_TTL_SECONDS'),
    idempotencyTtlSeconds: intEnv(env.IDEMPOTENCY_TTL_SECONDS, 86_400, 'IDEMPOTENCY_TTL_SECONDS'),
    ...(env.WEB_ORIGIN?.trim() ? { webOrigin: env.WEB_ORIGIN.trim() } : {}),
    sseHeartbeatMs: intEnv(env.SSE_HEARTBEAT_MS, 15_000, 'SSE_HEARTBEAT_MS'),
    outboxPollMs: intEnv(env.OUTBOX_POLL_MS, 250, 'OUTBOX_POLL_MS'),
    ...(env.INLINE_WORKER !== undefined ? { inlineWorker: env.INLINE_WORKER === 'true' } : {}),
    logLevel: env.LOG_LEVEL?.trim() || 'info',
    logger,
    rateLimit: {
      enabled: env.RATE_LIMIT_ENABLED === undefined ? true : env.RATE_LIMIT_ENABLED === 'true',
      windowSeconds: intEnv(env.RATE_LIMIT_WINDOW_SECONDS, 60, 'RATE_LIMIT_WINDOW_SECONDS'),
      claimPerDevice: intEnv(env.RATE_LIMIT_CLAIM_PER_DEVICE, 8, 'RATE_LIMIT_CLAIM_PER_DEVICE'),
      claimPerIp: intEnv(env.RATE_LIMIT_CLAIM_PER_IP, 30, 'RATE_LIMIT_CLAIM_PER_IP'),
      redeemPerDevice: intEnv(env.RATE_LIMIT_REDEEM_PER_DEVICE, 10, 'RATE_LIMIT_REDEEM_PER_DEVICE'),
      redeemPerIp: intEnv(env.RATE_LIMIT_REDEEM_PER_IP, 30, 'RATE_LIMIT_REDEEM_PER_IP'),
      registerDevicePerIp: intEnv(env.RATE_LIMIT_REGISTER_PER_IP, 30, 'RATE_LIMIT_REGISTER_PER_IP'),
      createSessionPerIp: intEnv(env.RATE_LIMIT_SESSION_PER_IP, 60, 'RATE_LIMIT_SESSION_PER_IP'),
      createPairingPerDevice: intEnv(env.RATE_LIMIT_PAIRING_PER_DEVICE, 15, 'RATE_LIMIT_PAIRING_PER_DEVICE'),
    },
  };
}

/** Test-friendly config factory with rate limiting disabled and fast timers. */
export function createTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    host: '127.0.0.1',
    port: 0,
    sessionSecret: 'test-session-secret-0123456789abcdef',
    pairingSecret: 'test-pairing-secret-0123456789abcdef',
    sessionTtlSeconds: 3600,
    pairingTtlSecondsDefault: 180,
    pairingMaxTtlSeconds: 1800,
    idempotencyTtlSeconds: 86_400,
    sseHeartbeatMs: 60_000,
    outboxPollMs: 25,
    logLevel: 'silent',
    logger: false,
    rateLimit: {
      enabled: false,
      windowSeconds: 60,
      claimPerDevice: 8,
      claimPerIp: 30,
      redeemPerDevice: 10,
      redeemPerIp: 30,
      registerDevicePerIp: 30,
      createSessionPerIp: 60,
      createPairingPerDevice: 15,
    },
    ...overrides,
  };
}
