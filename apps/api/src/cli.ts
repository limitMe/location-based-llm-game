import { readFileSync } from 'node:fs';
import { asc } from 'drizzle-orm';
import { games, openDatabase } from '@geo/db';
import { defaultThemeRegistry } from '@geo/themes';
import { loadEnvFile } from './config.js';
import { buildDemoSeed, seedGame } from './services/seed.js';

function usage(): void {
  console.log(`Usage: pnpm --filter @geo/api cli -- <command> [options]

Commands:
  migrate                         Apply SQL migrations
  seed-demo [--theme <id>] [--center <lat,lng>]
                                  Create a demo game (three-kingdoms | zombie-outbreak)
  init-game <path-to-json>        Create a game from an init-game JSON file
  list-games                      List games

Database selection is read from DATABASE_URL (PostgreSQL) or defaults to embedded
PGlite (PGLITE_DATA_DIR, or in-memory when unset).`);
}

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  return args[index + 1];
}

async function main(): Promise<void> {
  loadEnvFile();
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    usage();
    return;
  }

  const database = await openDatabase({
    databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
    pgliteDataDir: process.env.PGLITE_DATA_DIR?.trim() || undefined,
  });

  try {
    switch (command) {
      case 'migrate': {
        await database.migrate();
        console.log(`Migrations applied (${database.driver}).`);
        return;
      }
      case 'seed-demo': {
        await database.migrate();
        const themeArg = argValue(args, '--theme') ?? 'three-kingdoms';
        if (themeArg !== 'three-kingdoms' && themeArg !== 'zombie-outbreak') {
          throw new Error(`Unknown theme "${themeArg}". Use three-kingdoms or zombie-outbreak.`);
        }
        const centerArg = argValue(args, '--center');
        let center: { lat: number; lng: number } | undefined;
        if (centerArg) {
          const [latText, lngText] = centerArg.split(',');
          const lat = Number(latText);
          const lng = Number(lngText);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            throw new Error('--center must be formatted as lat,lng');
          }
          center = { lat, lng };
        }
        const seed = buildDemoSeed({ themeId: themeArg, ...(center ? { center } : {}) });
        const result = await seedGame(database.db, defaultThemeRegistry, seed);
        console.log(JSON.stringify(result, null, 2));
        console.log(`\nGame ID: ${result.gameId}`);
        console.log(`Open: http://localhost:5173/?game=${result.gameId}`);
        return;
      }
      case 'init-game': {
        const file = args[0];
        if (!file) throw new Error('init-game requires a JSON file path');
        await database.migrate();
        const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
        const result = await seedGame(database.db, defaultThemeRegistry, raw);
        console.log(JSON.stringify(result, null, 2));
        console.log(`\nGame ID: ${result.gameId}`);
        return;
      }
      case 'list-games': {
        await database.migrate();
        const rows = await database.db
          .select({
            id: games.id,
            title: games.title,
            themeId: games.themeId,
            themeVersion: games.themeVersion,
            phase: games.phase,
            turnNumber: games.turnNumber,
            stateVersion: games.stateVersion,
            gameTime: games.gameTime,
            createdAt: games.createdAt,
          })
          .from(games)
          .orderBy(asc(games.createdAt));
        console.log(JSON.stringify(rows, null, 2));
        return;
      }
      default:
        usage();
        process.exitCode = 1;
    }
  } finally {
    await database.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
