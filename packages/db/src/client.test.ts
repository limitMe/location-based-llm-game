import { afterEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  createPgliteDatabase,
  listMigrationFiles,
  openDatabase,
  type DatabaseHandle,
} from './index.js';

const handles: DatabaseHandle[] = [];
afterEach(async () => {
  while (handles.length > 0) await handles.pop()!.close();
});

describe('database migrations', () => {
  it('lists SQL migrations in order and applies them idempotently on PGlite', async () => {
    expect(listMigrationFiles()).toEqual([
      '0000_init.sql',
      '0001_history_immutable.sql',
      '0002_p1_turn_engine.sql',
      '0003_relax_claim_accuracy.sql',
      '0004_p2_model_provider.sql',
      '0005_player_territory.sql',
      '0006_item_owner_player.sql',
    ]);
    const handle = await createPgliteDatabase();
    handles.push(handle);
    await handle.migrate();
    await handle.migrate();

    const tables = await handle.db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
    );
    const names = tables.rows.map((row) => (row as { table_name: string }).table_name);
    for (const expected of [
      'games',
      'players',
      'cities',
      'units',
      'items',
      'history_entries',
      'turn_orders',
      'turn_participants',
      'turn_resolutions',
      'model_profiles',
      'model_secrets',
      'resolution_attempts',
      'devices',
      'device_bindings',
      'pairing_codes',
      'claim_fences',
      'idempotency_keys',
      'event_outbox',
      'schema_migrations',
    ]) {
      expect(names).toContain(expected);
    }

    const applied = await handle.db.execute(sql`select name from schema_migrations order by name`);
    expect(applied.rows.map((row) => (row as { name: string }).name)).toEqual([
      '0000_init.sql',
      '0001_history_immutable.sql',
      '0002_p1_turn_engine.sql',
      '0003_relax_claim_accuracy.sql',
      '0004_p2_model_provider.sql',
      '0005_player_territory.sql',
      '0006_item_owner_player.sql',
    ]);
  });

  it('opens embedded PGlite when no PostgreSQL URL is configured', async () => {
    const handle = await openDatabase({ databaseUrl: undefined });
    handles.push(handle);
    expect(handle.driver).toBe('pglite');
    await handle.migrate();
    const result = await handle.db.execute(sql`select 1 as ok`);
    expect((result.rows[0] as { ok: number }).ok).toBe(1);
  });
});
