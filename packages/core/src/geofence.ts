import type { PolygonGeometry } from '@geo/contracts';

export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_METERS = 6_371_008.8;
const EPSILON = 1e-12;

export function isValidLatLng(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Spherical destination point (metres along initial bearing in degrees). */
export function destinationPoint(origin: LatLng, distanceMeters: number, bearingDeg: number): LatLng {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const angular = distanceMeters / EARTH_RADIUS_METERS;
  const bearing = toRad(bearingDeg);
  const lat1 = toRad(origin.lat);
  const lng1 = toRad(origin.lng);
  const sinLat2 = Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1),
      Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2),
    );
  // Normalize longitude to [-180, 180]
  const lng2Deg = ((toDeg(lng2) + 540) % 360) - 180;
  return { lat: toDeg(lat2), lng: lng2Deg };
}

/**
 * Compile a circular claim fence into a GeoJSON polygon ring (WGS84 lng/lat).
 * Stored and matched uniformly through the polygon geometry.
 */
export function compileCircleFence(center: LatLng, radiusMeters: number, segments = 64): PolygonGeometry {
  if (!isValidLatLng(center.lat, center.lng)) {
    throw new Error('Invalid circle center coordinates');
  }
  if (!Number.isFinite(radiusMeters) || radiusMeters <= 0) {
    throw new Error('Circle radius must be a positive number of metres');
  }
  if (!Number.isInteger(segments) || segments < 12 || segments > 256) {
    throw new Error('Circle fence segments must be an integer between 12 and 256');
  }
  const ring: [number, number][] = [];
  for (let i = 0; i < segments; i += 1) {
    const bearing = (360 * i) / segments;
    const p = destinationPoint(center, radiusMeters, bearing);
    ring.push([p.lng, p.lat]);
  }
  ring.push([ring[0]![0], ring[0]![1]]);
  return { type: 'Polygon', coordinates: [ring] };
}

/**
 * Validate and normalize a GeoJSON polygon fence: exactly one exterior ring,
 * closed, finite WGS84 coordinates. Holes are rejected (claim fences are simple).
 */
export function normalizePolygonFence(input: unknown): PolygonGeometry {
  if (typeof input !== 'object' || input === null) {
    throw new Error('Fence geometry must be an object');
  }
  const geometry = input as { type?: unknown; coordinates?: unknown };
  if (geometry.type !== 'Polygon') {
    throw new Error('Fence geometry must be a GeoJSON Polygon');
  }
  if (!Array.isArray(geometry.coordinates) || geometry.coordinates.length !== 1) {
    throw new Error('Fence polygon must have exactly one exterior ring and no holes');
  }
  const rawRing = geometry.coordinates[0];
  if (!Array.isArray(rawRing) || rawRing.length < 3) {
    throw new Error('Fence polygon ring needs at least 3 positions');
  }
  const ring: [number, number][] = [];
  for (const position of rawRing) {
    if (!Array.isArray(position) || position.length < 2) {
      throw new Error('Each polygon position must be [lng, lat]');
    }
    const lng = Number(position[0]);
    const lat = Number(position[1]);
    if (!isValidLatLng(lat, lng)) {
      throw new Error('Polygon coordinates must be valid WGS84 lng/lat');
    }
    ring.push([lng, lat]);
  }
  const first = ring[0]!;
  const last = ring[ring.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  if (ring.length < 4) {
    throw new Error('Fence polygon ring needs at least 3 distinct positions');
  }
  return { type: 'Polygon', coordinates: [ring] };
}

// ---------------------------------------------------------------------------
// Planar geometry over lng/lat. Fences are local and small, so the planar
// approximation over WGS84 degrees is accurate well below GPS accuracy.
// ---------------------------------------------------------------------------

function pointOnSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): boolean {
  const cross = (px - ax) * (by - ay) - (py - ay) * (bx - ax);
  if (Math.abs(cross) > EPSILON) return false;
  const dot = (px - ax) * (px - bx) + (py - ay) * (py - by);
  return dot <= EPSILON;
}

