import type { CSSProperties } from 'react';
import type { PlayerDTO, ThemePublicManifest } from '@geo/contracts';

/** Map the public theme manifest onto CSS custom properties. */
export function themeStyle(theme: ThemePublicManifest): CSSProperties {
  const c = theme.map.colors;
  const vars: Record<string, string> = {
    '--c-bg': c.background,
    '--c-surface': c.surface,
    '--c-ink': c.ink,
    '--c-muted': c.muted,
    '--c-accent': c.accent,
    '--c-line': c.line,
  };
  c.playerColors.forEach((color, index) => {
    vars[`--faction-${index}`] = color;
  });
  return vars as CSSProperties;
}

export function factionColor(
  theme: ThemePublicManifest,
  playerId: string | null | undefined,
  players: PlayerDTO[],
): string {
  if (!playerId) return theme.map.colors.muted;
  const index = players.findIndex((player) => player.id === playerId);
  if (index < 0) return theme.map.colors.muted;
  const colors = theme.map.colors.playerColors;
  return colors[index % colors.length] ?? theme.map.colors.muted;
}
