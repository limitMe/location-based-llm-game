import type { GeoFix } from '../../store.js';

export class GeolocationFailure extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'GeolocationFailure';
    this.code = code;
  }
}

export function isSecureLocationContext(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.isSecureContext) return true;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function geolocationErrorCode(error: unknown): number {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === 'number') return code;
  }
  return 0;
}

export function requestCurrentFix(
  options: { timeoutMs?: number; maximumAgeMs?: number } = {},
): Promise<GeoFix> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      reject(new GeolocationFailure(0, '当前浏览器不支持地理定位'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
          capturedAt: Date.now(),
        });
      },
      (error) => {
        reject(new GeolocationFailure(error.code, error.message || '无法获取当前位置'));
      },
      {
        enableHighAccuracy: true,
        timeout: options.timeoutMs ?? 12_000,
        maximumAge: options.maximumAgeMs ?? 0,
      },
    );
  });
}

export async function getPermissionState(): Promise<PermissionState | 'unknown'> {
  try {
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) return 'unknown';
    const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
    return status.state;
  } catch {
    return 'unknown';
  }
}

export function permissionsApiSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.permissions?.query === 'function';
}
