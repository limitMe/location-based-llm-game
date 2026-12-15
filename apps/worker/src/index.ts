import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '@geo/db';
import { PgBossQueue } from '@geo/engine';
import { defaultThemeRegistry } from '@geo/themes';

function loadEnvFile(): void {
  const candidates = ['.env', fileURLToPath(new URL('../../../.env', import.meta.url))];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      (process as NodeJS.Process & { loadEnvFile?: (p?: string) => void }).loadEnvFile?.(candidate);
    } catch {
      // malformed .env is reported by the missing DATABASE_URL check below
    }
  }
}

function intEnv(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer`);
  }
  return parsed;
}

async function main(): Promise<void> {
  loadEnvFile();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl || databaseUrl === 'pglite' || databaseUrl.startsWith('pglite:')) {
    throw new Error(
      'The standalone Worker process requires DATABASE_URL pointing at PostgreSQL. ' +
        'Embedded PGlite mode runs the pg-boss worker inside the API process (INLINE_WORKER defaults to true).',
    );
  }
  const themes = defaultThemeRegistry;
  const database = await openDatabase({ databaseUrl });
  await database.migrate();
  const queue = new PgBossQueue({
    connectionString: databaseUrl,
    pollingIntervalSeconds: Math.max(0.5, intEnv(process.env.WORKER_POLL_SECONDS, 1, 'WORKER_POLL_SECONDS')),
  });
  await queue.start();
  const workers = await queue.startWorkers(
    {
      db: database.db,
      themes,
      onAttempt: (event) => {
        console.log(JSON.stringify(event));
      },
    },
    { reconcileMs: intEnv(process.env.WORKER_RECONCILE_MS, 10_000, 'WORKER_RECONCILE_MS') },
  );
  console.log(`[worker] pg-boss worker ready (driver=${database.driver})`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[worker] received ${signal}, shutting down`);
    try {
      await workers.stop();
      await queue.stop();
      await database.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
