import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { GameSnapshotResponse } from '@geo/contracts';
import { uiAssetsForTheme, uiKitForTheme } from '../../components/ui/index.js';
import { useAppStore, type DrawerSnap } from '../../store.js';
import { EntityDetails } from './EntityDetails.js';

interface BottomDrawerProps {
  snapshot: GameSnapshotResponse;
}

function peekVisiblePx(kit: 'three-kingdoms' | 'zombie-outbreak'): number {
  return kit === 'three-kingdoms' ? 126 : 132;
}

function computeDrawerHeight(): number {
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
  // Keep the themed map HUD (avatar + time + quick actions) visible above the
  // drawer even when fully expanded.
  return Math.max(320, Math.min(Math.round(vh * 0.86), vh - 160));
}

export function BottomDrawer({ snapshot }: BottomDrawerProps) {
  const { theme } = snapshot;
  const kit = uiKitForTheme(theme);
  const assets = uiAssetsForTheme(theme);
  const snap = useAppStore((s) => s.drawerSnap);
  const selected = useAppStore((s) => s.selected);
  const setDrawerSnap = useAppStore((s) => s.setDrawerSnap);

  const [height, setHeight] = useState(computeDrawerHeight);
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startOffset: number;
    currentOffset: number;
    moved: boolean;
  } | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onResize = () => setHeight(computeDrawerHeight());
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  const offsets = useMemo<Record<DrawerSnap, number>>(
    () => ({
      full: 0,
      half: Math.round(height * 0.5),
      peek: Math.max(0, height - peekVisiblePx(kit)),
    }),
    [height, kit],
  );

  // Reset scrolling when switching entities.
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [selected?.kind, selected?.id]);

  const nearestSnap = useCallback(
    (offset: number): DrawerSnap => {
      let best: DrawerSnap = 'half';
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const key of Object.keys(offsets) as DrawerSnap[]) {
        const distance = Math.abs(offsets[key] - offset);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = key;
        }
      }
      return best;
    },
    [offsets],
  );

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      const startOffset = offsets[snap];
      dragRef.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        startOffset,
        currentOffset: startOffset,
        moved: false,
      };
      setDragOffset(startOffset);
    },
    [offsets, snap],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const delta = event.clientY - drag.startY;
      if (Math.abs(delta) > 5) drag.moved = true;
      const next = Math.min(offsets.peek, Math.max(0, drag.startOffset + delta));
      drag.currentOffset = next;
      setDragOffset(next);
    },
    [offsets.peek],
  );

  const finishDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      setDragOffset(null);
      if (!cancelled && !drag.moved) {
        setDrawerSnap(snap === 'peek' ? 'half' : snap === 'half' ? 'full' : 'half');
        return;
      }
      setDrawerSnap(nearestSnap(drag.currentOffset));
    },
    [nearestSnap, setDrawerSnap, snap],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      setDrawerSnap(snap === 'peek' ? 'half' : snap === 'half' ? 'full' : 'half');
    },
    [setDrawerSnap, snap],
  );

  const selectedEntityName = selected
    ? selected.kind === 'city'
      ? snapshot.cities.find((entry) => entry.id === selected.id)?.name
      : selected.kind === 'unit'
        ? snapshot.units.find((entry) => entry.id === selected.id)?.name
        : snapshot.items.find((entry) => entry.id === selected.id)?.name
    : undefined;
  if (!selected || !selectedEntityName) return null;

  const selectedKindLabel =
    selected.kind === 'city'
      ? theme.terms.city
      : selected.kind === 'unit'
        ? theme.terms.unit
        : theme.terms.item;
  const offset = dragOffset !== null ? dragOffset : offsets[snap];

  return (
    <section
      className={`bottom-drawer ui-sheet-surface ui-kit-${kit} ${dragOffset !== null ? 'is-dragging' : ''} snap-${snap}`}
      style={{
        height,
        transform: `translate3d(0, ${offset}px, 0)`,
        ['--ui-sheet-texture' as string]: `url(${assets.sheetTexture})`,
      }}
      aria-label={`${selectedEntityName}详情`}
    >
      <img
        className="ui-sheet-top-img"
        src={assets.sheetTop}
        alt=""
        aria-hidden="true"
        draggable={false}
      />
      <div
        className="drawer-handle"
        role="button"
        tabIndex={0}
        aria-label="拖动或点击调整面板高度"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishDrag(event, false)}
        onPointerCancel={(event) => finishDrag(event, true)}
        onKeyDown={handleKeyDown}
      >
        <span className="drawer-grabber" aria-hidden="true" />
        <div className="drawer-peek-row">
          <div className="drawer-peek-title">
            <span className="peek-kind">{selectedKindLabel}</span>
            <strong>{selectedEntityName}</strong>
          </div>
        </div>
      </div>

      <div className="drawer-body" ref={bodyRef}>
        <EntityDetails snapshot={snapshot} selection={selected} />
        <div className="drawer-bottom-space" aria-hidden="true" />
      </div>
    </section>
  );
}
