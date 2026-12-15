import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { modelSecrets, type AppDb } from '@geo/db';

export type SecretSource = 'env' | 'vault' | 'none';

export interface ParsedSecretRef {
  source: 'env' | 'vault';
  name: string;
}

export interface SecretDescriptor {
  ref: string | null;
  source: SecretSource;
  configured: boolean;
  updatedAt?: string;
  rotatedAt?: string;
  last4?: string | null;
  keyVersion?: number;
}

export interface SecretResolver {
  getSecret(ref: string): Promise<string | null>;
  describe(ref: string | null): Promise<SecretDescriptor>;
}

export interface VaultSecretMetadata {
  ref: string;
  last4: string | null;
  keyVersion: number;
  createdAt: string;
  updatedAt: string;
  rotatedAt: string | null;
}

const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VAULT_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Parse a secretRef. Supported forms:
 *   env:ENV_VAR_NAME     -> read process.env / provided env object
 *   vault:entry-name     -> read encrypted model_secrets row
 */
export function parseSecretRef(ref: string): ParsedSecretRef {
  if (ref.startsWith('env:')) {
    const name = ref.slice(4);
    if (!ENV_NAME_PATTERN.test(name)) {
      throw new Error(`Invalid env secretRef "${ref}": expected env:ENV_VAR_NAME`);
    }
    return { source: 'env', name };
  }
  if (ref.startsWith('vault:')) {
    const name = ref.slice(6);
    if (!VAULT_NAME_PATTERN.test(name)) {
      throw new Error(`Invalid vault secretRef "${ref}": expected vault:name`);
    }
    return { source: 'vault', name };
  }
  throw new Error(`Invalid secretRef "${ref}": expected env:NAME or vault:name`);
}

export function validateSecretRef(ref: string): void {
  parseSecretRef(ref);
}

export function vaultNameFromRef(ref: string): string {
  const parsed = parseSecretRef(ref);
  if (parsed.source !== 'vault') {
    throw new Error(`Secret "${ref}" is not a vault secret`);
  }
  return parsed.name;
}

function deriveMasterKey(masterKey: string): Buffer {
  const trimmed = masterKey.trim();
  if (!trimmed) throw new Error('MODEL_SECRET_KEY is empty');
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
  try {
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === 32) return decoded;
  } catch {
    // fall through to scrypt derivation
  }
  return scryptSync(trimmed, 'geo-game-model-secrets-v1', 32);
}

export interface EncryptedSecret {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
  last4: string | null;
}

export function encryptSecret(plaintext: string, masterKey: string): EncryptedSecret {
  if (!plaintext) throw new Error('Secret value must not be empty');
  const key = deriveMasterKey(masterKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyVersion: 1,
    last4: plaintext.length >= 4 ? plaintext.slice(-4) : null,
  };
}

export function decryptSecret(
  encrypted: { ciphertext: string; iv: string; authTag: string },
  masterKey: string,
): string {
  const key = deriveMasterKey(masterKey);
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(encrypted.iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(encrypted.authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export async function setVaultSecret(
  db: AppDb,
  ref: string,
  value: string,
  masterKey: string,
  now: Date = new Date(),
): Promise<VaultSecretMetadata> {
  const name = vaultNameFromRef(ref);
  const encrypted = encryptSecret(value, masterKey);
  const [existing] = await db
    .select()
    .from(modelSecrets)
    .where(eq(modelSecrets.ref, name))
    .limit(1);
  if (existing) {
    await db
      .update(modelSecrets)
      .set({
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        keyVersion: encrypted.keyVersion,
        last4: encrypted.last4,
        updatedAt: now,
        rotatedAt: now,
      })
      .where(eq(modelSecrets.ref, name));
    return {
      ref: ref,
      last4: encrypted.last4,
      keyVersion: encrypted.keyVersion,
      createdAt: existing.createdAt.toISOString(),
      updatedAt: now.toISOString(),
      rotatedAt: now.toISOString(),
    };
  }
  await db.insert(modelSecrets).values({
    ref: name,
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    authTag: encrypted.authTag,
    keyVersion: encrypted.keyVersion,
    last4: encrypted.last4,
    createdAt: now,
    updatedAt: now,
    rotatedAt: null,
  });
  return {
    ref,
    last4: encrypted.last4,
    keyVersion: encrypted.keyVersion,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    rotatedAt: null,
  };
}

/** Rotating a secret writes a new ciphertext and marks rotatedAt. */
export const rotateVaultSecret = setVaultSecret;

export async function deleteVaultSecret(db: AppDb, ref: string): Promise<boolean> {
  const name = vaultNameFromRef(ref);
  const existing = await db
    .select({ ref: modelSecrets.ref })
    .from(modelSecrets)
    .where(eq(modelSecrets.ref, name))
    .limit(1);
  if (existing.length === 0) return false;
  await db.delete(modelSecrets).where(eq(modelSecrets.ref, name));
  return true;
}

export async function listVaultSecrets(db: AppDb): Promise<VaultSecretMetadata[]> {
  const rows = await db.select().from(modelSecrets).orderBy(asc(modelSecrets.ref));
  return rows.map((row) => ({
    ref: `vault:${row.ref}`,
    last4: row.last4,
    keyVersion: row.keyVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    rotatedAt: row.rotatedAt ? row.rotatedAt.toISOString() : null,
  }));
}

export async function getVaultSecret(
  db: AppDb,
  ref: string,
  masterKey: string | undefined,
): Promise<string | null> {
  const name = vaultNameFromRef(ref);
  const [row] = await db
    .select()
    .from(modelSecrets)
    .where(eq(modelSecrets.ref, name))
    .limit(1);
  if (!row) return null;
  if (!masterKey || masterKey.trim() === '') {
    throw new Error(
      'MODEL_SECRET_KEY is required to decrypt vault secrets (set it in the server/worker environment)',
    );
  }
  return decryptSecret(row, masterKey);
}

export function createSecretResolver(options: {
  db: AppDb;
  env?: NodeJS.ProcessEnv;
  masterKey?: string;
}): SecretResolver {
  const env = options.env ?? process.env;
  const masterKey = options.masterKey ?? env.MODEL_SECRET_KEY;

  return {
    async getSecret(ref: string): Promise<string | null> {
      const parsed = parseSecretRef(ref);
      if (parsed.source === 'env') {
        const value = env[parsed.name];
        return value !== undefined && value.trim() !== '' ? value : null;
      }
      return getVaultSecret(options.db, ref, masterKey);
    },

    async describe(ref: string | null): Promise<SecretDescriptor> {
      if (!ref) {
        return { ref: null, source: 'none', configured: false };
      }
      const parsed = parseSecretRef(ref);
      if (parsed.source === 'env') {
        const value = env[parsed.name];
        return {
          ref,
          source: 'env',
          configured: value !== undefined && value.trim() !== '',
        };
      }
      const [row] = await options.db
        .select({
          ref: modelSecrets.ref,
          last4: modelSecrets.last4,
          keyVersion: modelSecrets.keyVersion,
          updatedAt: modelSecrets.updatedAt,
          rotatedAt: modelSecrets.rotatedAt,
        })
        .from(modelSecrets)
        .where(eq(modelSecrets.ref, parsed.name))
        .limit(1);
      if (!row) {
        return { ref, source: 'vault', configured: false };
      }
      return {
        ref,
        source: 'vault',
        configured: true,
        last4: row.last4,
        keyVersion: row.keyVersion,
        updatedAt: row.updatedAt.toISOString(),
        ...(row.rotatedAt ? { rotatedAt: row.rotatedAt.toISOString() } : {}),
      };
    },
  };
}
