import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function randomToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hmacSha256Base64Url(secret: string, value: string): string {
  return createHmac('sha256', secret).update(value, 'utf8').digest('base64url');
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

// ---------------------------------------------------------------------------
// Short-lived session tokens (stateless HMAC, opaque to the client)
// ---------------------------------------------------------------------------

export interface SessionTokenPayload {
  /** device id */
  sub: string;
  /** game id */
  gid: string;
  /** issued at, unix seconds */
  iat: number;
  /** expires at, unix seconds */
  exp: number;
}

const SESSION_PREFIX = 'g1';

export function createSessionToken(
  payload: Omit<SessionTokenPayload, 'iat'> & { iat?: number },
  secret: string,
): string {
  const full: SessionTokenPayload = {
    sub: payload.sub,
    gid: payload.gid,
    iat: payload.iat ?? Math.floor(Date.now() / 1000),
    exp: payload.exp,
  };
  const body = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const signingInput = `${SESSION_PREFIX}.${body}`;
  const signature = hmacSha256Base64Url(secret, signingInput);
  return `${signingInput}.${signature}`;
}

export type SessionTokenResult =
  | { ok: true; payload: SessionTokenPayload }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' };

export function verifySessionToken(
  token: string,
  secret: string,
  nowMs: number = Date.now(),
): SessionTokenResult {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== SESSION_PREFIX) {
    return { ok: false, reason: 'malformed' };
  }
  const [, body, signature] = parts as [string, string, string];
  const expected = hmacSha256Base64Url(secret, `${SESSION_PREFIX}.${body}`);
  if (!constantTimeEqual(signature, expected)) {
    return { ok: false, reason: 'bad_signature' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as Record<string, unknown>).sub !== 'string' ||
    typeof (parsed as Record<string, unknown>).gid !== 'string' ||
    typeof (parsed as Record<string, unknown>).iat !== 'number' ||
    typeof (parsed as Record<string, unknown>).exp !== 'number'
  ) {
    return { ok: false, reason: 'malformed' };
  }
  const payload = parsed as SessionTokenPayload;
  if (payload.exp * 1000 <= nowMs) {
    return { ok: false, reason: 'expired' };
  }
  return { ok: true, payload };
}

// ---------------------------------------------------------------------------
// One-time pairing codes
// Crockford base32 without I, L, O, U; 40 bits of entropy in 8 characters.
// ---------------------------------------------------------------------------

const PAIRING_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const PAIRING_CODE_LENGTH = 8;

/** Deterministically derive the human code from a random pairing record id. */
export function derivePairingCode(secret: string, pairingId: string): string {
  const digest = createHmac('sha256', secret).update(`pairing-code:${pairingId}`, 'utf8').digest();
  let raw = '';
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    // 256 is divisible by 32, so modulo introduces no bias.
    raw += PAIRING_ALPHABET[(digest[i] ?? 0) % PAIRING_ALPHABET.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** Normalize user input (case, dashes, common look-alikes). Returns null if invalid. */
export function normalizePairingCode(input: string): string | null {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (cleaned.length !== PAIRING_CODE_LENGTH) return null;
  for (const ch of cleaned) {
    if (!PAIRING_ALPHABET.includes(ch)) return null;
  }
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

/** Hash used at rest; keyed by server secret so a DB leak alone cannot brute force codes. */
export function hashPairingCode(secret: string, normalizedCode: string): string {
  return hmacSha256Base64Url(secret, `pairing-code-hash:${normalizedCode}`);
}
