import { describe, it, expect } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { migratorPool } from '../src/db/pool.js';

describe('Versioned Database Migration Runner', () => {
  it('tracks applied migrations in schema_migrations and is idempotent on repeat runs', async () => {
    // First call ensures 001_initial_schema.sql is applied and recorded
    await runMigrations();

    // Second call must skip already-applied migrations
    const secondRunApplied = await runMigrations();
    expect(secondRunApplied).toEqual([]);

    const client = await migratorPool.connect();
    try {
      const res = await client.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version = '001_initial_schema.sql';`
      );
      expect(res.rows).toHaveLength(1);
    } finally {
      client.release();
    }
  });
});
