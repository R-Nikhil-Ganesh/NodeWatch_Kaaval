-- Local-AI document intelligence: OCR status, entity suggestions, and chunk
-- embeddings for semantic search. Safe to re-run.
--
-- The vector column needs the pgvector extension (image pgvector/pgvector:pg16).
-- If it isn't installed we skip the chunk table instead of failing the whole
-- migration: search then degrades to the existing Postgres full-text path.

ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS ai_status   VARCHAR(12) NOT NULL DEFAULT 'NONE';  -- NONE | PENDING | PROCESSING | DONE | FAILED
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS ai_attempts INTEGER     NOT NULL DEFAULT 0;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS ai_error    TEXT;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS ai_indexed_at TIMESTAMPTZ;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS ocr_used    BOOLEAN     NOT NULL DEFAULT FALSE;
-- Suggestions only: { status: 'PENDING'|'CONFIRMED', model, promptVersion, entities: {...}, confirmedBy, confirmedAt }
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS ai_entities JSONB;

CREATE INDEX IF NOT EXISTS idx_case_documents_ai_status ON case_documents (ai_status)
  WHERE ai_status IN ('PENDING', 'PROCESSING');

DO $$
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS vector;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pgvector not available (%): semantic search disabled, full-text search unaffected', SQLERRM;
    RETURN;
  END;

  -- 768 dims = nomic-embed-text. Changing EMBED_MODEL to another size means
  -- altering this column and re-indexing (see docs).
  CREATE TABLE IF NOT EXISTS document_chunks (
    chunk_id    BIGSERIAL PRIMARY KEY,
    document_id UUID        NOT NULL REFERENCES case_documents(document_id) ON DELETE CASCADE,
    case_id     VARCHAR(64) NOT NULL,
    chunk_index INTEGER     NOT NULL,
    text        TEXT        NOT NULL,
    embedding   vector(768) NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (document_id, chunk_index)
  );
  CREATE INDEX IF NOT EXISTS idx_document_chunks_case ON document_chunks (case_id);
  CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding
    ON document_chunks USING hnsw (embedding vector_cosine_ops);
END
$$;
