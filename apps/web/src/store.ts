import { create } from 'zustand';
import type { PlayerDTO } from '@geo/contracts';

export type GateStatus = 'checking' | 'prompt' | 'granted' | 'denied' | 'insecure' | 'unsupported';
export type AuthStatus = 'idle' | 'loading' | 'ready' | 'error';
export type ConnectionStatus = 'idle' | 'connecting' | 'online' | 'reconnecting' | 'offline';
export type DrawerSnap = 'peek' | 'half' | 'full';
export type EntitySelection = { kind: 'city' | 'unit' | 'item'; id: string };
export type DrawerTab = 'overview' | 'orders' | 'history';

export interface GeoFix {
  lat: number;
  lng: number;
  accuracy: number;
  /** Device clock milliseconds when the fix was captured. */
  capturedAt: number;
}

export interface SessionDevice {
  id: string;
  gameId: string;
  label: string;
}

interface AppStore {
  gameId: string | null;

  // Location gate
  gateStatus: GateStatus;
  gateMessage: string | null;
  lastFix: GeoFix | null;
  setGate(status: GateStatus, message?: string | null): void;
  setLastFix(fix: GeoFix | null): void;

  // Session (token lives only in memory)
  authStatus: AuthStatus;
  authError: string | null;
  token: string | null;
  sessionExpiresAt: number | null;
  device: SessionDevice | null;
  player: PlayerDTO | null;
  stateVersion: number | null;
  notice: string | null;
  serverOffsetMs: number;

  // UI
  selected: EntitySelection | null;
  drawerSnap: DrawerSnap;
  drawerTab: DrawerTab;
  orderFocusUnitId: string | null;
  deviceSheetOpen: boolean;
  connection: ConnectionStatus;

  selectEntity(kind: EntitySelection['kind'], id: string): void;
  clearSelection(): void;
  setDrawerSnap(snap: DrawerSnap): void;
  setDrawerTab(tab: DrawerTab): void;
  setOrderFocusUnitId(unitId: string | null): void;
  setDeviceSheetOpen(open: boolean): void;
  setConnection(connection: ConnectionStatus): void;
  dismissNotice(): void;
}

export const useAppStore = create<AppStore>((set) => ({
  gameId: null,

  gateStatus: 'checking',
  gateMessage: null,
  lastFix: null,
  setGate: (status, message = null) => set({ gateStatus: status, gateMessage: message }),
  setLastFix: (fix) => set({ lastFix: fix }),

  authStatus: 'idle',
  authError: null,
  token: null,
  sessionExpiresAt: null,
  device: null,
  player: null,
  stateVersion: null,
  notice: null,
  serverOffsetMs: 0,

  selected: null,
  drawerSnap: 'half',
  drawerTab: 'overview',
  orderFocusUnitId: null,
  deviceSheetOpen: false,
  connection: 'idle',

  selectEntity: (kind, id) =>
    set((state) => ({
      selected: { kind, id },
      drawerSnap: state.drawerSnap === 'peek' ? 'half' : state.drawerSnap,
    })),
  clearSelection: () => set({ selected: null }),
  setDrawerSnap: (snap) => set({ drawerSnap: snap }),
  setDrawerTab: (tab) => set({ drawerTab: tab }),
  setOrderFocusUnitId: (unitId) => set({ orderFocusUnitId: unitId }),
  setDeviceSheetOpen: (open) => set({ deviceSheetOpen: open }),
  setConnection: (connection) => set({ connection }),
  dismissNotice: () => set({ notice: null }),
}));

/** Server-aligned current time in ms. Countdowns must use this, not raw Date.now(). */
export function serverNow(): number {
  return Date.now() + useAppStore.getState().serverOffsetMs;
}

export function syncServerTime(iso: string): void {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return;
  useAppStore.setState({ serverOffsetMs: ms - Date.now() });
}
