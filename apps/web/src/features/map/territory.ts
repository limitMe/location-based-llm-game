import type { PlayerDTO, ThemePublicManifest } from '@geo/contracts';
import { factionColor } from '../../theme.js';

type LngLat = [number, number];

export interface TerritoryFeatureCollection {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    properties: { playerId: string; color: string };
    geometry: { type: 'Polygon'; coordinates: LngLat[][] };
  }>;
}

/**
 * Render each player's initial sphere-of-influence polygon from the snapshot.
 * Geometry comes from player.territory (seeded as an initial player attribute);
 * fill and boundary colors are recomputed from the current theme and players.
 */
export function buildPlayerTerritories(
  theme: ThemePublicManifest,
  players: PlayerDTO[],
): TerritoryFeatureCollection {
  const features: TerritoryFeatureCollection['features'] = [];
  for (const player of players) {
    if (!player.territory) continue;
    const territory = player.territory;
    const ring = territory.coordinates[0];
    if (!ring || ring.length < 4) continue;
    features.push({
      type: 'Feature',
      properties: {
        playerId: player.id,
        color: factionColor(theme, player.id, players),
      },
      geometry: {
        type: 'Polygon',
        coordinates: territory.coordinates.map((sourceRing) =>
          sourceRing.map(([lng, lat]) => [lng, lat] as LngLat),
        ),
      },
    });
  }
  return { type: 'FeatureCollection', features };
}
