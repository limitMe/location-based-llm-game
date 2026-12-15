import { asc, eq } from 'drizzle-orm';
import { modelProfiles, type AppDb, type ModelProfileRow } from '@geo/db';
import type { ModelProfileSummary } from '@geo/contracts';
import type { ModelProfile, ModelProvider } from './providers.js';
import { FakeModelProvider } from './providers.js';
import { OpenAICompatibleProvider } from './openai.js';
import {
  createSecretResolver,
  validateSecretRef,
  type SecretDescriptor,
  type SecretResolver,
} from './secrets.js';

export const PROVIDER_PRESETS: Record<string, string | null> = {
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  'openai-compatible': null,
  fake: null,
};

export const PROFILE_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

export class ModelProfileError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface ModelProfileInput {
  id: string;
  name?: string;
  provider: string;
  baseUrl?: string;
  model: string;
  params?: Record<string, unknown>;
  timeoutSeconds?: number;
  secretRef?: string | null;
  enabled?: boolean;
}

export interface RedactedModelProfile extends ModelProfileSummary {
  createdAt?: string;
  updatedAt?: string;
}

const SENSITIVE_KEY_PATTERN = /^(api[-_]?key|secret([-_]?key)?|access[-_]?token|auth[-_]?token|password|authorization|cookie)$/i;

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key) || /api[-_]?key/i.test(key) || /secret/i.test(key);
}

/** Remove accidental secret-like entries before persisting/returning params. */
export function sanitizeProfileParams(params: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (isSensitiveKey(key)) continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = sanitizeProfileParams(value as Record<string, unknown>);
    } else if (Array.isArray(value)) {
      out[key] = value.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? sanitizeProfileParams(item as Record<string, unknown>)
          : item,
      );
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function providerRequiresApiKey(provider: string, params: Record<string, unknown> = {}): boolean {
  if (provider === 'fake') return false;
  if (params.requireApiKey === true) return true;
  if (params.requireApiKey === false) return false;
  return provider === 'openai' || provider === 'deepseek' || provider === 'openrouter';
}

export function resolveProfileBaseUrl(provider: string, baseUrl?: string | null): string | null {
  if (provider === 'fake') return null;
  const trimmed = (baseUrl ?? '').trim();
  if (trimmed.length > 0) return trimmed.replace(/\/+$/, '');
  const preset = PROVIDER_PRESETS[provider];
  return preset ? preset.replace(/\/+$/, '') : null;
}

function metadataSecretResolver(db: AppDb): SecretResolver {
  // describe() never decrypts vault rows and never needs the master key; env
  // metadata reads process.env so CLI/API listings show configured status.
  return createSecretResolver({ db, env: process.env, masterKey: process.env.MODEL_SECRET_KEY });
}

async function toRedactedWithSecret(
  db: AppDb,
  row: ModelProfileRow,
  secrets?: SecretResolver,
): Promise<RedactedModelProfile> {
  const resolver = secrets ?? metadataSecretResolver(db);
  const secret = await resolver.describe(row.secretRef);
  return toRedacted(row, secret);
}

