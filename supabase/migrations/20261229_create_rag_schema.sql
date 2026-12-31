-- Non-destructive RAG Document Assistant schema for Student Management Dashboard.
-- Enables pgvector + pg_trgm in the extensions schema and creates owner-isolated
-- document and chunk tables with strict Row Level Security (RLS).

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.rag_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  filename text NOT NULL CHECK (char_length(btrim(filename)) >= 1 AND char_length(filename) <= 255),
  mime_type text NOT NULL CHECK (char_length(mime_type) <= 150),
  file_ext text NOT NULL DEFAULT '' CHECK (char_length(file_ext) <= 20),
  file_size bigint NOT NULL CHECK (file_size > 0),
  content_hash text NOT NULL CHECK (char_length(content_hash) = 64),
  parser_used text NOT NULL DEFAULT '' CHECK (char_length(parser_used) <= 80),
  status text NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'extracting', 'chunking', 'indexing', 'ready', 'failed', 'unsupported')),
  page_or_section_count integer NOT NULL DEFAULT 0 CHECK (page_or_section_count >= 0),
  chunk_count integer NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  error_message text NOT NULL DEFAULT '' CHECK (char_length(error_message) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rag_documents_owner_hash_key UNIQUE (owner_id, content_hash)
);

CREATE TABLE IF NOT EXISTS public.rag_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.rag_documents(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  content text NOT NULL CHECK (char_length(content) > 0),
  embedding extensions.vector(384) NOT NULL,
  embedding_model text NOT NULL CHECK (char_length(embedding_model) <= 120),
  token_estimate integer NOT NULL DEFAULT 0 CHECK (token_estimate >= 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rag_chunks_doc_index_key UNIQUE (document_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS rag_documents_owner_created_idx
  ON public.rag_documents (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS rag_chunks_owner_doc_idx
  ON public.rag_chunks (owner_id, document_id, chunk_index);

-- 'simple' dictionary preserves exact identifiers, numbers, code tokens, and Tamil words.
CREATE INDEX IF NOT EXISTS rag_chunks_content_fts_idx
  ON public.rag_chunks USING gin (to_tsvector('simple', content));

-- Keep updated_at current on rag_documents updates.
CREATE OR REPLACE FUNCTION public.set_rag_documents_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.set_rag_documents_updated_at() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS trg_rag_documents_updated_at ON public.rag_documents;
CREATE TRIGGER trg_rag_documents_updated_at
  BEFORE UPDATE ON public.rag_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.set_rag_documents_updated_at();

-- Strict owner-only RLS (even admins cannot access another user's private uploaded documents).
ALTER TABLE public.rag_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_chunks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rag_documents FROM public, anon;
REVOKE ALL ON TABLE public.rag_chunks FROM public, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.rag_documents TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.rag_chunks TO authenticated;

DROP POLICY IF EXISTS rag_documents_select_own ON public.rag_documents;
CREATE POLICY rag_documents_select_own
  ON public.rag_documents FOR SELECT TO authenticated
  USING (owner_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS rag_documents_insert_own ON public.rag_documents;
CREATE POLICY rag_documents_insert_own
  ON public.rag_documents FOR INSERT TO authenticated
  WITH CHECK (owner_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS rag_documents_update_own ON public.rag_documents;
CREATE POLICY rag_documents_update_own
  ON public.rag_documents FOR UPDATE TO authenticated
  USING (owner_id = (SELECT auth.uid()))
  WITH CHECK (owner_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS rag_documents_delete_own ON public.rag_documents;
CREATE POLICY rag_documents_delete_own
  ON public.rag_documents FOR DELETE TO authenticated
  USING (owner_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS rag_chunks_select_own ON public.rag_chunks;
CREATE POLICY rag_chunks_select_own
  ON public.rag_chunks FOR SELECT TO authenticated
  USING (owner_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS rag_chunks_insert_own ON public.rag_chunks;
CREATE POLICY rag_chunks_insert_own
  ON public.rag_chunks FOR INSERT TO authenticated
  WITH CHECK (
    owner_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.rag_documents d
      WHERE d.id = document_id
        AND d.owner_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS rag_chunks_delete_own ON public.rag_chunks;
CREATE POLICY rag_chunks_delete_own
  ON public.rag_chunks FOR DELETE TO authenticated
  USING (owner_id = (SELECT auth.uid()));

-- Hybrid exact vector + 'simple' keyword retrieval RPC.
-- SECURITY INVOKER ensures PostgreSQL RLS enforces owner isolation independently.
CREATE OR REPLACE FUNCTION public.match_rag_chunks(
  query_embedding extensions.vector(384),
  query_text text DEFAULT '',
  match_document_ids uuid[] DEFAULT NULL,
  match_count integer DEFAULT 5,
  min_similarity double precision DEFAULT 0.15
)
RETURNS TABLE (
  id uuid,
  document_id uuid,
  filename text,
  chunk_index integer,
  content text,
  metadata jsonb,
  embedding_model text,
  vector_similarity double precision,
  keyword_rank double precision,
  hybrid_score double precision
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
  WITH q AS (
    SELECT
      CASE
        WHEN btrim(COALESCE(query_text, '')) = '' THEN NULL::tsquery
        ELSE plainto_tsquery('simple', query_text)
      END AS tsq,
      LEAST(GREATEST(COALESCE(match_count, 5), 1), 20) AS lim
  ),
  scored AS (
    SELECT
      c.id,
      c.document_id,
      d.filename,
      c.chunk_index,
      c.content,
      c.metadata,
      c.embedding_model,
      (1.0 - (c.embedding <=> query_embedding))::double precision AS vector_similarity,
      CASE
        WHEN q.tsq IS NOT NULL AND to_tsvector('simple', c.content) @@ q.tsq
          THEN ts_rank_cd(to_tsvector('simple', c.content), q.tsq)::double precision
        ELSE 0.0::double precision
      END AS keyword_rank
    FROM public.rag_chunks c
    JOIN public.rag_documents d ON d.id = c.document_id
    CROSS JOIN q
    WHERE c.owner_id = (SELECT auth.uid())
      AND d.owner_id = (SELECT auth.uid())
      AND d.status = 'ready'
      AND (match_document_ids IS NULL OR c.document_id = ANY(match_document_ids))
  )
  SELECT
    s.id,
    s.document_id,
    s.filename,
    s.chunk_index,
    s.content,
    s.metadata,
    s.embedding_model,
    s.vector_similarity,
    s.keyword_rank,
    (s.vector_similarity + LEAST(s.keyword_rank * 0.18, 0.25))::double precision AS hybrid_score
  FROM scored s
  CROSS JOIN q
  WHERE s.vector_similarity >= min_similarity OR s.keyword_rank > 0.0
  ORDER BY hybrid_score DESC, s.vector_similarity DESC
  LIMIT (SELECT lim FROM q);
$$;

REVOKE EXECUTE ON FUNCTION public.match_rag_chunks(extensions.vector, text, uuid[], integer, double precision) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.match_rag_chunks(extensions.vector, text, uuid[], integer, double precision) TO authenticated;
