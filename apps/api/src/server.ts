import { openDatabase } from '@geo/db';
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
    const app = buildApp({ db: database.db, config });

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      app.log.info({ signal }, 'shutting down');
      try {
        await app.close();
        await database.close();
      } finally {
        process.exit(0);
      }
    };
    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));

    await app.listen({ host: config.host, port: config.port });
    app.log.info({ driver: database.driver, port: config.port }, 'API ready');
  } catch (error) {
    await database.close().catch(() => undefined);
    throw error;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
