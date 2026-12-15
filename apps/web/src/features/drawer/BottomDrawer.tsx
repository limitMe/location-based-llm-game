import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { GameSnapshotResponse } from '@geo/contracts';
import { useAppStore, type DrawerSnap } from '../../store.js';
import { EntityDetails } from './EntityDetails.js';
import { WorldOverview } from './WorldOverview.js';

interface BottomDrawerProps {
  snapshot: GameSnapshotResponse;
}

const PEEK_VISIBLE_PX = 98;

function computeDrawerHeight(): number {
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
  return Math.max(320, Math.min(Math.round(vh * 0.86), vh - 44));
}

export function BottomDrawer({ snapshot }: BottomDrawerProps) {
  const { theme } = snapshot;
  const snap = useAppStore((s) => s.drawerSnap);
  const selected = useAppStore((s) => s.selected);
  const setDrawerSnap = useAppStore((s) => s.setDrawerSnap);
  const clearSelection = useAppStore((s) => s.clearSelection);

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
      peek: Math.max(0, height - PEEK_VISIBLE_PX),
    }),
    [height],
  );

  // Reset scrolling when switching entities or returning to the overview.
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
  const selectedValid = Boolean(selected && selectedEntityName);
  const selectedKindLabel = selectedValid
    ? selected!.kind === 'city'
      ? theme.terms.city
      : selected!.kind === 'unit'
        ? theme.terms.unit
        : theme.terms.item
    : '';
  const offset = dragOffset !== null ? dragOffset : offsets[snap];

  return (
    <section
      className={`bottom-drawer ${dragOffset !== null ? 'is-dragging' : ''} snap-${snap}`}
      style={{
        height,
        transform: `translate3d(0, ${offset}px, 0)`,
      }}
      aria-label={`${theme.terms.world}信息面板`}
    >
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
            {selectedValid ? (
              <>
                <span className="peek-kind">{selectedKindLabel}</span>
                <strong>{selectedEntityName}</strong>
              </>
            ) : (
              <>
                <span className="peek-kind">{theme.terms.world}</span>
                <strong>{snapshot.game.title}</strong>
              </>
            )}
          </div>
          {selectedValid && (
            <button
              type="button"
              className="drawer-overview-btn"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                clearSelection();
                setDrawerSnap('half');
              }}
            >
              返回概览
            </button>
          )}
        </div>
      </div>

      <div className="drawer-body" ref={bodyRef}>
        {selected && selectedValid ? (
          <EntityDetails snapshot={snapshot} selection={selected} />
        ) : (
          <WorldOverview snapshot={snapshot} />
        )}
        <div className="drawer-bottom-space" aria-hidden="true" />
      </div>
    </section>
  );
}
