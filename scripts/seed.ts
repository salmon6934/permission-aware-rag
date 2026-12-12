import { assertMigratorDatabaseUrl } from '../src/config/env.js';
import { migratorPool } from '../src/db/pool.js';

async function seed() {
  assertMigratorDatabaseUrl();
  const client = await migratorPool.connect();
  try {
    console.log('Seeding default multi-tenant organizations...');
    await client.query(`
      INSERT INTO tenants (id, name, config)
      VALUES
        ('11111111-1111-1111-1111-111111111111', 'Apex Global Inc', '{"domain": "apex.com"}'),
        ('22222222-2222-2222-2222-222222222222', 'Nexus Dynamics LLC', '{"domain": "nexus.io"}')
      ON CONFLICT (id) DO NOTHING;
    `);
    console.log('Seed completed successfully.');
  } finally {
    client.release();
    await migratorPool.end();
  }
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
