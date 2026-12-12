import { migratorPool, appPool } from '../src/db/pool.js';
import { withTenantTransaction } from '../src/db/tenantDb.js';

const TENANT_ID = '99999999-8888-7777-6666-555555555555';
const DOC_ID = 'd9999999-8888-7777-6666-555555555555';
const TOTAL_CHUNKS = 25000;
const DIMS = 384;
const TOP_K = 10;

function seededRandom(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq) || 1;
  return vec.map((v) => Number((v / norm).toFixed(5)));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function runRecallBenchmark() {
  const rand = seededRandom(42);

  // Build 50 topic centroids so vectors form realistic semantic clusters
  const centroids: number[][] = [];
  for (let c = 0; c < 50; c++) {
    const raw = Array.from({ length: DIMS }, () => rand() * 2 - 1);
    centroids.push(normalize(raw));
  }

  const client = await migratorPool.connect();
  let hasIterativeScan = false;

  try {
    const extRes = await client.query<{ extversion: string }>(
      `SELECT extversion FROM pg_extension WHERE extname = 'vector';`
    );
    const pgvectorVersion = extRes.rows[0]?.extversion || 'unknown';
    console.log(`\npgvector version: ${pgvectorVersion}`);

    // Check if hnsw.iterative_scan is supported (pgvector >= 0.8.0)
    try {
      await client.query('BEGIN;');
      await client.query(`SET LOCAL hnsw.iterative_scan = strict_order;`);
      await client.query('ROLLBACK;');
      hasIterativeScan = true;
    } catch {
      await client.query('ROLLBACK;');
      hasIterativeScan = false;
    }
    console.log(`hnsw.iterative_scan supported: ${hasIterativeScan}`);

    // Clean & seed tenant + doc
    await client.query(`DELETE FROM chunks WHERE tenant_id = $1;`, [TENANT_ID]);
    await client.query(`DELETE FROM documents WHERE tenant_id = $1;`, [TENANT_ID]);
    await client.query(`DELETE FROM tenants WHERE id = $1;`, [TENANT_ID]);

    await client.query(
      `INSERT INTO tenants (id, name, config) VALUES ($1, 'Scale Recall Tenant', '{}');`,
      [TENANT_ID]
    );
    await client.query(
      `INSERT INTO documents (id, tenant_id, filename, source, allowed_roles, sensitivity, acl_version, status)
       VALUES ($1, $2, 'scale_corpus.txt', 'benchmark', ARRAY['engineering', 'finance', 'hr', 'exec'], 3, 1, 'indexed');`,
      [DOC_ID, TENANT_ID]
    );

    console.log(`Seeding ${TOTAL_CHUNKS} clustered 384-dim vectors in batches of 500...`);
    const batchSize = 500;
    for (let offset = 0; offset < TOTAL_CHUNKS; offset += batchSize) {
      const placeholders: string[] = [];
      const params: unknown[] = [];
      let p = 1;

      for (let i = 0; i < batchSize && offset + i < TOTAL_CHUNKS; i++) {
        const idx = offset + i;
        const centroid = centroids[idx % centroids.length];
        const noisy = centroid.map((v) => v + (rand() * 2 - 1) * 0.25);
        const vec = normalize(noisy);

        // Selectivity tiers:
        // - 'tier_25': 25% of rows (idx % 4 === 0)
        // - 'tier_05': 5% of rows (idx % 20 === 0)
        // - 'tier_01': 1% of rows (idx % 100 === 0)
        const roles: string[] = [];
        if (idx % 4 === 0) roles.push('tier_25');
        if (idx % 20 === 0) roles.push('tier_05');
        if (idx % 100 === 0) roles.push('tier_01');
        if (roles.length === 0) roles.push('general');

        const sensitivity = idx % 4;

        placeholders.push(
          `($${p}, $${p + 1}, $${p + 2}, $${p + 3}, 1, 'benchmark-minilm', $${p + 4}, $${p + 5})`
        );
        params.push(DOC_ID, TENANT_ID, roles, sensitivity, `Chunk ${idx}`, `[${vec.join(',')}]`);
        p += 6;
      }

      await client.query(
        `INSERT INTO chunks (doc_id, tenant_id, allowed_roles, sensitivity, acl_version, embedding_model, text, embedding)
         VALUES ${placeholders.join(', ')};`,
        params
      );
    }

    await client.query(`ANALYZE chunks;`);
    console.log('Seeding complete.\n');

    const tiers = [
      { name: '25% selectivity (tier_25)', role: 'tier_25' },
      { name: '5% selectivity (tier_05)', role: 'tier_05' },
      { name: '1% selectivity (tier_01)', role: 'tier_01' },
    ];

    const modes = [
      { label: 'HNSW (ef_search=100)', iterative: false },
      ...(hasIterativeScan ? [{ label: 'HNSW (ef_search=100 + iterative_scan=strict_order)', iterative: true }] : []),
    ];

    const queryVectors = centroids.slice(0, 10).map((c) => `[${c.join(',')}]`);

    for (const tier of tiers) {
      console.log(`=== ${tier.name} ===`);
      for (const mode of modes) {
        let totalRecall = 0;
        const latencies: number[] = [];

        for (const qVec of queryVectors) {
          // Ground truth exact scan
          const exactIds = await withTenantTransaction(TENANT_ID, async (tx) => {
            await tx.query('SET LOCAL enable_indexscan = off;');
            await tx.query('SET LOCAL enable_bitmapscan = off;');
            const res = await tx.query<{ id: string }>(
              `SELECT id FROM chunks
               WHERE tenant_id = $1 AND allowed_roles && $2 AND sensitivity <= 3
               ORDER BY embedding <=> $3::vector LIMIT $4;`,
              [TENANT_ID, [tier.role], qVec, TOP_K]
            );
            return res.rows.map((r) => r.id);
          });

          // HNSW index scan (seqscan disabled so Postgres must use HNSW)
          const t0 = performance.now();
          const hnswIds = await withTenantTransaction(TENANT_ID, async (tx) => {
            await tx.query('SET LOCAL enable_seqscan = off;');
            await tx.query('SET LOCAL hnsw.ef_search = 100;');
            if (mode.iterative) {
              await tx.query('SET LOCAL hnsw.iterative_scan = strict_order;');
            }
            const res = await tx.query<{ id: string }>(
              `SELECT id FROM chunks
               WHERE tenant_id = $1 AND allowed_roles && $2 AND sensitivity <= 3
               ORDER BY embedding <=> $3::vector LIMIT $4;`,
              [TENANT_ID, [tier.role], qVec, TOP_K]
            );
            return res.rows.map((r) => r.id);
          });
          latencies.push(performance.now() - t0);

          const hits = hnswIds.filter((id) => exactIds.includes(id)).length;
          totalRecall += (hits / Math.max(1, exactIds.length)) * 100;
        }

        const sorted = [...latencies].sort((a, b) => a - b);
        const avgRecall = totalRecall / queryVectors.length;
        console.log(
          `  ${mode.label}: Recall@${TOP_K}=${avgRecall.toFixed(1)}% | P50=${percentile(sorted, 50).toFixed(1)}ms | P95=${percentile(sorted, 95).toFixed(1)}ms`
        );
      }
    }
  } finally {
    console.log('\nCleaning up benchmark data...');
    await client.query(`DELETE FROM chunks WHERE tenant_id = $1;`, [TENANT_ID]);
    await client.query(`DELETE FROM documents WHERE tenant_id = $1;`, [TENANT_ID]);
    await client.query(`DELETE FROM tenants WHERE id = $1;`, [TENANT_ID]);
    client.release();
    await appPool.end();
    await migratorPool.end();
  }
}

runRecallBenchmark().catch((err) => {
  console.error('Recall benchmark failed:', err);
  process.exit(1);
});
