import { ThemeRegistry } from './registry.js';
import { threeKingdomsTheme } from './themes/three-kingdoms.js';
import { zombieOutbreakTheme } from './themes/zombie-outbreak.js';

export * from './types.js';
export * from './calendar.js';
export * from './registry.js';
export { threeKingdomsTheme } from './themes/three-kingdoms.js';
export { zombieOutbreakTheme } from './themes/zombie-outbreak.js';
export { PUBLIC_THEMES, getPublicTheme } from './public.js';

export type KnownThemeId = 'three-kingdoms' | 'zombie-outbreak';

/** Minimal P0 registry: two theme packs, resolvable by exact version. */
export function createDefaultThemeRegistry(): ThemeRegistry {
  return new ThemeRegistry().register(threeKingdomsTheme).register(zombieOutbreakTheme);
}

export const defaultThemeRegistry = createDefaultThemeRegistry();
