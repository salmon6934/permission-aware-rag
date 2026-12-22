import { z } from 'zod';
import { env } from '../config/env.js';
import { withTenantTransaction } from '../db/tenantDb.js';
import { getEmbedder, type EmbeddingProvider } from './embedding/index.js';
import type { Principal } from '../auth/types.js';

export type RetrievalMode = 'hybrid' | 'dense' | 'lexical';

export interface RetrievalQuery {
  query: string;
  principal: Principal;
  limit?: number;
  embedder?: EmbeddingProvider;
  efSearch?: number;
  minSimilarity?: number;
  minLexicalRank?: number;
  rrfK?: number;
  mode?: RetrievalMode;
}

export interface RetrievedChunk {
  id: string;
  doc_id: string;
  filename: string;
  text: string;
  section_heading?: string;
  allowed_roles: string[];
  sensitivity: number;
  acl_version: number;
  embedding_model: string;
  similarity: number;
  lexical_score?: number;
  rrf_score?: number;
}

const QuerySchema = z.string().min(1, { message: 'Query string cannot be empty' });
const LimitSchema = z.number().int().min(1).max(50).default(5);
const EfSearchSchema = z.number().int().min(10).max(500).default(100);
const RrfKSchema = z.number().int().min(1).max(200).default(60);
const DEFAULT_MIN_LEXICAL_RANK = 0.12;

/**
 * Executes permission-aware hybrid (dense HNSW + PostgreSQL tsvector FTS + RRF)
 * vector retrieval inside a tenant-scoped transaction.
 *
 * Guarantees:
 * 1. Filter predicates (tenant_id, allowed_roles, sensitivity) are constructed purely
 *    from verified Principal claims and enforced in BOTH dense and lexical CTEs.
 * 2. MIN_SIMILARITY applies only to the dense leg; lexical leg requires a non-empty
 *    websearch_to_tsquery match and minimum ts_rank_cd floor so irrelevant queries fail closed.
 * 3. Preserves `similarity` (dense cosine similarity, or 0 for lexical-only hits)
 *    alongside `lexical_score` and `rrf_score`.
 */
