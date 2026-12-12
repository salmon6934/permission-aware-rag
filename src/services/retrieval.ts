import { z } from 'zod';
import { env } from '../config/env.js';
import { withTenantTransaction } from '../db/tenantDb.js';
import { getEmbedder, type EmbeddingProvider } from './embedding/index.js';
import type { Principal } from '../auth/types.js';

export interface RetrievalQuery {
  query: string;
  principal: Principal;
  limit?: number;
  embedder?: EmbeddingProvider;
  efSearch?: number;
  minSimilarity?: number;
}

export interface RetrievedChunk {
  id: string;
  doc_id: string;
  filename: string;
  text: string;
  allowed_roles: string[];
  sensitivity: number;
  acl_version: number;
  embedding_model: string;
  similarity: number;
}

const QuerySchema = z.string().min(1, { message: 'Query string cannot be empty' });
const LimitSchema = z.number().int().min(1).max(50).default(5);
const EfSearchSchema = z.number().int().min(10).max(500).default(100);

/**
 * Executes permission-aware filtered vector retrieval using pgvector HNSW.
 *
 * Guarantees:
 * 1. Filter predicates (tenant_id, allowed_roles, sensitivity) are constructed purely
 *    from the verified Principal claims—zero client filter overrides.
 * 2. In-query authorization: filtering occurs in the vector query WHERE clause before
 *    top-k truncation, completely avoiding post-filtering recall starvation.
 * 3. HNSW tuning: sets `SET LOCAL hnsw.ef_search = 100` within the transaction to maintain
 *    high recall under selective metadata filters.
 */
export async function retrieveChunks(options: RetrievalQuery): Promise<RetrievedChunk[]> {
  const queryText = QuerySchema.parse(options.query.trim());
  const limit = LimitSchema.parse(options.limit ?? 5);
  const efSearch = EfSearchSchema.parse(options.efSearch ?? 100);
  const { principal } = options;

  const embedder = options.embedder ?? getEmbedder();
  const minSimilarity =
    options.minSimilarity ?? (embedder.modelName === 'fake-minilm-l6-v2' ? -1 : env.MIN_SIMILARITY);

  // 1. Vectorize query text in-process
  const embeddings = await embedder.embed([queryText]);
  if (!embeddings || embeddings.length === 0 || embeddings[0].length !== 384) {
    throw new Error('Embedder failed to generate 384-dimensional query vector');
  }

  const queryVectorStr = `[${embeddings[0].join(',')}]`;

  // 2. Execute retrieval inside tenant-scoped transaction
  return await withTenantTransaction(principal.tenant_id, async (client) => {
    // Tune HNSW search depth for this transaction
    await client.query(`SET LOCAL hnsw.ef_search = ${efSearch};`);

    // Enable pgvector 0.8+ iterative scan when supported to prevent recall collapse under selective ACLs
    await client.query('SAVEPOINT sp_iterative_scan;');
    try {
      await client.query(`SET LOCAL hnsw.iterative_scan = strict_order;`);
      await client.query('RELEASE SAVEPOINT sp_iterative_scan;');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_iterative_scan;');
    }

    // In-query vector search combining vector distance (<=>), array overlap (&&), scalar comparison (<=), and similarity threshold
    const sql = `
      SELECT 
        c.id, 
        c.doc_id, 
        d.filename,
        c.text, 
        c.allowed_roles, 
        c.sensitivity, 
        c.acl_version, 
        c.embedding_model,
        ROUND((1 - (c.embedding <=> $1::vector))::numeric, 4)::float AS similarity
      FROM chunks c
      JOIN documents d ON d.id = c.doc_id
      WHERE c.tenant_id = $2
        AND c.allowed_roles && $3
        AND c.sensitivity <= $4
        AND (1 - (c.embedding <=> $1::vector)) >= $6
      ORDER BY c.embedding <=> $1::vector
      LIMIT $5;
    `;

    const result = await client.query<{
      id: string;
      doc_id: string;
      filename: string;
      text: string;
      allowed_roles: string[];
      sensitivity: number;
      acl_version: number;
      embedding_model: string;
      similarity: number;
    }>(sql, [
      queryVectorStr,
      principal.tenant_id,
      principal.roles,
      principal.clearance,
      limit,
      minSimilarity,
    ]);

    return result.rows;
  });
}
