import type { ThemeAttributeDef, ThemePublicManifest } from '@geo/contracts';

export type EntityKind = 'player' | 'city' | 'unit' | 'item';

export interface ThemeAttributeRule extends ThemeAttributeDef {
  integer: boolean;
  default: number;
  min?: number;
  max?: number;
}

export interface GameTimeStep {
  amount: number;
  unit: 'days' | 'months';
}

export interface FormattedGameTime {
  /** Canonical, sortable game-time value stored in the database. */
  gameTime: string;
  /** Theme-formatted display label, e.g. "初平元年 · 春". */
  label: string;
}

export interface ThemeCalendar {
  readonly id: string;
  parse(startAt: string): FormattedGameTime;
  format(gameTime: string): string;
  step(gameTime: string, step: GameTimeStep): FormattedGameTime;
}

export interface ThemePrompts {
  version: string;
  /** L1 rules prompt (server-only, never sent to browsers). */
  rules: string;
  /** Narration style guidance (server-only). */
  narration: string;
}

export interface ThemeDefinition {
  manifest: ThemePublicManifest;
  attributes: Record<EntityKind, ThemeAttributeRule[]>;
  calendar: ThemeCalendar;
  prompts: ThemePrompts;
  allowedOperations: readonly string[];
  invariants: readonly string[];
}
