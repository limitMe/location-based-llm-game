import type { ThemePublicManifest } from '@geo/contracts';
import { threeKingdomsManifest, zombieOutbreakManifest } from './manifests.js';

/** Browser-safe entry point: manifests only. */
export const PUBLIC_THEMES: readonly ThemePublicManifest[] = [
  threeKingdomsManifest,
  zombieOutbreakManifest,
];

export function getPublicTheme(id: string, version?: string): ThemePublicManifest | undefined {
  return PUBLIC_THEMES.find((theme) => theme.id === id && (version === undefined || theme.version === version));
}

export { threeKingdomsManifest, zombieOutbreakManifest };
export type { ThemePublicManifest };
