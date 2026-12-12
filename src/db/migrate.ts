import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertMigratorDatabaseUrl } from '../config/env.js';
import { migratorPool } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runMigrations(): Promise<string[]> {
  assertMigratorDatabaseUrl();
  const client = await migratorPool.connect();
  const appliedNow: string[] = [];
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const appliedRes = await client.query<{ version: string }>('SELECT version FROM schema_migrations;');
    const appliedSet = new Set(appliedRes.rows.map((r) => r.version));

    const migrationsDir = path.join(__dirname, 'migrations');
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      if (appliedSet.has(file)) {
        continue;
      }

      const migrationFile = path.join(migrationsDir, file);
      const sql = fs.readFileSync(migrationFile, 'utf8');

      console.log(`Running migration: ${file}...`);
      await client.query('BEGIN;');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1);', [file]);
        await client.query('COMMIT;');
        appliedNow.push(file);
        console.log(`Migration ${file} completed successfully.`);
      } catch (err) {
        await client.query('ROLLBACK;');
        throw err;
      }
    }

    if (appliedNow.length === 0) {
      console.log('All migrations are already up to date.');
    }

    return appliedNow;
  } finally {
    client.release();
  }
}

// Allow direct execution: `tsx src/db/migrate.ts`
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runMigrations()
    .then(async () => {
      await migratorPool.end();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('Migration failed:', err);
      await migratorPool.end();
      process.exit(1);
    });
}
