import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { migratorPool, appPool } from '../src/db/pool.js';
import { parseDocument } from '../src/ingestion/parsers/index.js';
import { chunkText } from '../src/ingestion/chunker.js';
import { TransformersEmbedder } from '../src/services/embedding/transformersEmbedder.js';
import { withTenantTransaction } from '../src/db/tenantDb.js';

const TENANT_IDS: Record<string, string> = {
  apex: '11111111-1111-1111-1111-111111111111',
  nexus: '22222222-2222-2222-2222-222222222222',
};

interface ParsedFilename {
  tenantKey: 'apex' | 'nexus';
  tenantId: string;
  roles: string[];
  sensitivity: number;
  mimeType: string;
}

function parseSampleFilename(filename: string): ParsedFilename {
  const ext = path.extname(filename).toLowerCase();
  const base = path.basename(filename, ext);
  const match = /^(apex|nexus)_(.+?)_L([0-3])_(.+)$/.exec(base);
  if (!match) {
    throw new Error(`Filename does not match convention <tenant>_<roles>_L<0-3>_<slug>: ${filename}`);
  }
  const tenantKey = match[1] as 'apex' | 'nexus';
  const roles = match[2].split('_').filter(Boolean);
  const sensitivity = Number(match[3]);
  const mimeType = ext === '.md' ? 'text/markdown' : 'text/plain';
  return {
    tenantKey,
    tenantId: TENANT_IDS[tenantKey],
    roles,
    sensitivity,
    mimeType,
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx] * 100) / 100;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function main() {
  const sampleDir = path.join(process.cwd(), 'sample_docs');
  const files = fs.readdirSync(sampleDir).sort();
  console.log(`\n=== Benchmarking Ingestion of ${files.length} sample_docs ===\n`);

  const embedder = new TransformersEmbedder();
  const memBefore = process.memoryUsage();

  // Warmup/measure cold start separately on first embed call
  let coldStartMs = 0;
  let totalParseMs = 0;
  let totalChunkMs = 0;
  let totalEmbedMs = 0;
  let totalDbMs = 0;

  const perDocTimesMs: number[] = [];
  const chunkLengths: number[] = [];
  let totalChunks = 0;
  let chunksWithHeading = 0;
  let chunksOver1000Chars = 0;
  let totalSourceBytes = 0;

  const tenantCounts: Record<string, { docs: number; chunks: number }> = {
    apex: { docs: 0, chunks: 0 },
    nexus: { docs: 0, chunks: 0 },
  };
  const levelCounts: Record<number, { docs: number; chunks: number }> = {
    0: { docs: 0, chunks: 0 },
    1: { docs: 0, chunks: 0 },
    2: { docs: 0, chunks: 0 },
    3: { docs: 0, chunks: 0 },
  };

  const overallStart = performance.now();

  for (let idx = 0; idx < files.length; idx++) {
    const filename = files[idx];
    const meta = parseSampleFilename(filename);
    const fullPath = path.join(sampleDir, filename);
    const buffer = fs.readFileSync(fullPath);
    totalSourceBytes += buffer.length;

    const docStart = performance.now();

    // 1. Parse
    const tParse0 = performance.now();
    const text = await parseDocument(buffer, meta.mimeType, filename);
    const parseMs = performance.now() - tParse0;
    totalParseMs += parseMs;

    // 2. Chunk
    const tChunk0 = performance.now();
    const chunks = chunkText(text, { filename });
    const chunkMs = performance.now() - tChunk0;
    totalChunkMs += chunkMs;

    for (const c of chunks) {
      chunkLengths.push(c.text.length);
      if (c.sectionHeading.length > 0) chunksWithHeading++;
      if (c.text.length > 1000) chunksOver1000Chars++;
    }

    // 3. Embed
    const tEmbed0 = performance.now();
    const embeddings = await embedder.embed(chunks.map((c) => c.text));
    const embedMs = performance.now() - tEmbed0;
    if (idx === 0) {
      coldStartMs = embedMs;
    }
    totalEmbedMs += embedMs;

    // 4. Store in DB inside tenant-scoped transaction
    const tDb0 = performance.now();
    await withTenantTransaction(meta.tenantId, async (client) => {
      const docRes = await client.query<{ id: string }>(
        `INSERT INTO documents (tenant_id, filename, source, allowed_roles, sensitivity, acl_version, status)
         VALUES ($1, $2, 'sample_docs', $3, $4, 1, 'indexing')
         RETURNING id;`,
        [meta.tenantId, filename, meta.roles, meta.sensitivity]
      );
      const docId = docRes.rows[0].id;

      for (let j = 0; j < chunks.length; j++) {
        const c = chunks[j];
        const vecStr = `[${embeddings[j].join(',')}]`;
        await client.query(
          `INSERT INTO chunks (doc_id, tenant_id, allowed_roles, sensitivity, acl_version, embedding_model, chunk_index, section_heading, text, embedding)
           VALUES ($1, $2, $3, $4, 1, $5, $6, $7, $8, $9::vector);`,
          [docId, meta.tenantId, meta.roles, meta.sensitivity, embedder.modelName, c.index, c.sectionHeading, c.text, vecStr]
        );
      }

      await client.query(`UPDATE documents SET status = 'indexed' WHERE id = $1;`, [docId]);
    });
    const dbMs = performance.now() - tDb0;
    totalDbMs += dbMs;

    perDocTimesMs.push(performance.now() - docStart);
    totalChunks += chunks.length;
    tenantCounts[meta.tenantKey].docs++;
    tenantCounts[meta.tenantKey].chunks += chunks.length;
    levelCounts[meta.sensitivity].docs++;
    levelCounts[meta.sensitivity].chunks += chunks.length;
  }

  const totalWallMs = performance.now() - overallStart;
  const memAfter = process.memoryUsage();

  // Query PostgreSQL storage & index stats via migratorPool
  const dbClient = await migratorPool.connect();
  let storageRows: Array<{ relation: string; total_bytes: string; table_bytes: string; index_bytes: string }> = [];
  let indexRows: Array<{ indexname: string; size_bytes: string }> = [];
  try {
    await dbClient.query('ANALYZE documents; ANALYZE chunks;');
    const storageRes = await dbClient.query<{
      relation: string;
      total_bytes: string;
      table_bytes: string;
      index_bytes: string;
    }>(`
      SELECT
        c.relname AS relation,
        pg_total_relation_size(c.oid)::text AS total_bytes,
        pg_relation_size(c.oid)::text AS table_bytes,
        pg_indexes_size(c.oid)::text AS index_bytes
      FROM pg_class c
      WHERE c.relname IN ('documents', 'chunks')
      ORDER BY c.relname;
    `);
    storageRows = storageRes.rows;

    const idxRes = await dbClient.query<{ indexname: string; size_bytes: string }>(`
      SELECT
        indexrelname AS indexname,
        pg_relation_size(indexrelid)::text AS size_bytes
      FROM pg_stat_user_indexes
      WHERE relname IN ('documents', 'chunks')
      ORDER BY pg_relation_size(indexrelid) DESC;
    `);
    indexRows = idxRes.rows;
  } finally {
    dbClient.release();
  }

  chunkLengths.sort((a, b) => a - b);
  perDocTimesMs.sort((a, b) => a - b);

  console.log('--- Corpus Distribution ---');
  console.log(`Total Docs: ${files.length} | Source Bytes: ${(totalSourceBytes / 1024).toFixed(1)} KB`);
  console.log(`Tenants: Apex (${tenantCounts.apex.docs} docs, ${tenantCounts.apex.chunks} chunks), Nexus (${tenantCounts.nexus.docs} docs, ${tenantCounts.nexus.chunks} chunks)`);
  console.log(`Clearance Levels: L0=${levelCounts[0].docs}d/${levelCounts[0].chunks}c, L1=${levelCounts[1].docs}d/${levelCounts[1].chunks}c, L2=${levelCounts[2].docs}d/${levelCounts[2].chunks}c, L3=${levelCounts[3].docs}d/${levelCounts[3].chunks}c`);

  console.log('\n--- Chunking Metrics ---');
  const avgLen = chunkLengths.reduce((a, b) => a + b, 0) / Math.max(1, chunkLengths.length);
  console.log(`Total Chunks: ${totalChunks} (avg ${(totalChunks / files.length).toFixed(2)} chunks/doc)`);
  console.log(`Chunk Chars: min=${chunkLengths[0]}, p50=${percentile(chunkLengths, 50)}, avg=${avgLen.toFixed(1)}, p95=${percentile(chunkLengths, 95)}, max=${chunkLengths[chunkLengths.length - 1]}`);
  console.log(`Chunks with section_heading: ${chunksWithHeading}/${totalChunks} (${((chunksWithHeading / totalChunks) * 100).toFixed(1)}%)`);
  console.log(`Chunks > 1000 chars (MiniLM truncation risk): ${chunksOver1000Chars}/${totalChunks}`);

  console.log('\n--- Stage Latency Breakdown ---');
  console.log(`Total Wall Time: ${totalWallMs.toFixed(1)} ms (${(totalChunks / (totalWallMs / 1000)).toFixed(1)} chunks/sec)`);
  console.log(`Parse Total: ${totalParseMs.toFixed(1)} ms (${((totalParseMs / totalWallMs) * 100).toFixed(1)}%)`);
  console.log(`Chunk Total: ${totalChunkMs.toFixed(1)} ms (${((totalChunkMs / totalWallMs) * 100).toFixed(1)}%)`);
  console.log(`Embed Total: ${totalEmbedMs.toFixed(1)} ms (${((totalEmbedMs / totalWallMs) * 100).toFixed(1)}%) | Doc #1 Cold Start: ${coldStartMs.toFixed(1)} ms | Warm Avg/chunk: ${((totalEmbedMs - coldStartMs) / Math.max(1, totalChunks - 1)).toFixed(1)} ms`);
  console.log(`DB Tx Total: ${totalDbMs.toFixed(1)} ms (${((totalDbMs / totalWallMs) * 100).toFixed(1)}%) | Avg/doc: ${(totalDbMs / files.length).toFixed(1)} ms`);
  console.log(`Per-Doc Total: p50=${percentile(perDocTimesMs, 50)} ms, p95=${percentile(perDocTimesMs, 95)} ms`);

  console.log('\n--- Node.js Process Memory (with ONNX worker) ---');
  console.log(`Before: RSS=${formatMb(memBefore.rss)}, HeapUsed=${formatMb(memBefore.heapUsed)}`);
  console.log(`After:  RSS=${formatMb(memAfter.rss)}, HeapUsed=${formatMb(memAfter.heapUsed)} (Delta RSS=${formatMb(memAfter.rss - memBefore.rss)})`);

  console.log('\n--- PostgreSQL Table & Index Sizes ---');
  for (const r of storageRows) {
    console.log(`${r.relation}: total=${(Number(r.total_bytes) / 1024).toFixed(1)} KB (table=${(Number(r.table_bytes) / 1024).toFixed(1)} KB, indexes=${(Number(r.index_bytes) / 1024).toFixed(1)} KB)`);
  }
  for (const r of indexRows) {
    console.log(`  Index ${r.indexname}: ${(Number(r.size_bytes) / 1024).toFixed(1)} KB`);
  }

  await embedder.terminate();
  await appPool.end();
  await migratorPool.end();
}

main().catch(async (err) => {
  console.error('Benchmark failed:', err);
  await appPool.end().catch(() => {});
  await migratorPool.end().catch(() => {});
  process.exit(1);
});
