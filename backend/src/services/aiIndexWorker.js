import path from 'path';
import { query } from '../db/index.js';
import { config } from '../config/index.js';
import { storageService } from './storageService.js';
import { textExtractionService } from './textExtractionService.js';
import { llmClient, AiUnavailableError } from './llmClient.js';
import { auditService } from './auditService.js';
import {
  chunkText, entityMessages, sanitizeEntities, toVectorLiteral, isMissingFileError, metadataText, PROMPT_VERSION,
} from './aiText.js';

let _running = false;
let _timer = null;
let _busy = false;

const BATCH = 5;
const EMBED_BATCH = 16;

const keyOf = (fileUrl) => (fileUrl || '').replace(/^minio:\/\//, '');

async function hasChunkTable() {
  const { rows } = await query(`SELECT to_regclass('public.document_chunks') AS t`);
  return !!rows[0].t;
}

async function markFailed(doc, err) {
  const attempts = doc.ai_attempts + 1;
  const status = attempts >= config.ai.maxAttempts ? 'FAILED' : 'PENDING';
  await query(
    `UPDATE case_documents SET ai_status = $2, ai_attempts = $3, ai_error = $4 WHERE document_id = $1`,
    [doc.document_id, status, attempts, String(err?.message || err).slice(0, 500)]
  );
}

async function releaseUnattempted(doc) {
  // Model server went away mid-job: not the document's fault, so don't burn an attempt.
  await query(`UPDATE case_documents SET ai_status = 'PENDING' WHERE document_id = $1`, [doc.document_id]);
}

/** Embed and store chunks (replacing any previous index of this document). */
async function indexChunks(doc, text) {
  const chunks = chunkText(text);
  const vectors = [];
  for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
    vectors.push(...await llmClient.embed(chunks.slice(i, i + EMBED_BATCH)));
  }
  await query('DELETE FROM document_chunks WHERE document_id = $1', [doc.document_id]);
  for (let i = 0; i < chunks.length; i++) {
    await query(
      `INSERT INTO document_chunks (document_id, case_id, chunk_index, text, embedding)
       VALUES ($1, $2, $3, $4, $5::vector)`,
      [doc.document_id, doc.case_id, i, chunks[i], toVectorLiteral(vectors[i])]
    );
  }
  return chunks.length;
}

