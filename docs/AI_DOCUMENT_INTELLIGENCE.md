# AI Document Intelligence (local models)

Makes filed court documents searchable and answerable without sending case data off the deployment. Everything is optional: with Ollama stopped, uploads and full-text search behave exactly as before.

## What it does
| Feature | How |
|---|---|
| OCR of scans / images | The same Gemma 4 model (`gemma4:e4b`) reads image uploads and PDFs with no text layer (first `AI_OCR_MAX_PAGES`=10 pages) |
| Semantic search | Chunks embedded with `nomic-embed-text` into pgvector; fused with the existing full-text rank (reciprocal-rank fusion) in `GET /api/legal/search` |
| Case Q&A | `POST /api/legal/ai/ask` retrieves the case's top chunks; `gemma4:e4b` answers **only** from them, with `[n]` citations |
| Suggested details | Names, dates, legal sections, FIR numbers, evidence refs, places extracted as **suggestions**; a Registrar confirms via `PUT /api/legal/ai/documents/:id/entities` |

## Guarantees
- AI never touches evidence, hashes, integrity status or custody records.
- Upload never waits on AI; jobs queue (`case_documents.ai_status`) and are retried. A down model server leaves jobs `PENDING`; only real per-document errors count toward `AI_MAX_ATTEMPTS`.
- Every index, question and confirmation is written to `audit_logs` (`AI_INDEX_DOC`, `AI_ASK`, `AI_CONFIRM`) with the model name and prompt version.
- Q&A and search are scoped to court-onboarded cases (`court_stage IS NOT NULL`), the same as the rest of the legal portal.

## Setup
1. `cd backend && npm run db:migrate` (adds `ai_*` columns; creates `document_chunks` only if pgvector exists).
2. Ollama with the models: `ollama pull gemma4:e4b nomic-embed-text` — or `docker compose --profile ai up -d`.
3. For semantic search use the pgvector image (`docker compose up -d postgres`; default `POSTGRES_IMAGE=pgvector/pgvector:pg16`). It is Debian-based, the old image was Alpine, so on an **existing** data volume run `REINDEX DATABASE kaaval_db;` once. Without pgvector, OCR, entity suggestions and full-text search still work.
4. Config: see "Local AI" in `.env.example`. Only two models are needed: one multimodal model for OCR/Q&A/details (`LLM_MODEL`, also used for OCR unless `VISION_MODEL` is set) and the small embedding model. A text-only model (`qwen3:4b`, `llama3.2:3b`) means setting `VISION_MODEL` to a vision-capable one, which brings back model swapping.

## Notes / limits
- Small local models are slow on CPU: the first OCR call after a cold start took ~80 s in testing; the worker processes a few documents per poll and uses a single model for OCR and text so there is no model swapping.
- `EMBED_DIM` (768) must match `vector(768)` in `backend/src/db/ai_extension.sql`; switching embedding model means altering the column and re-queuing documents (`UPDATE case_documents SET ai_status='PENDING'`).
- Answers can still be wrong. The UI labels them AI-assisted and links to sources.
- Tests: `npm run test:ai` (no backend), `npm run test:ai:api` (needs backend).
