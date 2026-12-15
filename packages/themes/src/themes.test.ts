import { describe, expect, it } from 'vitest';
import { ThemePublicManifestSchema } from '@geo/contracts';
import {
  PUBLIC_THEMES,
  ThemeNotFoundError,
  ThemeValidationError,
  addDays,
  addMonths,
  createDefaultThemeRegistry,
  defaultThemeRegistry,
  normalizeThemeAttributes,
  threeKingdomsCalendar,
  threeKingdomsTheme,
  zombieOutbreakCalendar,
  zombieOutbreakTheme,
  type ThemeDefinition,
} from './index.js';

describe('ThemeRegistry', () => {
  it('registers both P0 themes and resolves exact versions', () => {
    const registry = createDefaultThemeRegistry();
    expect(registry.list().map((t) => t.manifest.id).sort()).toEqual([
      'three-kingdoms',
      'zombie-outbreak',
    ]);
    expect(registry.get('three-kingdoms', '0.1.0').manifest.name).toBe('三国割据');
    expect(registry.get('zombie-outbreak').manifest.name).toBe('余烬据点');
    expect(() => registry.get('three-kingdoms', '9.9.9')).toThrow(ThemeNotFoundError);
    expect(() => registry.get('nope')).toThrow(ThemeNotFoundError);
    expect(registry.tryGet('nope')).toBeUndefined();
  });

  it('rejects duplicate registration and selects the highest semver as latest', () => {
    const registry = createDefaultThemeRegistry();
    expect(() => registry.register(threeKingdomsTheme)).toThrow(/already registered/);
    const newer: ThemeDefinition = {
      ...threeKingdomsTheme,
      manifest: { ...threeKingdomsTheme.manifest, version: '0.10.0' },
    };
    const lower: ThemeDefinition = {
      ...threeKingdomsTheme,
      manifest: { ...threeKingdomsTheme.manifest, version: '0.2.0' },
    };
    registry.register(newer).register(lower);
    expect(registry.get('three-kingdoms').manifest.version).toBe('0.10.0');
    expect(registry.get('three-kingdoms', '0.2.0').manifest.version).toBe('0.2.0');
  });

  it('returns deep-copied public manifests and never leaks server-only material', () => {
    const manifest = defaultThemeRegistry.getPublicManifest('three-kingdoms', '0.1.0');
    expect(ThemePublicManifestSchema.safeParse(manifest).success).toBe(true);
    manifest.name = 'mutated';
    expect(defaultThemeRegistry.getPublicManifest('three-kingdoms', '0.1.0').name).toBe('三国割据');

    for (const theme of [threeKingdomsTheme, zombieOutbreakTheme]) {
      const raw = JSON.stringify(theme.manifest);
      expect(raw).not.toContain('prompts');
      expect(raw).not.toContain('rules');
      expect(raw).not.toContain('invariants');
      expect(raw).not.toContain('allowedOperations');
      expect(theme.prompts.rules.length).toBeGreaterThan(20);
      expect(PUBLIC_THEMES.find((m) => m.id === theme.manifest.id)).toBeDefined();
    }
  });

  it('keeps public attribute labels aligned with server attribute rules', () => {
    for (const theme of [threeKingdomsTheme, zombieOutbreakTheme]) {
      for (const kind of ['player', 'city', 'unit', 'item'] as const) {
        const publicDefs = theme.manifest.attributes[kind];
        const rules = theme.attributes[kind];
        expect(publicDefs.map((d) => d.key)).toEqual(rules.map((r) => r.key));
        expect(publicDefs.map((d) => d.label)).toEqual(rules.map((r) => r.label));
      }
      for (const rule of theme.attributes.player) {
        expect(Number.isFinite(rule.default)).toBe(true);
        expect(Number.isInteger(rule.default)).toBe(true);
      }
    }
  });
});

