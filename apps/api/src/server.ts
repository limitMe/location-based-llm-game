import { openDatabase } from '@geo/db';
import { PgBossQueue } from '@geo/engine';
import { defaultThemeRegistry } from '@geo/themes';
import { buildApp } from './app.js';
import { loadConfig, loadEnvFile } from './config.js';

async function main(): Promise<void> {
  loadEnvFile();
  const config = loadConfig();
  const database = await openDatabase({
    databaseUrl: config.databaseUrl,
    pgliteDataDir: config.pgliteDataDir,
  });

  try {
    await database.migrate();
    const queue = new PgBossQueue({
      ...(database.driver === 'pglite'
        ? { pglite: database.raw!.pglite! }
        : { connectionString: config.databaseUrl! }),
      pollingIntervalSeconds: 0.5,
    });
    await queue.start();
    const app = buildApp({ db: database.db, config, dispatcher: queue });

    // Embedded PGlite cannot be shared safely across OS processes, so the API
    // process also runs the pg-boss workers by default in local mode. With real
    // PostgreSQL the standalone `@geo/worker` process consumes the same queues
    // unless INLINE_WORKER=true is explicitly set.
    const runInlineWorker = config.inlineWorker ?? database.driver === 'pglite';
    let workers: { stop(): Promise<void> } | null = null;
    if (runInlineWorker) {
      workers = await queue.startWorkers(
        {
          db: database.db,
          themes: defaultThemeRegistry,
          onAttempt: (event) => app.log.info(event, 'model.attempt'),
        },
        { reconcileMs: 10_000 },
      );
    }

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      app.log.info({ signal }, 'shutting down');
      try {
        await workers?.stop();
        await app.close();
        await queue.stop();
        await database.close();
      } finally {
        process.exit(0);
      }
    };
    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));

    await app.listen({ host: config.host, port: config.port });
    app.log.info(
      { driver: database.driver, port: config.port, inlineWorker: runInlineWorker },
      'API ready',
    );
  } catch (error) {
    await database.close().catch(() => undefined);
    throw error;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