export const aiIndexWorker = {
  start() {
    if (_running || !config.ai.enabled) return;
    _running = true;
    // A crash mid-job leaves rows PROCESSING forever; put them back in the queue.
    query(`UPDATE case_documents SET ai_status = 'PENDING' WHERE ai_status = 'PROCESSING'`)
      .then(async () => {
        // Documents indexed before pgvector was installed are marked DONE but have no
        // search vectors; queue them again once the chunk table exists.
        if (!(await hasChunkTable())) return;
        const { rowCount } = await query(
          `UPDATE case_documents d SET ai_status = 'PENDING', ai_attempts = 0
           WHERE d.ai_status = 'DONE' AND d.ai_error IS NULL
             AND NOT EXISTS (SELECT 1 FROM document_chunks c WHERE c.document_id = d.document_id)`
        );
        if (rowCount) console.log(`🧠 [AI Index] Re-queued ${rowCount} document(s) that had no search vectors`);
      })
      .catch((err) => console.error('[AI Index] startup reset failed:', err.message));
    console.log(`🧠 [AI Index] Worker started — models: ${config.ai.llmModel} / ${config.ai.visionModel} / ${config.ai.embedModel}`);
    this.scheduleNext();
  },

  stop() {
    _running = false;
    if (_timer) clearTimeout(_timer);
    _timer = null;
  },

  scheduleNext() {
    if (!_running) return;
    _timer = setTimeout(async () => {
      await this.processBatch();
      this.scheduleNext();
    }, config.ai.pollIntervalMs);
  },

  /** Queue a document for AI indexing (called right after upload; never throws). */
  async enqueue(documentId) {
    if (!config.ai.enabled) return;
    await query(
      `UPDATE case_documents SET ai_status = 'PENDING', ai_attempts = 0, ai_error = NULL WHERE document_id = $1`,
      [documentId]
    ).catch((err) => console.error('[AI Index] enqueue failed:', err.message));
  },

  async processBatch() {
    if (_busy) return;
    _busy = true;
    try {
      const { rows: pending } = await query(
        `SELECT document_id FROM case_documents WHERE ai_status = 'PENDING' ORDER BY created_at ASC LIMIT 1`
      );
      if (!pending.length) return;
      // Leave documents queued (not failed) while the model server is down.
      if (!(await llmClient.isAvailable())) return;

      const { rows: docs } = await query(
        `UPDATE case_documents SET ai_status = 'PROCESSING'
         WHERE document_id IN (
           SELECT document_id FROM case_documents WHERE ai_status = 'PENDING'
           ORDER BY created_at ASC LIMIT $1 FOR UPDATE SKIP LOCKED)
         RETURNING document_id, case_id, title, description, file_url, content_text, ai_attempts`,
        [BATCH]
      );

      const vectorsOk = await hasChunkTable();
      const work = [];

      // Pass 1: fetch files and run OCR where needed.
      for (const doc of docs) {
        try {
          const key = keyOf(doc.file_url);
          const ext = path.extname(key);
          let text = doc.content_text;
          let ocrUsed = false;
          if (!text || textExtractionService.needsOcr(ext, text)) {
            const buffer = await storageService.getFileBuffer(key);
            if (!text) text = await textExtractionService.extractText(buffer, ext);
            if (textExtractionService.needsOcr(ext, text)) {
              const ocrText = await textExtractionService.ocr(buffer, ext);
              if (ocrText) { text = ocrText; ocrUsed = true; }
            }
          }
          work.push({ doc, text, ocrUsed });
        } catch (err) {
          if (err instanceof AiUnavailableError) {
            await releaseUnattempted(doc);
            console.error(`[AI Index] model unavailable for ${doc.document_id}:`, err.message);
          } else if (isMissingFileError(err)) {
            // The stored file doesn't exist (seeded/legacy record): retrying can't help.
            // Index the title + description so the document is still findable.
            const text = metadataText(doc);
            if (text) work.push({ doc, text, ocrUsed: false });
            else await query(
              `UPDATE case_documents SET ai_status = 'FAILED', ai_attempts = $2, ai_error = 'file missing from storage' WHERE document_id = $1`,
              [doc.document_id, config.ai.maxAttempts]
            );
            console.warn(`[AI Index] file missing for ${doc.document_id}; ${text ? 'indexing title/description only' : 'skipped'}`);
          } else {
            await markFailed(doc, err);
            console.error(`[AI Index] OCR/read failed for ${doc.document_id}:`, err.message);
          }
        }
      }

      // Pass 2: embeddings + entity suggestions.
      for (const { doc, text, ocrUsed } of work) {
        try {
          if (!text) {
            await query(
              `UPDATE case_documents SET ai_status = 'DONE', ai_indexed_at = NOW(), ocr_used = $2, ai_error = 'no extractable text' WHERE document_id = $1`,
              [doc.document_id, ocrUsed]
            );
            continue;
          }

          const chunkCount = vectorsOk ? await indexChunks(doc, text) : 0;

          let entities = null;
          try {
            entities = sanitizeEntities(await llmClient.chat(entityMessages(text), { json: true }));
          } catch (err) {
            if (err instanceof AiUnavailableError) throw err;
            entities = null; // entity suggestions are a nicety; indexing already succeeded
          }

          await query(
            `UPDATE case_documents SET
               ai_status = 'DONE', ai_indexed_at = NOW(), ai_error = NULL, ocr_used = $2,
               content_text = $3,
               ai_entities = CASE WHEN $4::jsonb IS NULL THEN ai_entities ELSE $4::jsonb END
             WHERE document_id = $1`,
            [
              doc.document_id, ocrUsed, text,
              entities ? JSON.stringify({
                status: 'PENDING',
                model: config.ai.llmModel,
                promptVersion: PROMPT_VERSION,
                entities,
              }) : null,
            ]
          );

          await auditService.log({
            caseId: doc.case_id,
            action: 'AI_INDEX_DOC',
            userRole: 'SYSTEM',
            source: 'WEB',
            details: {
              title: doc.title,
              model: `${config.ai.llmModel}|${config.ai.embedModel}${ocrUsed ? '|' + config.ai.visionModel : ''}`,
              promptVersion: PROMPT_VERSION,
              chunks: chunkCount,
            },
          }).catch(() => {});
        } catch (err) {
          if (err instanceof AiUnavailableError) await releaseUnattempted(doc);
          else await markFailed(doc, err);
          console.error(`[AI Index] indexing failed for ${doc.document_id}:`, err.message);
        }
      }
    } catch (err) {
      console.error('[AI Index] batch error:', err.message);
    } finally {
      _busy = false;
    }
  },
};
