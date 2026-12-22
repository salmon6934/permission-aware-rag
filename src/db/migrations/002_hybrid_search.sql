-- 002_hybrid_search.sql
-- Adds chunk structural metadata and PostgreSQL full-text search (tsvector + GIN)
-- for permission-aware hybrid (dense vector + lexical) retrieval.

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'migrator') THEN
        BEGIN
            EXECUTE 'SET ROLE migrator';
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END;
    END IF;
END
$$;

ALTER TABLE chunks
    ADD COLUMN IF NOT EXISTS chunk_index INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS section_heading TEXT NOT NULL DEFAULT '';

ALTER TABLE chunks
    ADD COLUMN IF NOT EXISTS tsv tsvector
    GENERATED ALWAYS AS (to_tsvector('english', text)) STORED;

CREATE INDEX IF NOT EXISTS idx_chunks_tsv_gin ON chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS idx_chunks_doc_chunk_idx ON chunks (doc_id, chunk_index);

RESET ROLE;
