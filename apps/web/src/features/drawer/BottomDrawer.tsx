import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { GameSnapshotResponse } from '@geo/contracts';
import { uiAssetsForTheme, uiKitForTheme } from '../../components/ui/index.js';
import { HistoryPanel } from '../history/HistoryPanel.js';
import { OrdersPanel } from '../orders/OrdersPanel.js';
import { useAppStore, type DrawerSnap, type DrawerTab } from '../../store.js';
import { EntityDetails } from './EntityDetails.js';
import { WorldOverview } from './WorldOverview.js';

const DRAWER_TABS: Array<{ id: DrawerTab; label: string }> = [
  { id: 'overview', label: '世界' },
  { id: 'orders', label: '指令' },
  { id: 'history', label: '战报' },
];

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
  const drawerTab = useAppStore((s) => s.drawerTab);
  const setDrawerSnap = useAppStore((s) => s.setDrawerSnap);
  const setDrawerTab = useAppStore((s) => s.setDrawerTab);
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
      peek: Math.max(0, height - peekVisiblePx(kit)),
    }),
    [height, kit],
  );

  // Reset scrolling when switching entities, tabs or returning to the overview.
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [selected?.kind, selected?.id, drawerTab]);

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
      className={`bottom-drawer ui-sheet-surface ui-kit-${kit} ${dragOffset !== null ? 'is-dragging' : ''} snap-${snap}`}
      style={{
        height,
        transform: `translate3d(0, ${offset}px, 0)`,
        ['--ui-sheet-texture' as string]: `url(${assets.sheetTexture})`,
      }}
      aria-label={`${theme.terms.world}信息面板`}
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
            {selectedValid ? (
              <>
                <span className="peek-kind">{selectedKindLabel}</span>
                <strong>{selectedEntityName}</strong>
              </>
            ) : (
              <>
                <span className="peek-kind">
                  {drawerTab === 'orders' ? '指令' : drawerTab === 'history' ? '战报' : theme.terms.world}
                </span>
                <strong>
                  {drawerTab === 'orders'
                    ? `第 ${snapshot.turn.number} ${theme.terms.turn}`
                    : drawerTab === 'history'
                      ? '战报与历史'
                      : snapshot.game.title}
                </strong>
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
                setDrawerTab('overview');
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
          <>
            <nav className="drawer-tabs" role="tablist" aria-label="信息面板导航">
              {DRAWER_TABS.map((tab) => {
                const active = drawerTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`drawer-tab ${active ? 'is-active' : ''}`}
                    onClick={() => setDrawerTab(tab.id)}
                  >
                    {tab.label}
                    {tab.id === 'orders' && snapshot.turn.confirmation.confirmed > 0 && (
                      <span className="drawer-tab-count">
                        {snapshot.turn.confirmation.confirmed}/{snapshot.turn.confirmation.total}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            {drawerTab === 'overview' && <WorldOverview snapshot={snapshot} />}
            {drawerTab === 'orders' && <OrdersPanel snapshot={snapshot} gameId={snapshot.game.id} />}
            {drawerTab === 'history' && (
              <HistoryPanel snapshot={snapshot} gameId={snapshot.game.id} />
            )}
          </>
        )}
        <div className="drawer-bottom-space" aria-hidden="true" />
      </div>
    </section>
  );
}