describe('theme calendars', () => {
  it('formats and steps the three-kingdoms calendar by months', () => {
    const start = threeKingdomsCalendar.parse('190-01-01');
    expect(start).toEqual({ gameTime: '0190-01-01', label: '初平元年 · 春' });
    const summer = threeKingdomsCalendar.step(start.gameTime, { amount: 3, unit: 'months' });
    expect(summer).toEqual({ gameTime: '0190-04-01', label: '初平元年 · 夏' });
    const autumn = threeKingdomsCalendar.step(summer.gameTime, { amount: 3, unit: 'months' });
    expect(autumn.label).toBe('初平元年 · 秋');
    const winter = threeKingdomsCalendar.step(autumn.gameTime, { amount: 3, unit: 'months' });
    expect(winter.label).toBe('初平元年 · 冬');
    const nextYear = threeKingdomsCalendar.step(winter.gameTime, { amount: 3, unit: 'months' });
    expect(nextYear).toEqual({ gameTime: '0191-01-01', label: '初平2年 · 春' });
    expect(threeKingdomsCalendar.format('0194-05-01')).toBe('兴平元年 · 夏');
    expect(threeKingdomsCalendar.format('0195-08-01')).toBe('兴平二年 · 秋');
    expect(threeKingdomsCalendar.format('0196-11-01')).toBe('建安元年 · 冬');
    expect(threeKingdomsCalendar.format('0200-02-01')).toBe('建安5年 · 春');
    expect(threeKingdomsCalendar.format('0230-02-01')).toBe('公元230年 · 春');
    expect(threeKingdomsCalendar.step('0190-01-31', { amount: 1, unit: 'months' }).gameTime).toBe(
      '0190-02-28',
    );
    expect(threeKingdomsCalendar.step('0190-01-01', { amount: 45, unit: 'days' }).gameTime).toBe(
      '0190-02-15',
    );
    expect(() => threeKingdomsCalendar.parse('190-13-01')).toThrow();
    expect(() => threeKingdomsCalendar.step('0190-01-01', { amount: 0, unit: 'days' })).toThrow();
  });

  it('formats and steps the zombie-outbreak calendar by days since outbreak', () => {
    const start = zombieOutbreakCalendar.parse('2026-01-01');
    expect(start).toEqual({ gameTime: '2026-01-01', label: '爆发后第 0 天' });
    const week = zombieOutbreakCalendar.step(start.gameTime, { amount: 7, unit: 'days' });
    expect(week).toEqual({ gameTime: '2026-01-08', label: '爆发后第 7 天' });
    expect(zombieOutbreakCalendar.format('2026-03-02')).toBe('爆发后第 60 天');
    expect(zombieOutbreakCalendar.step('2026-12-28', { amount: 7, unit: 'days' })).toEqual({
      gameTime: '2027-01-04',
      label: '爆发后第 368 天',
    });
    expect(zombieOutbreakCalendar.step('2028-01-01', { amount: 1, unit: 'months' }).gameTime).toBe(
      '2028-02-01',
    );
  });

  it('handles month-end and leap years in date helpers', () => {
    expect(addMonths({ year: 2028, month: 1, day: 31 }, 1)).toEqual({
      year: 2028,
      month: 2,
      day: 29,
    });
    expect(addMonths({ year: 2026, month: 1, day: 31 }, 1)).toEqual({
      year: 2026,
      month: 2,
      day: 28,
    });
    expect(addMonths({ year: 190, month: 10, day: 15 }, 3)).toEqual({
      year: 191,
      month: 1,
      day: 15,
    });
    expect(addDays({ year: 2028, month: 2, day: 28 }, 1)).toEqual({
      year: 2028,
      month: 2,
      day: 29,
    });
    expect(addDays({ year: 2027, month: 12, day: 31 }, 1)).toEqual({
      year: 2028,
      month: 1,
      day: 1,
    });
  });
});

describe('theme attribute validation', () => {
  it('fills defaults and preserves rule order', () => {
    expect(normalizeThemeAttributes(threeKingdomsTheme, 'player', { prestige: 12 })).toEqual({
      experience: 0,
      prestige: 12,
    });
    expect(normalizeThemeAttributes(threeKingdomsTheme, 'unit', undefined)).toEqual({
      troops: 1000,
      loyalty: 70,
      valor: 60,
    });
    expect(normalizeThemeAttributes(zombieOutbreakTheme, 'city', {})).toEqual({
      defense: 50,
      ammo: 200,
      fuel: 100,
      food: 300,
      infectionRisk: 5,
    });
  });

  it('rejects unknown keys, non-finite values, fractions and out-of-range values without clamping', () => {
    const invalid = [
      [{ unknown: 1 }, /unknown player attribute "unknown"/],
      [{ experience: Number.POSITIVE_INFINITY }, /finite number/],
      [{ experience: 1.5 }, /must be an integer/],
      [{ experience: -1 }, /must be >= 0/],
      [null, null],
    ] as const;
    for (const [input, pattern] of invalid) {
      if (pattern === null) {
        expect(() => normalizeThemeAttributes(threeKingdomsTheme, 'player', input)).not.toThrow();
        continue;
      }
      try {
        normalizeThemeAttributes(threeKingdomsTheme, 'player', input as Record<string, number>);
        throw new Error('expected validation to fail');
      } catch (error) {
        expect(error).toBeInstanceOf(ThemeValidationError);
        expect((error as ThemeValidationError).issues.join(' ')).toMatch(pattern);
      }
    }
    try {
      normalizeThemeAttributes(threeKingdomsTheme, 'unit', {
        troops: 10,
        loyalty: 101,
        valor: 50,
      });
      throw new Error('expected validation to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(ThemeValidationError);
      expect((error as ThemeValidationError).issues[0]).toContain('<= 100');
    }
  });
});
