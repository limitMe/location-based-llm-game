import { describe, expect, it } from 'vitest';
import {
  compileCircleFence,
  createSessionToken,
  derivePairingCode,
  destinationPoint,
  findFenceOverlaps,
  hashPairingCode,
  haversineMeters,
  normalizePairingCode,
  normalizePolygonFence,
  pointInFence,
  polygonsIntersect,
  sha256Hex,
  uuidv7,
  verifySessionToken,
} from './index.js';

describe('uuidv7', () => {
  it('embeds a 48-bit millisecond timestamp with version 7 and RFC variant', () => {
    const now = 1_793_000_000_000;
    const id = uuidv7(now);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const timestampHex = id.replace(/-/g, '').slice(0, 12);
    expect(parseInt(timestampHex, 16)).toBe(now);
    expect(uuidv7(now)).not.toBe(id);
  });
});

describe('opaque session tokens', () => {
  const secret = 'unit-test-secret-0123456789abcdef';
  it('signs and verifies payloads, rejecting tampering, expiry and wrong secrets', () => {
    const token = createSessionToken(
      { sub: 'device-1', gid: 'game-1', iat: 1000, exp: 2000 },
      secret,
    );
    const ok = verifySessionToken(token, secret, 1500_000);
    expect(ok).toEqual({
      ok: true,
      payload: { sub: 'device-1', gid: 'game-1', iat: 1000, exp: 2000 },
    });
    expect(verifySessionToken(token, secret, 2000_000)).toEqual({ ok: false, reason: 'expired' });
    expect(verifySessionToken(token, 'another-secret-0123456789', 1500_000)).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
    const parts = token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, -2)}xx`;
    expect(verifySessionToken(tampered, secret, 1500_000)).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
    expect(verifySessionToken('garbage', secret, 1500_000)).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });
});

describe('pairing codes', () => {
  const secret = 'pairing-secret-0123456789abcdef';
  it('derives deterministic Crockford base32 codes and normalizes user input', () => {
    const code = derivePairingCode(secret, 'pairing-id-1');
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(derivePairingCode(secret, 'pairing-id-1')).toBe(code);
    expect(derivePairingCode(secret, 'pairing-id-2')).not.toBe(code);
    expect(derivePairingCode('other-secret-0123456789', 'pairing-id-1')).not.toBe(code);

    const [left, right] = code.split('-') as [string, string];
    expect(normalizePairingCode(`${left}${right}`.toLowerCase())).toBe(code);
    expect(normalizePairingCode(` ${left} - ${right} `)).toBe(code);
    expect(normalizePairingCode('OOOO-OOOO')).toBe('0000-0000');
    expect(normalizePairingCode('IIII-LLLL')).toBe('1111-1111');
    expect(normalizePairingCode('short')).toBeNull();
    expect(normalizePairingCode('ABCD-EFGU')).toBeNull();

    expect(hashPairingCode(secret, code)).not.toBe(code);
    expect(hashPairingCode(secret, code)).not.toBe(hashPairingCode(secret, 'other'));
    expect(sha256Hex('x')).toHaveLength(64);
  });
});

describe('geofence geometry', () => {
  const center = { lat: 31.2304, lng: 121.4737 };
  const circle = compileCircleFence(center, 55);

  it('compiles circles into closed polygons and matches center, interior and boundary inclusively', () => {
    expect(circle.type).toBe('Polygon');
    const ring = circle.coordinates[0]!;
    expect(ring.length).toBe(65);
    expect(ring[0]).toEqual(ring[64]);

    expect(pointInFence(center.lat, center.lng, circle)).toBe(true);
    const nearEdge = destinationPoint(center, 54, 90);
    expect(pointInFence(nearEdge.lat, nearEdge.lng, circle)).toBe(true);
    const outside = destinationPoint(center, 120, 90);
    expect(pointInFence(outside.lat, outside.lng, circle)).toBe(false);
    // Every ring vertex lies on the boundary and therefore counts as inside.
    for (const [lng, lat] of ring) {
      expect(pointInFence(lat!, lng!, circle)).toBe(true);
    }
  });

  it('validates and normalizes polygon fences', () => {
    const open = {
      type: 'Polygon',
      coordinates: [
        [
          [121.47, 31.23],
          [121.48, 31.23],
          [121.48, 31.24],
          [121.47, 31.24],
        ],
      ],
    };
    const normalized = normalizePolygonFence(open);
    expect(normalized.coordinates[0]!.length).toBe(5);
    expect(normalized.coordinates[0]![0]).toEqual(normalized.coordinates[0]![4]);
    expect(pointInFence(31.23, 121.47, normalized)).toBe(true);
    expect(pointInFence(31.235, 121.475, normalized)).toBe(true);
    expect(pointInFence(31.235, 121.47 - 0.001, normalized)).toBe(false);

    expect(() => normalizePolygonFence({ type: 'Point', coordinates: [0, 0] })).toThrow();
    expect(() =>
      normalizePolygonFence({
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
          [
            [0.2, 0.2],
            [0.3, 0.2],
            [0.3, 0.3],
          ],
        ],
      }),
    ).toThrow(/no holes/);
    expect(() =>
      normalizePolygonFence({
        type: 'Polygon',
        coordinates: [
          [
            [181, 0],
            [0, 0],
            [0, 1],
          ],
        ],
      }),
    ).toThrow(/WGS84/);
    expect(() => compileCircleFence(center, 0)).toThrow();
    expect(() => compileCircleFence({ lat: 95, lng: 0 }, 10)).toThrow();
  });

  it('detects polygon overlap, containment and boundary touching', () => {
    const a = normalizePolygonFence({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ],
      ],
    });
    const far = normalizePolygonFence({
      type: 'Polygon',
      coordinates: [
        [
          [2, 0],
          [3, 0],
          [3, 1],
          [2, 1],
        ],
      ],
    });
    const containing = normalizePolygonFence({
      type: 'Polygon',
      coordinates: [
        [
          [-1, -1],
          [2, -1],
          [2, 2],
          [-1, 2],
        ],
      ],
    });
    const inside = normalizePolygonFence({
      type: 'Polygon',
      coordinates: [
        [
          [0.2, 0.2],
          [0.4, 0.2],
          [0.4, 0.4],
          [0.2, 0.4],
        ],
      ],
    });
    const touching = normalizePolygonFence({
      type: 'Polygon',
      coordinates: [
        [
          [1, 0],
          [2, 0],
          [2, 1],
          [1, 1],
        ],
      ],
    });

    expect(polygonsIntersect(a, far)).toBe(false);
    expect(polygonsIntersect(a, containing)).toBe(true);
    expect(polygonsIntersect(a, inside)).toBe(true);
    expect(polygonsIntersect(a, touching)).toBe(true);
    expect(
      findFenceOverlaps([
        { playerId: 'p1', geometry: a },
        { playerId: 'p2', geometry: far },
        { playerId: 'p3', geometry: touching },
        { playerId: 'p4', geometry: inside },
      ]),
    ).toEqual([
      ['p1', 'p3'],
      ['p1', 'p4'],
      ['p2', 'p3'],
    ]);
    expect(
      findFenceOverlaps([
        { playerId: 'p1', geometry: a },
        { playerId: 'p2', geometry: far },
      ]),
    ).toEqual([]);
  });

  it('computes plausible haversine distances', () => {
    const oneDegreeLat = haversineMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
    expect(oneDegreeLat).toBeGreaterThan(111_000);
    expect(oneDegreeLat).toBeLessThan(111_400);
    expect(haversineMeters(center, center)).toBe(0);
  });
});
