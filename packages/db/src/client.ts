import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzleNodePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { Pool } from 'pg';
import * as schema from './schema.js';

export type AppDb = NodePgDatabase<typeof schema>;

export interface DatabaseHandle {
  db: AppDb;
  driver: 'postgres' | 'pglite';
  /** Underlying PGlite instance when driver === 'pglite' (used by pg-boss adapter). */
  raw?: { pglite?: PGlite };
  migrate(): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

export function listMigrationFiles(dir: string = DEFAULT_MIGRATIONS_DIR): string[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));
}

interface RawExecutor {
  exec(sqlText: string): Promise<unknown>;
  query(sqlText: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

async function applyMigrations(executor: RawExecutor, dir: string): Promise<string[]> {
  await executor.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  );
  const applied = new Set(
    (await executor.query('SELECT name FROM schema_migrations')).rows.map((row) => String(row.name)),
  );
  const appliedNow: string[] = [];
  for (const file of listMigrationFiles(dir)) {
    if (applied.has(file)) continue;
    const sqlText = readFileSync(path.join(dir, file), 'utf8');
    await executor.exec('BEGIN');
    try {
      await executor.exec(sqlText);
      await executor.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await executor.exec('COMMIT');
      appliedNow.push(file);
    } catch (error) {
      await executor.exec('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${(error as Error).message}`, { cause: error });
    }
  }
  return appliedNow;
}

export async function runMigrations(pool: Pool, dir: string = DEFAULT_MIGRATIONS_DIR): Promise<string[]> {
  const client = await pool.connect();
  try {
    return await applyMigrations(
      {
        exec: async (sqlText) => {
          await client.query(sqlText);
        },
        query: async (sqlText, params) => {
          const result = await client.query(sqlText, params as never[] | undefined);
          return { rows: result.rows as Array<Record<string, unknown>> };
        },
      },
      dir,
    );
  } finally {
    client.release();
  }
}

export async function runPgliteMigrations(pglite: PGlite, dir: string = DEFAULT_MIGRATIONS_DIR): Promise<string[]> {
  return applyMigrations(
    {
      exec: async (sqlText) => {
        await pglite.exec(sqlText);
      },
      query: async (sqlText, params) => {
        const result = await pglite.query<Record<string, unknown>>(sqlText, params);
        return { rows: result.rows };
      },
    },
    dir,
  );
}

export async function createPostgresDatabase(options: {
  connectionString: string;
  max?: number;
}): Promise<DatabaseHandle> {
  const pool = new Pool({ connectionString: options.connectionString, max: options.max ?? 10 });
  const db = drizzleNodePg(pool, { schema });
  return {
    db,
    driver: 'postgres',
    migrate: async () => {
      await runMigrations(pool);
    },
    close: async () => {
      await pool.end();
    },
  };
}

/**
 * Embedded PGlite (PostgreSQL compiled to WASM) for local demos and tests.
 * Same schema, same SQL migrations, same Drizzle queries as real PostgreSQL.
 */
export async function createPgliteDatabase(dataDir?: string): Promise<DatabaseHandle> {
  if (dataDir && dataDir !== 'memory') {
    mkdirSync(dataDir, { recursive: true });
  }
  const pglite = dataDir && dataDir !== 'memory' ? new PGlite(dataDir) : new PGlite();
  await pglite.waitReady;
  const db = drizzlePglite(pglite, { schema }) as unknown as AppDb;
  return {
    db,
    driver: 'pglite',
    raw: { pglite },
    migrate: async () => {
      await runPgliteMigrations(pglite);
    },
    close: async () => {
      await pglite.close();
    },
  };
}

export interface DatabaseConfig {
  /** DATABASE_URL for PostgreSQL, or omitted/"pglite" to use embedded PGlite. */
  databaseUrl?: string;
  /** Directory for embedded PGlite (defaults to in-memory when unset). */
  pgliteDataDir?: string;
}

export async function openDatabase(config: DatabaseConfig): Promise<DatabaseHandle> {
  const url = config.databaseUrl?.trim();
  if (!url || url === 'pglite' || url.startsWith('pglite:')) {
    const dir = config.pgliteDataDir ?? (url?.startsWith('pglite:') ? url.slice('pglite:'.length) : undefined);
    return createPgliteDatabase(dir && dir.length > 0 ? dir : undefined);
  }
  return createPostgresDatabase({ connectionString: url });
}
