import { z } from './zod.js';

export const ThemeTermsSchema = z
  .object({
    player: z.string(),
    playerRank: z.string(),
    city: z.string(),
    unit: z.string(),
    item: z.string(),
    capital: z.string(),
    trustedDevice: z.string(),
    turn: z.string(),
    gameTime: z.string(),
    world: z.string(),
  })
  .openapi('ThemeTerms');

export const ThemeUnitTypeSchema = z
  .object({
    id: z.string(),
    label: z.string(),
  })
  .openapi('ThemeUnitType');

export const ThemeRaritySchema = z
  .object({
    id: z.string(),
    label: z.string(),
    color: z.string().optional(),
  })
  .openapi('ThemeRarity');

export const ThemeAttributeDefSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-zA-Z0-9]*$/),
    label: z.string(),
    unit: z.string().optional(),
    description: z.string().optional(),
    integer: z.boolean().optional(),
  })
  .openapi('ThemeAttributeDef');

export const ThemeAttributesSchema = z
  .object({
    player: z.array(ThemeAttributeDefSchema),
    city: z.array(ThemeAttributeDefSchema),
    unit: z.array(ThemeAttributeDefSchema),
    item: z.array(ThemeAttributeDefSchema),
  })
  .openapi('ThemeAttributes');

export const ThemeMapColorsSchema = z
  .object({
    background: z.string(),
    surface: z.string(),
    ink: z.string(),
    muted: z.string(),
    accent: z.string(),
    line: z.string(),
    playerColors: z.array(z.string()).min(2),
  })
  .openapi('ThemeMapColors');

export const ThemeMapSchema = z
  .object({
    styleUrl: z.string().min(1),
    attribution: z.string(),
    skin: z.enum(['parchment', 'night']),
    colors: ThemeMapColorsSchema,
  })
  .openapi('ThemeMap');

/**
 * Public subset of a theme pack. Safe to ship to browsers: no prompts,
 * no invariants and no server-only schema bounds.
 */
export const ThemePublicManifestSchema = z
  .object({
    id: z.string(),
    version: z.string(),
    name: z.string(),
    tagline: z.string(),
    terms: ThemeTermsSchema,
    unitTypes: z.array(ThemeUnitTypeSchema),
    rarities: z.array(ThemeRaritySchema),
    attributes: ThemeAttributesSchema,
    map: ThemeMapSchema,
  })
  .openapi('ThemePublicManifest');

export type ThemeTerms = z.infer<typeof ThemeTermsSchema>;
export type ThemeUnitType = z.infer<typeof ThemeUnitTypeSchema>;
export type ThemeRarity = z.infer<typeof ThemeRaritySchema>;
export type ThemeAttributeDef = z.infer<typeof ThemeAttributeDefSchema>;
export type ThemeAttributes = z.infer<typeof ThemeAttributesSchema>;
export type ThemeMap = z.infer<typeof ThemeMapSchema>;
export type ThemePublicManifest = z.infer<typeof ThemePublicManifestSchema>;
