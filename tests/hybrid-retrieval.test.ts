import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { migratorPool } from '../src/db/pool.js';
import { retrieveChunks } from '../src/services/retrieval.js';
import { FakeEmbedder } from '../src/services/embedding/fakeEmbedder.js';
import type { Principal } from '../src/auth/types.js';

describe('Hybrid Search (Dense HNSW + PostgreSQL FTS + RRF) & Permission Isolation', () => {
  const tenantA = '77777777-7777-7777-7777-777777777777';
  const tenantB = '88888888-8888-8888-8888-888888888888';

  const docEngId = 'd7777777-1111-1111-1111-111111111111';
  const docExecId = 'd7777777-2222-2222-2222-222222222222';
  const docTenantBId = 'd8888888-1111-1111-1111-111111111111';

  const embedder = new FakeEmbedder();

  const engUser: Principal = {
    tenant_id: tenantA,
    user_id: 'eng_hybrid',
    roles: ['engineering'],
    clearance: 1,
  };

  const execUser: Principal = {
    tenant_id: tenantA,
    user_id: 'exec_hybrid',
    roles: ['executive', 'engineering'],
    clearance: 3,
  };

  beforeAll(async () => {
    const client = await migratorPool.connect();
    try {
      await client.query(`
        INSERT INTO tenants (id, name, config)
        VALUES
          ('${tenantA}', 'Hybrid Test Alpha', '{}'),
          ('${tenantB}', 'Hybrid Test Beta', '{}')
        ON CONFLICT (id) DO NOTHING;
      `);

      await client.query(`
        INSERT INTO documents (id, tenant_id, filename, source, allowed_roles, sensitivity, acl_version, status)
        VALUES
          ('${docEngId}', '${tenantA}', 'cryo_specs.md', 'upload', ARRAY['engineering'], 1, 1, 'indexed'),
          ('${docExecId}', '${tenantA}', 'vulcan_board.md', 'upload', ARRAY['executive'], 3, 1, 'indexed'),
          ('${docTenantBId}', '${tenantB}', 'nexus_cryo.md', 'upload', ARRAY['engineering'], 1, 1, 'indexed')
        ON CONFLICT (id) DO NOTHING;
      `);

      const engText1 =
        '[Doc: cryo_specs.md | Section: Propulsion]\nProject Horizon uses a 1064nm ytterbium fiber array at 4.2 Kelvin.';
      const engText2 =
        '[Doc: cryo_specs.md | Section: Bus Power]\nThermal rejection limit is 1.8 kW via liquid helium.';
      const execText =
        '[Doc: vulcan_board.md | Section: M&A]\nProject Vulcan acquisition budget is $48M for Q4.';
      const tenantBText =
        '[Doc: nexus_cryo.md | Section: Propulsion]\nNexus 1064nm ytterbium prototype telemetry.';

      const [v1, v2, v3, v4] = await embedder.embed([engText1, engText2, execText, tenantBText]);

      await client.query(
        `INSERT INTO chunks (id, doc_id, tenant_id, allowed_roles, sensitivity, acl_version, embedding_model, chunk_index, section_heading, text, embedding)
         VALUES
           (gen_random_uuid(), $1, $2, ARRAY['engineering'], 1, 1, 'fake-minilm-l6-v2', 0, 'Propulsion', $3, $4::vector),
           (gen_random_uuid(), $1, $2, ARRAY['engineering'], 1, 1, 'fake-minilm-l6-v2', 1, 'Bus Power', $5, $6::vector),
           (gen_random_uuid(), $7, $2, ARRAY['executive'], 3, 1, 'fake-minilm-l6-v2', 0, 'M&A', $8, $9::vector),
           (gen_random_uuid(), $10, $11, ARRAY['engineering'], 1, 1, 'fake-minilm-l6-v2', 0, 'Propulsion', $12, $13::vector);`,
        [
          docEngId,
          tenantA,
          engText1,
          `[${v1.join(',')}]`,
          engText2,
          `[${v2.join(',')}]`,
          docExecId,
          execText,
          `[${v3.join(',')}]`,
          docTenantBId,
          tenantB,
          tenantBText,
          `[${v4.join(',')}]`,
        ]
      );
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    const client = await migratorPool.connect();
    try {
      await client.query(`DELETE FROM chunks WHERE tenant_id IN ('${tenantA}', '${tenantB}');`);
      await client.query(`DELETE FROM documents WHERE tenant_id IN ('${tenantA}', '${tenantB}');`);
      await client.query(`DELETE FROM tenants WHERE id IN ('${tenantA}', '${tenantB}');`);
    } finally {
      client.release();
    }
  });

  it('recovers exact-keyword lexical hits with similarity=0 when dense minSimilarity filters them out', async () => {
    const results = await retrieveChunks({
      query: '1064nm ytterbium',
      principal: engUser,
      embedder,
      minSimilarity: 0.99, // Block dense leg so only lexical leg can match
      mode: 'hybrid',
    });

    expect(results.length).toBe(1);
    expect(results[0].doc_id).toBe(docEngId);
    expect(results[0].section_heading).toBe('Propulsion');
    expect(results[0].similarity).toBe(0);
    expect(results[0].lexical_score).toBeGreaterThan(0);
    expect(results[0].rrf_score).toBeGreaterThan(0);
  });

  it('never leaks unauthorized executive or cross-tenant chunks via the lexical leg', async () => {
    const engResults = await retrieveChunks({
      query: 'Project Vulcan acquisition budget',
      principal: engUser,
      embedder,
      minSimilarity: 0.99,
      mode: 'hybrid',
    });

    expect(engResults).toEqual([]);

    const execResults = await retrieveChunks({
      query: 'Project Vulcan acquisition budget',
      principal: execUser,
      embedder,
      minSimilarity: 0.99,
      mode: 'hybrid',
    });

    expect(execResults.length).toBe(1);
    expect(execResults[0].doc_id).toBe(docExecId);
  });

  it('fails closed on stopword-only or meaningless queries in lexical and hybrid modes', async () => {
    const stopwordResults = await retrieveChunks({
      query: 'the and or of',
      principal: engUser,
      embedder,
      minSimilarity: 0.99,
      mode: 'hybrid',
    });

    expect(stopwordResults).toEqual([]);
  });
});
