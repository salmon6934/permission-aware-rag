import { buildApp } from '../src/app.js';
import { migratorPool, appPool } from '../src/db/pool.js';
import { TransformersEmbedder } from '../src/services/embedding/transformersEmbedder.js';
import { ingestDocument } from '../src/services/ingestionService.js';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function runBenchmark() {
  const tenantId = '99999999-9999-9999-9999-999999999999';
  const seedClient = await migratorPool.connect();
  try {
    await seedClient.query(
      `INSERT INTO tenants (id, name, config) VALUES ($1, 'Benchmark Tenant', '{}') ON CONFLICT (id) DO NOTHING;`,
      [tenantId]
    );
  } finally {
    seedClient.release();
  }

  const app = buildApp();
  const address = await app.listen({ port: 0, host: '127.0.0.1' });

  const embedder = new TransformersEmbedder();
  // Warm up model so we measure inference blocking rather than initial model download
  await embedder.init();

  // Generate ~100 chunks worth of text (~180,000 chars -> ~100 chunks at 1800 chars/chunk)
  const paragraph =
    'Enterprise multi-tenant retrieval-augmented generation requires strict cryptographic tenant isolation, ' +
    'in-query vector authorization filtering, and non-blocking embedding inference pipelines to maintain low tail latency. ';
  const largeText = Array.from({ length: 850 }, (_, i) => `[Section ${i}] ${paragraph}`).join('\n\n');
  const buffer = Buffer.from(largeText, 'utf-8');

  const latencies: number[] = [];
  let polling = true;

  const pollLoop = (async () => {
    while (polling) {
      const start = performance.now();
      try {
        await fetch(`${address}/health`);
      } catch {
        // Ignore transient shutdown errors
      }
      latencies.push(performance.now() - start);
      await new Promise((r) => setTimeout(r, 50));
    }
  })();

  let ingestedDocId: string | null = null;
  const ingestStart = performance.now();
  try {
    const result = await ingestDocument({
      tenantId,
      filename: 'benchmark_100_chunks.txt',
      mimeType: 'text/plain',
      buffer,
      allowedRoles: ['engineering'],
      sensitivity: 1,
      embedder,
    });
    ingestedDocId = result.id;
    const ingestMs = performance.now() - ingestStart;

    polling = false;
    await pollLoop;

    const sorted = [...latencies].sort((a, b) => a - b);
    console.log('\n--- Concurrent Ingestion /health Latency Benchmark ---');
    console.log(`Chunks ingested : ${result.chunk_count}`);
    console.log(`Ingestion time  : ${ingestMs.toFixed(1)} ms`);
    console.log(`Health samples  : ${sorted.length}`);
    console.log(`Health P50      : ${percentile(sorted, 50).toFixed(1)} ms`);
    console.log(`Health P95      : ${percentile(sorted, 95).toFixed(1)} ms`);
    console.log(`Health Max      : ${(sorted[sorted.length - 1] ?? 0).toFixed(1)} ms`);
    console.log('------------------------------------------------------\n');
  } finally {
    polling = false;
    await pollLoop;
    if (ingestedDocId) {
      const client = await migratorPool.connect();
      try {
        await client.query('DELETE FROM documents WHERE id = $1;', [ingestedDocId]);
        await client.query('DELETE FROM tenants WHERE id = $1;', [tenantId]);
      } finally {
        client.release();
      }
    }
    await embedder.terminate();
    await app.close();
    await appPool.end();
    await migratorPool.end();
  }
}

runBenchmark().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
