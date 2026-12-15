import { ApiError, type CreateSessionResponse, type PlayerDTO } from '@geo/contracts';
import { describeError, api } from './lib/api.js';
import {
  clearStoredDevice,
  loadStoredDevice,
  saveStoredDevice,
  type StoredDevice,
} from './lib/idb.js';
import { syncServerTime, useAppStore } from './store.js';

const REVOKED_NOTICE = '此设备已被撤销，请使用另一台可信设备的配对码重新绑定。';

function randomTag(): string {
  const bytes = new Uint8Array(2);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    bytes[0] = Math.floor(Math.random() * 256);
    bytes[1] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

function defaultDeviceLabel(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const base = /iPhone|Android|Mobile/i.test(ua) ? '手机' : '浏览器';
  return `${base}·${randomTag()}`;
}

async function createAndStoreDevice(gameId: string): Promise<StoredDevice> {
  const label = defaultDeviceLabel();
  const registered = await api.registerDevice({ gameId, label });
  const stored: StoredDevice = {
    gameId,
    deviceId: registered.deviceId,
    credential: registered.deviceCredential,
    label,
  };
  await saveStoredDevice(stored);
  return stored;
}

function applySession(session: CreateSessionResponse): void {
  api.setToken(session.token);
  syncServerTime(session.serverTime);
  useAppStore.setState({
    authStatus: 'ready',
    authError: null,
    token: session.token,
    sessionExpiresAt: Date.parse(session.expiresAt),
    device: { id: session.device.id, gameId: session.device.gameId, label: session.device.label },
    player: session.player,
    stateVersion: session.stateVersion,
  });
}

let bootstrap: { gameId: string; promise: Promise<void> } | null = null;
let refreshing: Promise<boolean> | null = null;
let revoking: Promise<void> | null = null;
let handlersRegistered = false;

function registerApiHandlers(): void {
  if (handlersRegistered) return;
  handlersRegistered = true;
  api.setHandlers({
    onDeviceRevoked: () => {
      void handleDeviceRevoked();
    },
    refreshSession,
  });
}

/** Idempotent per-page bootstrap: load or register a device, then exchange a session. */
export function ensureSession(gameId: string): Promise<void> {
  registerApiHandlers();
  const state = useAppStore.getState();
  if (state.authStatus === 'ready' && state.gameId === gameId) return Promise.resolve();
  if (bootstrap && bootstrap.gameId === gameId) return bootstrap.promise;
  const promise = runBootstrap(gameId).finally(() => {
    if (bootstrap?.promise === promise) bootstrap = null;
  });
  bootstrap = { gameId, promise };
  return promise;
}

export function retryBootstrap(gameId: string): Promise<void> {
  bootstrap = null;
  useAppStore.setState({ authStatus: 'idle', authError: null });
  return ensureSession(gameId);
}

async function runBootstrap(gameId: string): Promise<void> {
  useAppStore.setState({ gameId, authStatus: 'loading', authError: null });
  try {
    let stored = await loadStoredDevice(gameId);
    if (!stored) stored = await createAndStoreDevice(gameId);

    let session: CreateSessionResponse;
    try {
      session = await api.createSession({
        gameId,
        deviceId: stored.deviceId,
        deviceCredential: stored.credential,
      });
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === 'DEVICE_REVOKED' || error.code === 'UNAUTHENTICATED')
      ) {
        // The stored credential is unusable (revoked or stale). Rotate to a fresh
        // unbound device; an old fence is already consumed so only pairing can bind it.
        await clearStoredDevice(gameId).catch(() => undefined);
        stored = await createAndStoreDevice(gameId);
        session = await api.createSession({
          gameId,
          deviceId: stored.deviceId,
          deviceCredential: stored.credential,
        });
        useAppStore.setState({
          notice: error.code === 'DEVICE_REVOKED' ? REVOKED_NOTICE : null,
        });
      } else {
        throw error;
      }
    }
    applySession(session);
  } catch (error) {
    useAppStore.setState({
      authStatus: 'error',
      authError: describeError(error),
    });
  }
}

/** Exchange the stored device credential for a fresh short-lived session token. */
export function refreshSession(): Promise<boolean> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const gameId = useAppStore.getState().gameId;
    if (!gameId) return false;
    try {
      const stored = await loadStoredDevice(gameId);
      if (!stored) return false;
      const session = await api.createSession({
        gameId,
        deviceId: stored.deviceId,
        deviceCredential: stored.credential,
      });
      applySession(session);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'DEVICE_REVOKED') {
        await handleDeviceRevoked();
      }
      return false;
    }
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/**
 * React to device revocation: drop the in-memory session immediately, forget the
 * revoked credential, register a fresh unbound device and return to onboarding.
 */
export function handleDeviceRevoked(): Promise<void> {
  if (revoking) return revoking;
  revoking = (async () => {
    const state = useAppStore.getState();
    const gameId = state.gameId;
    if (!gameId) return;
    api.setToken(null);
    useAppStore.setState({
      // Show the loading screen while we register a fresh unbound device:
      // mounting onboarding before the new session exists would fire a claim
      // with no token and surface a spurious "session expired" error.
      authStatus: 'loading',
      authError: null,
      token: null,
      sessionExpiresAt: null,
      player: null,
      stateVersion: null,
      lastFix: null,
      selected: null,
      deviceSheetOpen: false,
      connection: 'idle',
      notice: REVOKED_NOTICE,
    });
    await clearStoredDevice(gameId).catch(() => undefined);
    try {
      const stored = await createAndStoreDevice(gameId);
      const session = await api.createSession({
        gameId,
        deviceId: stored.deviceId,
        deviceCredential: stored.credential,
      });
      applySession(session);
      // Notice survives applySession; only the next successful binding clears it.
      useAppStore.setState({ notice: REVOKED_NOTICE });
    } catch (error) {
      useAppStore.setState({ authStatus: 'error', authError: describeError(error) });
    }
  })().finally(() => {
    revoking = null;
  });
  return revoking;
}

/** Called after a successful claim or pairing redemption. */
export function applyBindingSuccess(player: PlayerDTO, stateVersion: number): void {
  useAppStore.setState({ player, stateVersion, notice: null, selected: null, drawerSnap: 'half' });
}
