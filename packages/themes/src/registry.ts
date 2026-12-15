import type { ThemePublicManifest } from '@geo/contracts';
import type { EntityKind, ThemeAttributeRule, ThemeDefinition } from './types.js';

export class ThemeNotFoundError extends Error {
  constructor(id: string, version?: string) {
    super(version ? `Theme "${id}@${version}" is not registered` : `Theme "${id}" is not registered`);
    this.name = 'ThemeNotFoundError';
  }
}

export class ThemeValidationError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Theme attribute validation failed: ${issues.join('; ')}`);
    this.name = 'ThemeValidationError';
    this.issues = issues;
  }
}

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((part) => Number(part));
  const pb = b.split('.').map((part) => Number(part));
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

/**
 * Registry of versioned theme packs. The engine resolves games by exact
 * (themeId, themeVersion); browsers only ever receive the public manifest.
 */
export class ThemeRegistry {
  private readonly byKey = new Map<string, ThemeDefinition>();
  private readonly latest = new Map<string, ThemeDefinition>();

  register(theme: ThemeDefinition): this {
    const { id, version } = theme.manifest;
    const key = `${id}@${version}`;
    if (this.byKey.has(key)) {
      throw new Error(`Theme "${key}" is already registered`);
    }
    this.byKey.set(key, theme);
    const current = this.latest.get(id);
    if (!current || compareVersions(version, current.manifest.version) > 0) {
      this.latest.set(id, theme);
    }
    return this;
  }

  get(id: string, version?: string): ThemeDefinition {
    const theme = version ? this.byKey.get(`${id}@${version}`) : this.latest.get(id);
    if (!theme) throw new ThemeNotFoundError(id, version);
    return theme;
  }

  tryGet(id: string, version?: string): ThemeDefinition | undefined {
    return version ? this.byKey.get(`${id}@${version}`) : this.latest.get(id);
  }

  list(): ThemeDefinition[] {
    return [...this.byKey.values()];
  }

  getPublicManifest(id: string, version?: string): ThemePublicManifest {
    // Return a deep copy so callers cannot mutate registered theme data.
    return structuredClone(this.get(id, version).manifest);
  }

  listPublicManifests(): ThemePublicManifest[] {
    return this.list().map((theme) => structuredClone(theme.manifest));
  }
}

const ATTRIBUTE_KEY_PATTERN = /^[a-z][a-zA-Z0-9]*$/;

/**
 * Validate and fill defaults for a flat numeric attributes dictionary.
 * Missing keys receive theme defaults; unknown keys, non-finite values,
 * fractional integers and out-of-range values are rejected (never clamped).
 */
export function normalizeThemeAttributes(
  theme: ThemeDefinition,
  kind: EntityKind,
  input: Record<string, number> | undefined | null,
): Record<string, number> {
  const rules = theme.attributes[kind];
  const ruleByKey = new Map<string, ThemeAttributeRule>(rules.map((rule) => [rule.key, rule]));
  const issues: string[] = [];
  const source = input ?? {};
  const output: Record<string, number> = {};

  for (const key of Object.keys(source)) {
    if (!ruleByKey.has(key)) {
      issues.push(`unknown ${kind} attribute "${key}" for theme ${theme.manifest.id}`);
    }
  }
  for (const rule of rules) {
    if (!ATTRIBUTE_KEY_PATTERN.test(rule.key)) {
      issues.push(`theme defines invalid attribute key "${rule.key}"`);
      continue;
    }
    const provided = Object.prototype.hasOwnProperty.call(source, rule.key);
    let value = provided ? source[rule.key] : rule.default;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push(`${kind}.${rule.key} must be a finite number`);
      continue;
    }
    if (rule.integer && !Number.isInteger(value)) {
      issues.push(`${kind}.${rule.key} must be an integer`);
    }
    if (rule.min !== undefined && value < rule.min) {
      issues.push(`${kind}.${rule.key} must be >= ${rule.min}`);
    }
    if (rule.max !== undefined && value > rule.max) {
      issues.push(`${kind}.${rule.key} must be <= ${rule.max}`);
    }
    value = value as number;
    output[rule.key] = value;
  }

  if (issues.length > 0) throw new ThemeValidationError(issues);
  // Preserve theme rule order.
  return Object.fromEntries(rules.map((rule) => [rule.key, output[rule.key]!]));
}