function toRedacted(row: ModelProfileRow, secret?: SecretDescriptor): RedactedModelProfile {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    baseUrl: row.baseUrl ? row.baseUrl : null,
    model: row.model,
    timeoutSeconds: row.timeoutSeconds,
    params: sanitizeProfileParams(row.params ?? {}),
    secretRef: row.secretRef,
    secretSource: secret?.source ?? (row.secretRef ? (row.secretRef.startsWith('env:') ? 'env' : 'vault') : 'none'),
    secretConfigured: secret ? secret.configured : false,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function upsertModelProfile(
  db: AppDb,
  input: ModelProfileInput,
  now: Date = new Date(),
): Promise<RedactedModelProfile> {
  const id = input.id.trim();
  if (!PROFILE_ID_PATTERN.test(id)) {
    throw new Error('Model profile id must match /^[A-Za-z0-9_.-]{1,64}$/');
  }
  const provider = input.provider.trim();
  if (!provider) throw new Error('Model profile provider is required');
  const model = input.model.trim();
  if (!model) throw new Error('Model profile model is required');
  if (input.secretRef !== undefined && input.secretRef !== null && input.secretRef !== '') {
    validateSecretRef(input.secretRef);
  }
  const timeoutSeconds = input.timeoutSeconds ?? 60;
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 600) {
    throw new Error('Model profile timeoutSeconds must be an integer in 1..600');
  }
  const params = sanitizeProfileParams(input.params ?? {});
  const baseUrl = resolveProfileBaseUrl(provider, input.baseUrl);
  if (!baseUrl && provider !== 'fake') {
    throw new Error(
      `Model profile provider "${provider}" requires baseUrl (known presets: openai, deepseek, openrouter, openai-compatible)`,
    );
  }
  const secretRef =
    input.secretRef === undefined || input.secretRef === '' ? null : input.secretRef;
  const name = input.name?.trim() || id;
  const enabled = input.enabled ?? true;

  const [existing] = await db
    .select()
    .from(modelProfiles)
    .where(eq(modelProfiles.id, id))
    .limit(1);

  if (existing) {
    const [updated] = await db
      .update(modelProfiles)
      .set({
        name,
        provider,
        baseUrl: baseUrl ?? '',
        model,
        params,
        timeoutSeconds,
        secretRef,
        enabled,
        updatedAt: now,
      })
      .where(eq(modelProfiles.id, id))
      .returning();
    return toRedactedWithSecret(db, updated!);
  }

  const [row] = await db
    .insert(modelProfiles)
    .values({
      id,
      name,
      provider,
      baseUrl: baseUrl ?? '',
      model,
      params,
      timeoutSeconds,
      secretRef,
      enabled,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return toRedactedWithSecret(db, row!);
}

export async function getModelProfile(db: AppDb, id: string): Promise<RedactedModelProfile | null> {
  const [row] = await db.select().from(modelProfiles).where(eq(modelProfiles.id, id)).limit(1);
  return row ? toRedactedWithSecret(db, row) : null;
}

export async function listModelProfiles(db: AppDb): Promise<RedactedModelProfile[]> {
  const rows = await db.select().from(modelProfiles).orderBy(asc(modelProfiles.id));
  const out: RedactedModelProfile[] = [];
  for (const row of rows) out.push(await toRedactedWithSecret(db, row));
  return out;
}

export async function deleteModelProfile(db: AppDb, id: string): Promise<boolean> {
  const existing = await db
    .select({ id: modelProfiles.id })
    .from(modelProfiles)
    .where(eq(modelProfiles.id, id))
    .limit(1);
  if (existing.length === 0) return false;
  await db.delete(modelProfiles).where(eq(modelProfiles.id, id));
  return true;
}

export interface ResolvedModelProfile {
  profile: ModelProfile;
  summary: RedactedModelProfile;
  isFake: boolean;
  secret: SecretDescriptor;
}

export function fakeProfileSummary(profileId?: string | null): RedactedModelProfile {
  const id = profileId && profileId.trim().length > 0 ? profileId : 'fake-default';
  return {
    id,
    name: 'Fake Model Provider (deterministic)',
    provider: 'fake',
    baseUrl: null,
    model: id,
    timeoutSeconds: 60,
    params: { deterministic: true },
    secretRef: null,
    secretSource: 'none',
    secretConfigured: true,
    enabled: true,
  };
}

export async function resolveModelProfile(
  db: AppDb,
  profileId: string | null | undefined,
  secrets: SecretResolver,
): Promise<ResolvedModelProfile> {
  if (!profileId || profileId.trim() === '') {
    const summary = fakeProfileSummary(profileId);
    return {
      profile: { id: summary.id, provider: 'fake', model: summary.model, params: { deterministic: true } },
      summary,
      isFake: true,
      secret: { ref: null, source: 'none', configured: true },
    };
  }

  const [row] = await db.select().from(modelProfiles).where(eq(modelProfiles.id, profileId)).limit(1);
  if (!row) {
    if (profileId.startsWith('fake')) {
      const summary = fakeProfileSummary(profileId);
      return {
        profile: { id: summary.id, provider: 'fake', model: summary.model, params: { deterministic: true } },
        summary,
        isFake: true,
        secret: { ref: null, source: 'none', configured: true },
      };
    }
    throw new ModelProfileError(
      'MODEL_PROFILE_NOT_FOUND',
      `Model profile "${profileId}" is not registered`,
    );
  }
  if (!row.enabled) {
    throw new ModelProfileError('MODEL_PROFILE_DISABLED', `Model profile "${profileId}" is disabled`);
  }

  const secret = await secrets.describe(row.secretRef);
  let apiKey: string | undefined;
  if (row.secretRef) {
    const value = await secrets.getSecret(row.secretRef);
    if (value) apiKey = value;
  }
  const params = sanitizeProfileParams(row.params ?? {});
  if (providerRequiresApiKey(row.provider, params) && !apiKey) {
    throw new ModelProfileError(
      'MODEL_SECRET_MISSING',
      `Model profile "${row.id}" requires an API key but secretRef "${row.secretRef ?? '(none)'}" is not configured`,
    );
  }
  const baseUrlForSummary = resolveProfileBaseUrl(row.provider, row.baseUrl);
  const summary = toRedacted(row, secret);
  summary.baseUrl = baseUrlForSummary;
  // Preserve resolved source if describe returned fallback values.
  if (secret.source !== 'none') summary.secretSource = secret.source;
  summary.secretConfigured = secret.configured;

  const profile: ModelProfile = {
    id: row.id,
    provider: row.provider,
    model: row.model,
    ...(baseUrlForSummary ? { baseUrl: baseUrlForSummary } : {}),
    params,
    timeoutSeconds: row.timeoutSeconds,
    secretRef: row.secretRef,
    ...(apiKey ? { apiKey } : {}),
  };
  return {
    profile,
    summary,
    isFake: row.provider === 'fake',
    secret,
  };
}

export function createProviderForProfile(
  profile: ModelProfile,
  options: { fetchImpl?: typeof fetch } = {},
): ModelProvider {
  if (profile.provider === 'fake') return new FakeModelProvider();
  return new OpenAICompatibleProvider({
    name: profile.provider,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
}
