import { z } from './zod.js';
import { IsoDateTimeSchema } from './primitives.js';

/** Redacted model profile summary. Never contains API key material. */
export const ModelProfileSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    provider: z.string(),
    baseUrl: z.string().nullable(),
    model: z.string(),
    timeoutSeconds: z.number().int().positive(),
    params: z.record(z.string(), z.unknown()),
    secretRef: z.string().nullable(),
    secretSource: z.enum(['env', 'vault', 'none']),
    secretConfigured: z.boolean(),
    enabled: z.boolean(),
  })
  .openapi('ModelProfileSummary');
export type ModelProfileSummary = z.infer<typeof ModelProfileSummarySchema>;

export const UsageMetricsSchema = z
  .object({
    attempts: z.number().int().nonnegative(),
    repairAttempts: z.number().int().nonnegative(),
    resolutionsSucceeded: z.number().int().nonnegative(),
    resolutionsFailed: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
    estimatedCostUsd: z.number().nonnegative().nullable(),
    avgDurationMs: z.number().nonnegative().nullable(),
  })
  .openapi('UsageMetrics');
export type UsageMetrics = z.infer<typeof UsageMetricsSchema>;

export const DailyUsageMetricsSchema = z
  .object({
    day: z.string(),
    attempts: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
    estimatedCostUsd: z.number().nonnegative().nullable(),
  })
  .openapi('DailyUsageMetrics');
export type DailyUsageMetrics = z.infer<typeof DailyUsageMetricsSchema>;

export const GameModelResponseSchema = z
  .object({
    profile: ModelProfileSummarySchema,
    metrics: UsageMetricsSchema,
    dailyUsage: z.array(DailyUsageMetricsSchema),
    serverTime: IsoDateTimeSchema,
  })
  .openapi('GameModelResponse');
export type GameModelResponse = z.infer<typeof GameModelResponseSchema>;
