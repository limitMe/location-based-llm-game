import { useCallback, useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import type { GameSnapshotResponse, UnitDTO } from '@geo/contracts';
import {
  AvatarFrame,
  GameButton,
  TimeFrame,
  uiAssetsForTheme,
  uiKitForTheme,
} from '../../components/ui/index.js';
import { connectionLabel, phaseLabel } from '../../lib/format.js';
import { useAppStore } from '../../store.js';
import { factionColor } from '../../theme.js';
import { requestCurrentFix } from '../location/geolocation.js';
import { buildPlayerTerritories } from './territory.js';

interface MapShellProps {
  snapshot: GameSnapshotResponse;
}

function initialCenter(snapshot: GameSnapshotResponse): [number, number] {
  const fix = useAppStore.getState().lastFix;
  const cities = snapshot.cities;
  if (cities.length === 1) return [cities[0]!.lng, cities[0]!.lat];
  if (cities.length > 1) {
    const sum = cities.reduce((acc, city) => ({ lng: acc.lng + city.lng, lat: acc.lat + city.lat }), {
      lng: 0,
      lat: 0,
    });
    return [sum.lng / cities.length, sum.lat / cities.length];
  }
  if (fix) return [fix.lng, fix.lat];
  return [121.4737, 31.2304];
}

export function MapShell({ snapshot }: MapShellProps) {
  const { theme, game, me } = snapshot;
  const selected = useAppStore((s) => s.selected);
  const connection = useAppStore((s) => s.connection);
  const setLastFix = useAppStore((s) => s.setLastFix);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const fittedRef = useRef(false);
  const [mapInstance, setMapInstance] = useState<maplibregl.Map | null>(null);
  const [styleLoaded, setStyleLoaded] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locMessage, setLocMessage] = useState<string | null>(null);
  const locMessageTimer = useRef<number | null>(null);

  const showLocMessage = useCallback((message: string) => {
    setLocMessage(message);
    if (locMessageTimer.current !== null) window.clearTimeout(locMessageTimer.current);
    locMessageTimer.current = window.setTimeout(() => {
      setLocMessage(null);
      locMessageTimer.current = null;
    }, 2600);
  }, []);

  // Create / destroy the MapLibre map. Theme manifest provides the style URL.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    fittedRef.current = false;
    setStyleLoaded(false);
    const map = new maplibregl.Map({
      container,
      style: theme.map.styleUrl,
      center: initialCenter(snapshot),
      zoom: 12.6,
      minZoom: 3,
      maxZoom: 18,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      maxPitch: 0,
      renderWorldCopies: false,
    });
    map.touchZoomRotate.disableRotation();
    map.dragRotate.disable();
    map.on('click', (event) => {
      // Clicks on DOM markers are handled by the marker buttons themselves;
      // never let them fall through and clear the selection.
      const target = event.originalEvent.target;
      if (target instanceof Element && target.closest('.map-marker')) return;
      const state = useAppStore.getState();
      state.clearSelection();
      state.setDrawerSnap('peek');
    });
    // Style/tile failures are non-fatal: DOM markers still float above the themed backdrop.
    map.on('error', () => undefined);
    const handleStyleLoad = () => setStyleLoaded(true);
    map.on('style.load', handleStyleLoad);

    mapRef.current = map;
    setMapInstance(map);
    return () => {
      map.off('style.load', handleStyleLoad);
      setStyleLoaded(false);
      setMapInstance(null);
      mapRef.current = null;
      map.remove();
    };
    // The style URL is the only map-construction input that should recreate the map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme.map.styleUrl]);

  // Fit to all cities once per map instance (after the map and cities are available).
  useEffect(() => {
    const map = mapInstance;
    if (!map || fittedRef.current) return;
    const points: [number, number][] = snapshot.cities.map((city) => [city.lng, city.lat]);
    for (const unit of snapshot.units) {
      if (unit.locationCityId === null && unit.lat !== null && unit.lng !== null) {
        points.push([unit.lng, unit.lat]);
      }
    }
    if (points.length === 0) {
      const fix = useAppStore.getState().lastFix;
      if (fix) {
        map.jumpTo({ center: [fix.lng, fix.lat], zoom: 13 });
        fittedRef.current = true;
      }
      return;
    }
    if (points.length === 1) {
      map.jumpTo({ center: points[0]!, zoom: 13 });
      fittedRef.current = true;
      return;
    }
    const bounds = new maplibregl.LngLatBounds();
    for (const point of points) bounds.extend(point);
    map.fitBounds(bounds, {
      padding: { top: 168, bottom: 96, left: 68, right: 68 },
      maxZoom: 13.2,
      duration: 0,
    });
    fittedRef.current = true;
  }, [mapInstance, snapshot.cities]);

  // Per-player spheres of influence drawn as a translucent fill with a boundary polyline.
  useEffect(() => {
    const map = mapInstance;
    if (!map || !styleLoaded) return;
    const sourceId = 'player-territories';
    const fillLayerId = 'player-territories-fill';
    const lineLayerId = 'player-territories-line';
    const data = buildPlayerTerritories(theme, snapshot.players);
    const source = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
    if (source) {
      source.setData(data);
      return;
    }
    map.addSource(sourceId, { type: 'geojson', data });
    const beforeId = map.getStyle().layers?.find((layer) => layer.type === 'symbol')?.id;
    map.addLayer(
      {
        id: fillLayerId,
        type: 'fill',
        source: sourceId,
        paint: {
          'fill-color': ['get', 'color'],
          'fill-opacity': 0.16,
        },
      },
      beforeId,
    );
    map.addLayer(
      {
        id: lineLayerId,
        type: 'line',
        source: sourceId,
        layout: {
          'line-join': 'round',
          'line-cap': 'round',
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 2,
          'line-opacity': 0.85,
        },
      },
      beforeId,
    );
  }, [mapInstance, styleLoaded, theme, snapshot.cities, snapshot.players]);

  // DOM markers for cities and units. Rebuilt whenever the snapshot or selection changes.
  useEffect(() => {
    const map = mapInstance;
    if (!map) return;
    for (const marker of markersRef.current) marker.remove();
    markersRef.current = [];

    const pins = uiAssetsForTheme(theme).mapPins;
    const cityPositions = new Map<string, [number, number]>();

    for (const city of snapshot.cities) {
      cityPositions.set(city.id, [city.lng, city.lat]);
      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'map-marker city-marker';
      if (selected?.kind === 'city' && selected.id === city.id) element.classList.add('is-selected');
      if (city.isCapital) element.classList.add('is-capital');
      if (city.ownerPlayerId === me.player.id) element.classList.add('is-mine');
      const ownerColor = factionColor(theme, city.ownerPlayerId, snapshot.players);
      element.style.setProperty('--faction', ownerColor);
      element.setAttribute(
        'aria-label',
        `${city.name}${city.isCapital ? `（${theme.terms.capital}）` : ''}`,
      );

      const core = document.createElement('span');
      core.className = 'city-core';
      const icon = document.createElement('img');
      icon.className = 'map-pin-img';
      icon.src = city.isCapital ? pins.capital : pins.city;
      icon.alt = '';
      icon.draggable = false;
      core.append(icon);
      const label = document.createElement('span');
      label.className = 'city-label';
      label.textContent = city.name;
      const body = document.createElement('span');
      body.className = 'map-marker-body';
      body.append(core, label);
      if (city.isCapital) {
        const badge = document.createElement('span');
        badge.className = 'capital-badge';
        badge.textContent = theme.terms.capital;
        body.append(badge);
      }
      element.append(body);
      const selectCity = (event: Event) => {
        event.stopPropagation();
        useAppStore.getState().selectEntity('city', city.id);
      };
      element.addEventListener('click', selectCity);
      element.addEventListener('pointerdown', (event) => event.stopPropagation());
      element.addEventListener('pointerup', (event) => event.stopPropagation());
      const marker = new maplibregl.Marker({ element, anchor: 'center' })
        .setLngLat([city.lng, city.lat])
        .addTo(map);
      markersRef.current.push(marker);
    }

    const unitsByCity = new Map<string, UnitDTO[]>();
    for (const unit of snapshot.units) {
      if (!unit.locationCityId) continue;
      const list = unitsByCity.get(unit.locationCityId) ?? [];
      list.push(unit);
      unitsByCity.set(unit.locationCityId, list);
    }

    for (const unit of snapshot.units) {
      let position: [number, number] | null = null;
      let offset: [number, number] = [0, 0];
      if (unit.locationCityId) {
        const cityPos = cityPositions.get(unit.locationCityId);
        if (!cityPos) continue;
        position = cityPos;
        const siblings = unitsByCity.get(unit.locationCityId) ?? [unit];
        const index = siblings.findIndex((entry) => entry.id === unit.id);
        const count = Math.max(1, siblings.length);
        // Fan units around the top of the city seal so they never cover the
        // city glyph or its capital badge.
        const angleDeg = count === 1 ? -90 : -140 + (index / (count - 1)) * 100;
        const radians = (angleDeg * Math.PI) / 180;
        const radius = 54;
        offset = [Math.cos(radians) * radius, Math.sin(radians) * radius];
      } else if (unit.lat !== null && unit.lng !== null) {
        position = [unit.lng, unit.lat];
      }
      if (!position) continue;

      const typeLabel =
        theme.unitTypes.find((entry) => entry.id === unit.type)?.label ?? unit.type;
      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'map-marker unit-marker';
      if (selected?.kind === 'unit' && selected.id === unit.id) element.classList.add('is-selected');
      if (unit.controllerPlayerId === me.player.id) element.classList.add('is-mine');
      element.style.setProperty(
        '--faction',
        factionColor(theme, unit.controllerPlayerId, snapshot.players),
      );
      element.setAttribute('aria-label', `${unit.name} · ${typeLabel}`);

      const glyph = document.createElement('span');
      glyph.className = 'unit-glyph';
      const icon = document.createElement('img');
      icon.className = 'map-pin-img';
      icon.src = pins.units[unit.type] ?? pins.units.leader ?? pins.city;
      icon.alt = '';
      icon.draggable = false;
      const dot = document.createElement('span');
      dot.className = 'unit-faction-dot';
      dot.setAttribute('aria-hidden', 'true');
      glyph.append(icon, dot);
      const name = document.createElement('span');
      name.className = 'unit-label';
      name.textContent = unit.name;
      const body = document.createElement('span');
      body.className = 'map-marker-body';
      body.append(glyph, name);
      element.append(body);
      const selectUnit = (event: Event) => {
        event.stopPropagation();
        useAppStore.getState().selectEntity('unit', unit.id);
      };
      element.addEventListener('click', selectUnit);
      element.addEventListener('pointerdown', (event) => event.stopPropagation());
      element.addEventListener('pointerup', (event) => event.stopPropagation());
      const marker = new maplibregl.Marker({ element, anchor: 'center', offset })
        .setLngLat(position)
        .addTo(map);
      markersRef.current.push(marker);
    }

    return () => {
      for (const marker of markersRef.current) marker.remove();
      markersRef.current = [];
    };
  }, [mapInstance, snapshot, selected, theme, me.player.id]);

  useEffect(
    () => () => {
      if (locMessageTimer.current !== null) window.clearTimeout(locMessageTimer.current);
    },
    [],
  );

  const handleRecenter = useCallback(async () => {
    if (locating) return;
    setLocating(true);
    try {
      let fix;
      try {
        fix = await requestCurrentFix({ timeoutMs: 10_000, maximumAgeMs: 3000 });
        setLastFix(fix);
      } catch {
        const cached = useAppStore.getState().lastFix;
        if (!cached) {
          showLocMessage('无法获取当前位置');
          return;
        }
        fix = cached;
        showLocMessage('暂时无新定位，使用上次位置');
      }
      const map = mapRef.current;
      if (map) {
        map.flyTo({
          center: [fix.lng, fix.lat],
          zoom: Math.max(map.getZoom(), 13.5),
          duration: 700,
          essential: true,
        });
      }
    } finally {
      setLocating(false);
    }
  }, [locating, setLastFix, showLocMessage]);

  const myColor = factionColor(theme, me.player.id, snapshot.players);
  const kit = uiKitForTheme(theme);

  return (
    <div className={`map-layer skin-${theme.map.skin} ui-kit-${kit}`}>
      <div className="map-container" ref={containerRef} aria-label="游戏地图" />
      <div className="map-vignette" aria-hidden="true" />

      <header className="map-hud">
        <div className="map-hud-row">
          <div className="map-hud-left">
            <AvatarFrame
              theme={theme}
              name={me.player.name}
              rankTitle={me.player.rankTitle}
            />
            <div className="map-avatar-plate">
              <strong>{me.player.name}</strong>
              <span>
                <i className="faction-dot" style={{ background: myColor }} aria-hidden="true" />
                {me.player.rankTitle || theme.terms.player}
              </span>
            </div>
          </div>

          <div className="map-hud-right">
            <TimeFrame
              theme={theme}
              label={game.gameTimeLabel}
              title={`${theme.terms.gameTime}：${game.gameTimeLabel}`}
            />
            <div className="map-turn-meta">
              <span>
                {theme.terms.turn} {game.turnNumber} · {phaseLabel(game.phase)}
              </span>
              <span className="map-conn">
                <span className={`conn-dot conn-${connection}`} aria-hidden="true" />
                {connectionLabel(connection)}
              </span>
            </div>
            <div className="map-hud-actions">
              <GameButton
                theme={theme}
                variant="primary"
                size="sm"
                onClick={() => void handleRecenter()}
                aria-label="回到我的位置"
                title="回到我的位置"
                disabled={locating}
              >
                {locating ? <span className="spinner spinner-small" aria-hidden="true" /> : '定位'}
              </GameButton>
              <GameButton
                theme={theme}
                variant="secondary"
                size="sm"
                onClick={() => useAppStore.getState().setDeviceSheetOpen(true)}
                aria-label={`${theme.terms.trustedDevice}（可信设备）`}
                title={theme.terms.trustedDevice}
              >
                {theme.terms.trustedDevice}
              </GameButton>
            </div>
            {locMessage && (
              <div className="loc-toast" role="status">
                {locMessage}
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="map-attribution">{theme.map.attribution}</div>
    </div>
  );
}
