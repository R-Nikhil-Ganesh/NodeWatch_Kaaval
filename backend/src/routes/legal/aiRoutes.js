import express from 'express';
import { query } from '../../db/index.js';
import { requireAuth, requireRegistrar } from '../../middleware/auth.js';
import { llmClient, AiUnavailableError } from '../../services/llmClient.js';
import { auditService } from '../../services/auditService.js';
import { config } from '../../config/index.js';
import {
  answerMessages, extractCitations, toVectorLiteral, PROMPT_VERSION,
} from '../../services/aiText.js';

const router = express.Router();

const TOP_K = 6;
const MAX_QUESTION_CHARS = 500;

// GET /api/legal/ai/status — lets the UI hide AI widgets when the local model
// server is down instead of showing errors.
router.get('/status', requireAuth, async (req, res) => {
  const available = await llmClient.isAvailable();
  res.json({ enabled: config.ai.enabled, available });
});

// POST /api/legal/ai/ask { caseId, question } — answers from the filed
// documents of ONE case, with citations. Scoped to court-onboarded cases like
// the rest of the legal portal. The model only sees retrieved chunks.
router.post('/ask', requireAuth, async (req, res) => {
  try {
    const caseId = (req.body?.caseId || '').toString();
    const question = (req.body?.question || '').toString().trim();
    if (!caseId) return res.status(400).json({ message: 'caseId is required' });
    if (question.length < 3) return res.status(400).json({ message: 'Ask a longer question' });
    if (question.length > MAX_QUESTION_CHARS) {
      return res.status(400).json({ message: `Question must be under ${MAX_QUESTION_CHARS} characters` });
    }

    const { rows: caseRows } = await query(
      `SELECT case_id FROM cases WHERE case_id = $1 AND is_deleted = FALSE AND court_stage IS NOT NULL`,
      [caseId]
    );
    if (!caseRows.length) return res.status(404).json({ message: 'Case not found' });

    const { rows: t } = await query(`SELECT to_regclass('public.document_chunks') AS t`);
    if (!t[0].t) return res.status(503).json({ message: 'Semantic search is not set up (pgvector missing)' });

    const [vec] = await llmClient.embed(question);
    const { rows: chunks } = await query(
      `SELECT ch.document_id, ch.text, d.title
       FROM document_chunks ch
       JOIN case_documents d ON d.document_id = ch.document_id
       WHERE ch.case_id = $2
       ORDER BY ch.embedding <=> $1::vector
       LIMIT ${TOP_K}`,
      [toVectorLiteral(vec), caseId]
    );

    if (!chunks.length) {
      return res.json({
        answer: 'No indexed documents are available for this case yet.',
        citations: [],
        model: config.ai.llmModel,
      });
    }

    const raw = await llmClient.chat(answerMessages(question, chunks));
    // Some models can emit <think> blocks even with thinking off; never show them.
    const answer = raw.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    const used = extractCitations(answer, chunks.length);

    await auditService.log({
      caseId,
      userId: req.auth.userId,
      userRole: req.auth.role,
      action: 'AI_ASK',
      source: 'WEB',
      details: { title: question.slice(0, 200), model: config.ai.llmModel, promptVersion: PROMPT_VERSION },
    }).catch(() => {});

    res.json({
      answer,
      citations: used.map((n) => ({
        ref: n,
        documentId: chunks[n - 1].document_id,
        title: chunks[n - 1].title,
        excerpt: chunks[n - 1].text.slice(0, 300),
      })),
      model: config.ai.llmModel,
    });
  } catch (err) {
    if (err instanceof AiUnavailableError) {
      return res.status(503).json({ message: 'The local AI service is unavailable right now.' });
    }
    console.error('[Legal AI Ask Error]', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/legal/ai/documents/:documentId/entities — a Registrar confirms
// (optionally after editing) the AI's suggested details. Nothing becomes
// "confirmed" without a named human.
router.put('/documents/:documentId/entities', requireAuth, requireRegistrar, async (req, res) => {
  try {
    const { documentId } = req.params;
    const incoming = req.body?.entities;
    if (!incoming || typeof incoming !== 'object') {
      return res.status(400).json({ message: 'entities object is required' });
    }
    const { sanitizeEntities } = await import('../../services/aiText.js');
    const entities = sanitizeEntities(incoming);

    const { rows } = await query(
      `UPDATE case_documents SET ai_entities = jsonb_build_object(
           'status', 'CONFIRMED',
           'model', COALESCE(ai_entities->>'model', 'manual'),
           'promptVersion', ai_entities->>'promptVersion',
           'entities', $2::jsonb,
           'confirmedBy', $3::text,
           'confirmedAt', to_jsonb(NOW()))
       WHERE document_id = $1
       RETURNING document_id, case_id, title, ai_entities`,
      [documentId, JSON.stringify(entities), req.auth.userId]
    );
    if (!rows.length) return res.status(404).json({ message: 'Document not found' });

    await auditService.log({
      caseId: rows[0].case_id,
      userId: req.auth.userId,
      userRole: req.auth.role,
      action: 'AI_CONFIRM',
      source: 'WEB',
      details: { title: rows[0].title },
    }).catch(() => {});

    res.json(rows[0].ai_entities);
  } catch (err) {
    console.error('[Legal AI Confirm Error]', err);
    res.status(500).json({ message: 'Server error' });
  }
});

export default router;