function orientation(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/** Segment intersection including touching and collinear overlap. */
export function segmentsIntersect(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number],
): boolean {
  const [ax, ay] = a;
  const [bx, by] = b;
  const [cx, cy] = c;
  const [dx, dy] = d;

  if (
    pointOnSegment(ax, ay, cx, cy, dx, dy) ||
    pointOnSegment(bx, by, cx, cy, dx, dy) ||
    pointOnSegment(cx, cy, ax, ay, bx, by) ||
    pointOnSegment(dx, dy, ax, ay, bx, by)
  ) {
    return true;
  }

  const o1 = orientation(ax, ay, bx, by, cx, cy);
  const o2 = orientation(ax, ay, bx, by, dx, dy);
  const o3 = orientation(cx, cy, dx, dy, ax, ay);
  const o4 = orientation(cx, cy, dx, dy, bx, by);

  return (o1 > EPSILON) !== (o2 > EPSILON) && (o3 > EPSILON) !== (o4 > EPSILON) && Math.abs(o1) > EPSILON && Math.abs(o2) > EPSILON && Math.abs(o3) > EPSILON && Math.abs(o4) > EPSILON;
}

/** Point in polygon, boundary counts as inside. Coordinates are [lng, lat]. */
export function pointInPolygon(lng: number, lat: number, geometry: PolygonGeometry): boolean {
  const ring = geometry.coordinates[0];
  if (!ring || ring.length < 4) return false;

  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const pi = ring[i]!;
    const pj = ring[j]!;
    const xi = pi[0]!;
    const yi = pi[1]!;
    const xj = pj[0]!;
    const yj = pj[1]!;

    if (pointOnSegment(lng, lat, xi, yi, xj, yj)) return true;

    const crosses = yi > lat !== yj > lat;
    if (crosses) {
      const intersectX = ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
      if (lng < intersectX) inside = !inside;
    }
  }
  return inside;
}

/** Fence matching helper: lat/lng point within fence geometry (boundary inclusive). */
export function pointInFence(lat: number, lng: number, geometry: PolygonGeometry): boolean {
  return pointInPolygon(lng, lat, geometry);
}

function edges(ring: number[][]): Array<[[number, number], [number, number]]> {
  const result: Array<[[number, number], [number, number]]> = [];
  for (let i = 0; i < ring.length - 1; i += 1) {
    const first = ring[i]!;
    const second = ring[i + 1]!;
    result.push([
      [first[0]!, first[1]!],
      [second[0]!, second[1]!],
    ]);
  }
  return result;
}

/** True when two polygon fences overlap or touch at any point. */
export function polygonsIntersect(a: PolygonGeometry, b: PolygonGeometry): boolean {
  const ringA = a.coordinates[0]!;
  const ringB = b.coordinates[0]!;

  for (const [a1, a2] of edges(ringA)) {
    for (const [b1, b2] of edges(ringB)) {
      if (segmentsIntersect(a1, a2, b1, b2)) return true;
    }
  }

  // No edge crossings: either disjoint or one polygon contains the other.
  const aVertex = ringA[0]!;
  if (pointInPolygon(aVertex[0]!, aVertex[1]!, b)) return true;
  const bVertex = ringB[0]!;
  if (pointInPolygon(bVertex[0]!, bVertex[1]!, a)) return true;

  return false;
}

export interface FenceLike {
  playerId: string;
  geometry: PolygonGeometry;
}

/** Pairwise overlap check used during game seeding. */
export function findFenceOverlaps(fences: FenceLike[]): Array<[string, string]> {
  const overlaps: Array<[string, string]> = [];
  for (let i = 0; i < fences.length; i += 1) {
    for (let j = i + 1; j < fences.length; j += 1) {
      const a = fences[i]!;
      const b = fences[j]!;
      if (a.playerId === b.playerId) continue;
      if (polygonsIntersect(a.geometry, b.geometry)) {
        overlaps.push([a.playerId, b.playerId]);
      }
    }
  }
  return overlaps;
}
