import express from 'express';
import { query } from '../../db/index.js';
import { requireAuth } from '../../middleware/auth.js';
import { llmClient } from '../../services/llmClient.js';
import { fuseRankings, toVectorLiteral } from '../../services/aiText.js';

const router = express.Router();

// GET /api/legal/search?q=... — a single natural-language box across cases,
// filed documents and evidence, scoped to the same "onboarded to court"
// cases the rest of the legal portal sees (court_stage IS NOT NULL).
//
// Hybrid search: Postgres full-text (websearch_to_tsquery) fused with semantic
// matches from local-model embeddings (pgvector) via reciprocal-rank fusion.
// If Ollama or pgvector is unavailable it silently returns full-text results.
//
// Documents are matched against content_text (extracted at upload time by
// textExtractionService — PDF/DOCX/TXT only, see documentRoutes.js) in
// addition to title/description, so a filing's body text is searchable too.
async function fullTextSearch(q) {
  {
    const { rows } = await query(
      `WITH parsed AS (SELECT websearch_to_tsquery('english', $1) AS tsq)
       SELECT * FROM (
         SELECT
           'case' AS "entityType",
           c.case_id AS id,
           c.case_id AS "caseId",
           c.title AS title,
           COALESCE(c.fir_number, c.cnr_number, c.case_id) AS subtitle,
           LEFT(COALESCE(c.description, ''), 200) AS snippet,
           ts_rank(
             to_tsvector('english', coalesce(c.title,'') || ' ' || coalesce(c.description,'') || ' ' || coalesce(c.fir_number,'') || ' ' || coalesce(c.cnr_number,'')),
             (SELECT tsq FROM parsed)
           ) AS rank
         FROM cases c
         WHERE c.court_stage IS NOT NULL AND c.is_deleted = FALSE
           AND to_tsvector('english', coalesce(c.title,'') || ' ' || coalesce(c.description,'') || ' ' || coalesce(c.fir_number,'') || ' ' || coalesce(c.cnr_number,''))
               @@ (SELECT tsq FROM parsed)

         UNION ALL

         SELECT
           'document' AS "entityType",
           d.document_id::text AS id,
           d.case_id AS "caseId",
           d.title AS title,
           COALESCE(d.doc_type_label, d.type::text) AS subtitle,
           COALESCE(
             NULLIF(LEFT(COALESCE(d.description, ''), 200), ''),
             LEFT(COALESCE(d.content_text, ''), 200)
           ) AS snippet,
           ts_rank(
             to_tsvector('english', coalesce(d.title,'') || ' ' || coalesce(d.description,'') || ' ' || coalesce(d.content_text,'')),
             (SELECT tsq FROM parsed)
           ) AS rank
         FROM case_documents d
         JOIN cases dc ON dc.case_id = d.case_id AND dc.court_stage IS NOT NULL AND dc.is_deleted = FALSE
         WHERE to_tsvector('english', coalesce(d.title,'') || ' ' || coalesce(d.description,'') || ' ' || coalesce(d.content_text,''))
               @@ (SELECT tsq FROM parsed)

         UNION ALL

         SELECT
           'evidence' AS "entityType",
           e.evidence_id AS id,
           e.case_id AS "caseId",
           COALESCE(e.name, e.file_name) AS title,
           e.type::text AS subtitle,
           LEFT(COALESCE(e.notes, ''), 200) AS snippet,
           ts_rank(
             to_tsvector('english', coalesce(e.name,'') || ' ' || coalesce(e.file_name,'') || ' ' || coalesce(e.notes,'')),
             (SELECT tsq FROM parsed)
           ) AS rank
         FROM evidence e
         JOIN cases ec ON ec.case_id = e.case_id AND ec.court_stage IS NOT NULL AND ec.is_deleted = FALSE
         WHERE e.is_deleted = FALSE
           AND to_tsvector('english', coalesce(e.name,'') || ' ' || coalesce(e.file_name,'') || ' ' || coalesce(e.notes,''))
               @@ (SELECT tsq FROM parsed)
       ) results
       ORDER BY rank DESC
       LIMIT 40`,
      [q]
    );
    return rows;
  }
}

// Meaning-based matches: nearest document chunks to the query embedding,
// collapsed to one hit per document (best chunk wins). Returns [] whenever the
// local model or pgvector isn't available so the caller can use full-text only.
async function semanticDocumentSearch(q) {
  try {
    const { rows: t } = await query(`SELECT to_regclass('public.document_chunks') AS t`);
    if (!t[0].t) return [];
    const [vec] = await llmClient.embed(q);
    const { rows } = await query(
      `SELECT DISTINCT ON (d.document_id)
         'document' AS "entityType",
         d.document_id::text AS id,
         d.case_id AS "caseId",
         d.title AS title,
         COALESCE(d.doc_type_label, d.type::text) AS subtitle,
         LEFT(ch.text, 200) AS snippet,
         ch.dist AS dist
       FROM (
         SELECT document_id, text, embedding <=> $1::vector AS dist
         FROM document_chunks ORDER BY embedding <=> $1::vector LIMIT 40
       ) ch
       JOIN case_documents d ON d.document_id = ch.document_id
       JOIN cases c ON c.case_id = d.case_id AND c.court_stage IS NOT NULL AND c.is_deleted = FALSE
       ORDER BY d.document_id, ch.dist`,
      [toVectorLiteral(vec)]
    );
    return rows.sort((a, b) => a.dist - b.dist);
  } catch {
    return [];
  }
}

router.get('/', requireAuth, async (req, res) => {
  try {
    const q = (req.query.q || '').toString().trim();
    if (q.length < 2) return res.json([]);

    const [textRows, semRows] = await Promise.all([fullTextSearch(q), semanticDocumentSearch(q)]);
    if (!semRows.length) return res.json(textRows);

    // Hybrid: fuse the full-text ranking with the semantic ranking. Rows keep the
    // same shape as the full-text-only path (semantic-only hits have no `rank`).
    const keyOf = (r) => `${r.entityType}:${r.id}`;
    const byKey = new Map();
    for (const r of [...textRows, ...semRows]) {
      if (!byKey.has(keyOf(r))) byKey.set(keyOf(r), r);
    }
    const fused = fuseRankings([textRows.map(keyOf), semRows.map(keyOf)]);
    res.json(fused.slice(0, 40).map((k) => {
      const { dist, ...row } = byKey.get(k);
      return row;
    }));
  } catch (err) {
    console.error('[Legal Search Error]', err);
    res.status(500).json({ message: 'Server error' });
  }
});

export default router;