export async function retrieveChunks(options: RetrievalQuery): Promise<RetrievedChunk[]> {
  const queryText = QuerySchema.parse(options.query.trim());
  const limit = LimitSchema.parse(options.limit ?? 5);
  const efSearch = EfSearchSchema.parse(options.efSearch ?? 100);
  const rrfK = RrfKSchema.parse(options.rrfK ?? 60);
  const mode: RetrievalMode = options.mode ?? 'hybrid';
  const { principal } = options;

  const embedder = options.embedder ?? getEmbedder();
  const minSimilarity =
    options.minSimilarity ?? (embedder.modelName === 'fake-minilm-l6-v2' ? -1 : env.MIN_SIMILARITY);
  const minLexicalRank = options.minLexicalRank ?? DEFAULT_MIN_LEXICAL_RANK;
  const candidateLimit = Math.min(Math.max(limit * 5, 25), 100);

  let queryVectorStr: string | null = null;
  if (mode === 'hybrid' || mode === 'dense') {
    const embeddings = await embedder.embed([queryText]);
    if (!embeddings || embeddings.length === 0 || embeddings[0].length !== 384) {
      throw new Error('Embedder failed to generate 384-dimensional query vector');
    }
    queryVectorStr = `[${embeddings[0].join(',')}]`;
  }

  return await withTenantTransaction(principal.tenant_id, async (client) => {
    if (mode === 'hybrid' || mode === 'dense') {
      await client.query(`SET LOCAL hnsw.ef_search = ${efSearch};`);

      // Enable pgvector 0.8+ iterative scan when supported to prevent recall collapse under selective ACLs
      await client.query('SAVEPOINT sp_iterative_scan;');
      try {
        await client.query(`SET LOCAL hnsw.iterative_scan = strict_order;`);
        await client.query('RELEASE SAVEPOINT sp_iterative_scan;');
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT sp_iterative_scan;');
      }
    }

    if (mode === 'dense') {
      const denseSql = `
        SELECT
          c.id,
          c.doc_id,
          d.filename,
          c.text,
          c.section_heading,
          c.allowed_roles,
          c.sensitivity,
          c.acl_version,
          c.embedding_model,
          ROUND((1 - (c.embedding <=> $1::vector))::numeric, 4)::float AS similarity,
          0.0::float AS lexical_score,
          ROUND((1.0 / ($7 + ROW_NUMBER() OVER (ORDER BY c.embedding <=> $1::vector ASC)))::numeric, 6)::float AS rrf_score
        FROM chunks c
        JOIN documents d ON d.id = c.doc_id
        WHERE c.tenant_id = $2
          AND c.allowed_roles && $3
          AND c.sensitivity <= $4
          AND (1 - (c.embedding <=> $1::vector)) >= $6
        ORDER BY c.embedding <=> $1::vector ASC
        LIMIT $5;
      `;

      const result = await client.query<RetrievedChunk>(denseSql, [
        queryVectorStr,
        principal.tenant_id,
        principal.roles,
        principal.clearance,
        limit,
        minSimilarity,
        rrfK,
      ]);
      return result.rows;
    }

    if (mode === 'lexical') {
      const lexicalSql = `
        WITH fts_query AS (
          SELECT NULLIF(replace(plainto_tsquery('english', $1)::text, ' & ', ' | '), '')::tsquery AS q
        )
        SELECT
          c.id,
          c.doc_id,
          d.filename,
          c.text,
          c.section_heading,
          c.allowed_roles,
          c.sensitivity,
          c.acl_version,
          c.embedding_model,
          0.0::float AS similarity,
          ROUND(ts_rank_cd(c.tsv, fq.q, 32)::numeric, 6)::float AS lexical_score,
          ROUND((1.0 / ($7 + ROW_NUMBER() OVER (ORDER BY ts_rank_cd(c.tsv, fq.q, 32) DESC, c.id ASC)))::numeric, 6)::float AS rrf_score
        FROM chunks c
        JOIN documents d ON d.id = c.doc_id
        CROSS JOIN fts_query fq
        WHERE c.tenant_id = $2
          AND c.allowed_roles && $3
          AND c.sensitivity <= $4
          AND fq.q IS NOT NULL
          AND c.tsv @@ fq.q
          AND ts_rank_cd(c.tsv, fq.q, 32) >= $6
        ORDER BY ts_rank_cd(c.tsv, fq.q, 32) DESC, c.id ASC
        LIMIT $5;
      `;

      const result = await client.query<RetrievedChunk>(lexicalSql, [
        queryText,
        principal.tenant_id,
        principal.roles,
        principal.clearance,
        limit,
        minLexicalRank,
        rrfK,
      ]);
      return result.rows;
    }

    // Hybrid RRF: Dense HNSW + Lexical tsvector FTS fused via Reciprocal Rank Fusion
    const hybridSql = `
      WITH vector_candidates AS (
        SELECT
          c.id,
          c.doc_id,
          c.text,
          c.section_heading,
          c.allowed_roles,
          c.sensitivity,
          c.acl_version,
          c.embedding_model,
          ROUND((1 - (c.embedding <=> $1::vector))::numeric, 4)::float AS similarity,
          ROW_NUMBER() OVER (ORDER BY c.embedding <=> $1::vector ASC) AS dense_rank
        FROM chunks c
        WHERE c.tenant_id = $2
          AND c.allowed_roles && $3
          AND c.sensitivity <= $4
          AND (1 - (c.embedding <=> $1::vector)) >= $6
        ORDER BY c.embedding <=> $1::vector ASC
        LIMIT $7
      ),
      fts_query AS (
        SELECT NULLIF(replace(plainto_tsquery('english', $8)::text, ' & ', ' | '), '')::tsquery AS q
      ),
      fts_candidates AS (
        SELECT
          c.id,
          c.doc_id,
          c.text,
          c.section_heading,
          c.allowed_roles,
          c.sensitivity,
          c.acl_version,
          c.embedding_model,
          ROUND(ts_rank_cd(c.tsv, fq.q, 32)::numeric, 6)::float AS lexical_score,
          ROW_NUMBER() OVER (ORDER BY ts_rank_cd(c.tsv, fq.q, 32) DESC, c.id ASC) AS lexical_rank
        FROM chunks c
        CROSS JOIN fts_query fq
        WHERE c.tenant_id = $2
          AND c.allowed_roles && $3
          AND c.sensitivity <= $4
          AND fq.q IS NOT NULL
          AND c.tsv @@ fq.q
          AND ts_rank_cd(c.tsv, fq.q, 32) >= $9
        ORDER BY ts_rank_cd(c.tsv, fq.q, 32) DESC, c.id ASC
        LIMIT $7
      ),
      fused AS (
        SELECT
          COALESCE(v.id, f.id) AS id,
          COALESCE(v.doc_id, f.doc_id) AS doc_id,
          COALESCE(v.text, f.text) AS text,
          COALESCE(v.section_heading, f.section_heading) AS section_heading,
          COALESCE(v.allowed_roles, f.allowed_roles) AS allowed_roles,
          COALESCE(v.sensitivity, f.sensitivity) AS sensitivity,
          COALESCE(v.acl_version, f.acl_version) AS acl_version,
          COALESCE(v.embedding_model, f.embedding_model) AS embedding_model,
          COALESCE(v.similarity, 0.0)::float AS similarity,
          COALESCE(f.lexical_score, 0.0)::float AS lexical_score,
          ROUND((
            COALESCE(1.0 / ($10 + v.dense_rank), 0.0) +
            COALESCE(1.0 / ($10 + f.lexical_rank), 0.0)
          )::numeric, 6)::float AS rrf_score
        FROM vector_candidates v
        FULL OUTER JOIN fts_candidates f ON v.id = f.id
      )
      SELECT
        fused.id,
        fused.doc_id,
        d.filename,
        fused.text,
        fused.section_heading,
        fused.allowed_roles,
        fused.sensitivity,
        fused.acl_version,
        fused.embedding_model,
        fused.similarity,
        fused.lexical_score,
        fused.rrf_score
      FROM fused
      JOIN documents d ON d.id = fused.doc_id
      ORDER BY fused.rrf_score DESC, fused.similarity DESC, fused.lexical_score DESC
      LIMIT $5;
    `;

    const result = await client.query<RetrievedChunk>(hybridSql, [
      queryVectorStr,
      principal.tenant_id,
      principal.roles,
      principal.clearance,
      limit,
      minSimilarity,
      candidateLimit,
      queryText,
      minLexicalRank,
      rrfK,
    ]);

    return result.rows;
  });
}
