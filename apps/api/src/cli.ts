import { readFileSync } from 'node:fs';
import { asc, eq } from 'drizzle-orm';
import { games, openDatabase } from '@geo/db';
import {
  deleteModelProfile,
  deleteVaultSecret,
  getAuditTrail,
  getDailyUsageMetrics,
  getGameUsageMetrics,
  getModelProfile,
  getOverallUsageMetrics,
  listModelProfiles,
  listVaultSecrets,
  parseSecretRef,
  PgBossQueue,
  retryFailedTurn,
  rotateVaultSecret,
  setVaultSecret,
  upsertModelProfile,
} from '@geo/engine';
import { defaultThemeRegistry } from '@geo/themes';
import { loadEnvFile } from './config.js';
import { buildDemoSeed, seedGame } from './services/seed.js';

function usage(): void {
  console.log(`Usage: pnpm --filter @geo/api cli -- <command> [options]

Commands:
  migrate                         Apply SQL migrations
  seed-demo [--theme <id>] [--center <lat,lng>] [--model-profile <id>]
                                  Create a demo game (three-kingdoms | zombie-outbreak)
  init-game <path-to-json>        Create a game from an init-game JSON file
  list-games                      List games
  set-model-profile <gameId> <profileId|none>
                                  Bind a registered ModelProfile to a game (or revert to fake)
  retry-turn <gameId> [turn]      Retry a FAILED turn from its frozen input snapshot

  model-profile set --id <id> --provider <openai|deepseek|openrouter|openai-compatible|fake>
                    --model <model> [--base-url <url>] [--secret-ref env:KEY|vault:name]
                    [--timeout-seconds 60] [--params '<json>'] [--name <label>] [--disabled]
  model-profile list
  model-profile show <id>
  model-profile delete <id>

  model-secret set <env:VAR|vault:name> --from-env <VAR> | --stdin
  model-secret rotate <vault:name> --from-env <VAR> | --stdin
  model-secret list
  model-secret delete <vault:name>

  audit <gameId> [turn]           Print full resolution attempts (prompt/raw/errors/tokens/cost)
  metrics [gameId] [--days 14]    Print token/cost metrics (per game or global)

Database selection is read from DATABASE_URL (PostgreSQL) or defaults to embedded
PGlite (PGLITE_DATA_DIR, or in-memory when unset).
Vault secrets require MODEL_SECRET_KEY in the environment (≥16 chars or 32-byte hex/base64).`);
}

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  return args[index + 1];
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function requireArg(args: string[], flag: string): string {
  const value = argValue(args, flag);
  if (!value) throw new Error(`Missing required option ${flag}`);
  return value;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

function requireMasterKey(): string {
  const key = process.env.MODEL_SECRET_KEY?.trim();
  if (!key) {
    throw new Error(
      'MODEL_SECRET_KEY is required for vault secrets. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64url\'))"',
    );
  }
  return key;
}

async function resolveSecretValue(args: string[]): Promise<string> {
  if (hasFlag(args, '--from-env')) {
    const envName = requireArg(args, '--from-env');
    const value = process.env[envName];
    if (!value) throw new Error(`Environment variable ${envName} is not set or empty`);
    return value;
  }
  if (hasFlag(args, '--stdin')) {
    const value = await readStdin();
    if (!value) throw new Error('No secret value received on stdin');
    return value;
  }
  if (hasFlag(args, '--value')) {
    return requireArg(args, '--value');
  }
  throw new Error('Provide secret value via --from-env <VAR>, --stdin, or --value <value>');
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
        const modelProfileArg = argValue(args, '--model-profile');
        const seed = buildDemoSeed({ themeId: themeArg, ...(center ? { center } : {}) });
        if (modelProfileArg) {
          seed.config = {
            ...seed.config,
            modelProfileId: modelProfileArg === 'none' ? null : modelProfileArg,
          };
        }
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
            deadlineAt: games.deadlineAt,
            createdAt: games.createdAt,
          })
          .from(games)
          .orderBy(asc(games.createdAt));
        console.log(JSON.stringify(rows, null, 2));
        return;
      }
      case 'set-model-profile': {
        await database.migrate();
        const gameId = args[0];
        const profileArg = args[1];
        if (!gameId || !profileArg) {
          throw new Error('set-model-profile requires <gameId> <profileId|none>');
        }
        const [game] = await database.db
          .select()
          .from(games)
          .where(eq(games.id, gameId))
          .limit(1);
        if (!game) throw new Error(`Game ${gameId} not found`);
        const profileId = profileArg === 'none' ? null : profileArg;
        if (profileId) {
          const profile = await getModelProfile(database.db, profileId);
          if (!profile) throw new Error(`Model profile "${profileId}" is not registered`);
        }
        const now = new Date();
        const [updated] = await database.db
          .update(games)
          .set({
            config: { ...game.config, modelProfileId: profileId },
            updatedAt: now,
          })
          .where(eq(games.id, gameId))
          .returning({ id: games.id, config: games.config });
        console.log(
          JSON.stringify(
            { gameId: updated!.id, modelProfileId: updated!.config.modelProfileId },
            null,
            2,
          ),
        );
        return;
      }
      case 'model-profile': {
        await database.migrate();
        const sub = args[0];
        const rest = args.slice(1);
        if (sub === 'set') {
          const id = argValue(rest, '--id') ?? rest.find((arg) => !arg.startsWith('--'));
          if (!id) throw new Error('model-profile set requires --id <id>');
          const provider = requireArg(rest, '--provider');
          const model = requireArg(rest, '--model');
          const paramsArg = argValue(rest, '--params');
          let params: Record<string, unknown> = {};
          if (paramsArg) {
            let rawParams = paramsArg;
            if (paramsArg.startsWith('@')) {
              rawParams = readFileSync(paramsArg.slice(1), 'utf8');
            }
            let parsed: unknown;
            try {
              parsed = JSON.parse(rawParams);
            } catch {
              // PowerShell/cmd may strip double quotes from inline JSON; quote
              // bare object keys once and retry (numbers/booleans still parse).
              const repaired = rawParams.replace(
                /([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g,
                '$1"$2":',
              );
              try {
                parsed = JSON.parse(repaired);
              } catch (error) {
                throw new Error(
                  `--params must be valid JSON (or use --params @path/to/params.json): ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                );
              }
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              throw new Error('--params must be a JSON object');
            }
            params = parsed as Record<string, unknown>;
          }
          const timeoutArg = argValue(rest, '--timeout-seconds');
          const secretRef = argValue(rest, '--secret-ref');
          const name = argValue(rest, '--name');
          const baseUrl = argValue(rest, '--base-url');
          const result = await upsertModelProfile(database.db, {
            id,
            provider,
            model,
            ...(name ? { name } : {}),
            ...(baseUrl ? { baseUrl } : {}),
            ...(secretRef !== undefined ? { secretRef } : {}),
            ...(timeoutArg !== undefined ? { timeoutSeconds: Number(timeoutArg) } : {}),
            params,
            ...(hasFlag(rest, '--disabled') ? { enabled: false } : {}),
          });
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        if (sub === 'list') {
          console.log(JSON.stringify(await listModelProfiles(database.db), null, 2));
          return;
        }
        if (sub === 'show') {
          const id = rest[0];
          if (!id) throw new Error('model-profile show requires <id>');
          const profile = await getModelProfile(database.db, id);
          if (!profile) throw new Error(`Model profile "${id}" not found`);
          console.log(JSON.stringify(profile, null, 2));
          return;
        }
        if (sub === 'delete') {
          const id = rest[0];
          if (!id) throw new Error('model-profile delete requires <id>');
          const deleted = await deleteModelProfile(database.db, id);
          console.log(JSON.stringify({ id, deleted }, null, 2));
          return;
        }
        throw new Error('Unknown model-profile subcommand. Use set | list | show | delete.');
      }
      case 'model-secret': {
        await database.migrate();
        const sub = args[0];
        const rest = args.slice(1);
        if (sub === 'list') {
          console.log(JSON.stringify(await listVaultSecrets(database.db), null, 2));
          return;
        }
        if (sub === 'set' || sub === 'rotate') {
          const ref = rest[0];
          if (!ref) throw new Error(`model-secret ${sub} requires <ref>`);
          if (ref.startsWith('env:')) {
            if (sub === 'rotate') throw new Error('env: secrets are rotated in the environment, not the vault');
            parseSecretRef(ref);
            console.log(
              JSON.stringify(
                { ref, note: 'env: secrets are read from the process environment; nothing stored' },
                null,
                2,
              ),
            );
            return;
          }
          const value = await resolveSecretValue(rest.slice(1));
          const key = requireMasterKey();
          const now = new Date();
          const metadata =
            sub === 'rotate'
              ? await rotateVaultSecret(database.db, ref, value, key, now)
              : await setVaultSecret(database.db, ref, value, key, now);
          console.log(JSON.stringify(metadata, null, 2));
          return;
        }
        if (sub === 'delete') {
          const ref = rest[0];
          if (!ref) throw new Error('model-secret delete requires <vault:name>');
          const deleted = await deleteVaultSecret(database.db, ref);
          console.log(JSON.stringify({ ref, deleted }, null, 2));
          return;
        }
        throw new Error('Unknown model-secret subcommand. Use set | rotate | list | delete.');
      }
      case 'audit': {
        await database.migrate();
        const gameId = args[0];
        if (!gameId) throw new Error('audit requires a gameId');
        const turnArg = args[1];
        let turnNumber: number | undefined;
        if (turnArg !== undefined) {
          turnNumber = Number(turnArg);
          if (!Number.isInteger(turnNumber) || turnNumber < 1) {
            throw new Error('turn must be a positive integer');
          }
        }
        const trail = await getAuditTrail(database.db, {
          gameId,
          ...(turnNumber !== undefined ? { turnNumber } : {}),
        });
        console.log(JSON.stringify(trail, null, 2));
        return;
      }
      case 'metrics': {
        await database.migrate();
        const gameId = args[0] && !args[0].startsWith('--') ? args[0] : undefined;
        const daysArg = argValue(args, '--days');
        const sinceDays = daysArg ? Number(daysArg) : 14;
        if (!Number.isInteger(sinceDays) || sinceDays < 1 || sinceDays > 365) {
          throw new Error('--days must be an integer in 1..365');
        }
        const metrics = gameId
          ? await getGameUsageMetrics(database.db, gameId)
          : await getOverallUsageMetrics(database.db);
        const dailyUsage = await getDailyUsageMetrics(database.db, {
          ...(gameId ? { gameId } : {}),
          sinceDays,
        });
        console.log(
          JSON.stringify(
            { ...(gameId ? { gameId } : { scope: 'all' }), metrics, dailyUsage },
            null,
            2,
          ),
        );
        return;
      }
      case 'retry-turn': {
        await database.migrate();
        const gameId = args[0];
        if (!gameId) throw new Error('retry-turn requires a gameId');
        const turnArg = args[1];
        let turnNumber: number | undefined;
        if (turnArg !== undefined) {
          turnNumber = Number(turnArg);
          if (!Number.isInteger(turnNumber) || turnNumber < 1) {
            throw new Error('turn must be a positive integer');
          }
        }
        const result = await retryFailedTurn(
          database.db,
          { gameId, ...(turnNumber !== undefined ? { turnNumber } : {}) },
          new Date(),
        );
        if (database.driver === 'postgres') {
          const databaseUrl = process.env.DATABASE_URL?.trim();
          if (databaseUrl) {
            const queue = new PgBossQueue({ connectionString: databaseUrl });
            await queue.start();
            try {
              await queue.enqueueResolution(gameId, result.turnNumber);
            } finally {
              await queue.stop();
            }
          }
        }
        console.log(JSON.stringify(result, null, 2));
        console.log(
          database.driver === 'pglite'
            ? 'Retry queued in the database; the API embedded worker will pick up the pending resolution.'
            : 'Retry queued on pg-boss turn-resolve.',
        );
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
