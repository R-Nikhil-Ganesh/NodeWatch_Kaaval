// Pure helpers for the AI pipeline (no I/O) so they can be unit-tested directly.

export const PROMPT_VERSION = 'v1';

/**
 * Split text into overlapping chunks of roughly `size` characters, preferring
 * to break on sentence/space boundaries. Small local models and embedders
 * work best with short passages.
 */
export function chunkText(text, { size = 900, overlap = 150 } = {}) {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];

  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const window = clean.slice(start, end);
      const cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '));
      const space = window.lastIndexOf(' ');
      const boundary = cut > size * 0.5 ? cut + 1 : space > size * 0.5 ? space : -1;
      if (boundary > 0) end = start + boundary;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

/**
 * Reciprocal-rank fusion of several ranked id lists (best first).
 * Returns ids ordered by fused score. k=60 is the standard damping constant.
 */
export function fuseRankings(lists, { k = 60 } = {}) {
  const scores = new Map();
  for (const list of lists) {
    list.forEach((id, idx) => {
      scores.set(id, (scores.get(id) || 0) + 1 / (k + idx + 1));
    });
  }
  return [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

const ENTITY_KEYS = ['persons', 'dates', 'sections', 'firNumbers', 'evidenceRefs', 'locations'];

/**
 * Validate the model's entity JSON. Small models drift, so we keep only known
 * keys, coerce to trimmed unique strings, and cap sizes. Anything unusable
 * yields an empty set rather than throwing.
 */
export function sanitizeEntities(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch { obj = null; }
  }
  const out = {};
  for (const key of ENTITY_KEYS) {
    const val = obj && typeof obj === 'object' ? obj[key] : null;
    const arr = Array.isArray(val) ? val : [];
    out[key] = [...new Set(
      arr.filter((v) => typeof v === 'string' || typeof v === 'number')
         .map((v) => String(v).trim())
         .filter((v) => v.length > 0 && v.length <= 120)
    )].slice(0, 30);
  }
  return out;
}

export function entityMessages(text) {
  return [
    {
      role: 'system',
      content:
        'You extract facts from Indian court/police documents. Reply with JSON only, using exactly ' +
        'these keys, each an array of short strings copied from the text: persons, dates, sections ' +
        '(legal sections e.g. "BNS 103", "IPC 302", "Section 63 BSA"), firNumbers, evidenceRefs, locations. ' +
        'Do not invent anything that is not in the text. Use [] when nothing is found.',
    },
    { role: 'user', content: text.slice(0, 6000) },
  ];
}

/**
 * Build the grounded Q&A prompt. Sources are numbered [1], [2]... so the model
 * can cite them; the route maps those numbers back to documents.
 */
export function answerMessages(question, sources) {
  const context = sources
    .map((s, i) => `[${i + 1}] (${s.title})\n${s.text}`)
    .join('\n\n');
  return [
    {
      role: 'system',
      content:
        'You answer questions about a court case using ONLY the numbered sources provided. ' +
        'Cite sources inline like [1] or [2]. If the sources do not contain the answer, reply exactly: ' +
        '"The filed documents do not contain this information." Be concise and never speculate.',
    },
    { role: 'user', content: `Sources:\n${context}\n\nQuestion: ${question}` },
  ];
}

/** Which [n] citations did the model actually use? Out-of-range numbers are dropped. */
export function extractCitations(answer, sourceCount) {
  const used = new Set();
  for (const m of (answer || '').matchAll(/\[(\d{1,2})\]/g)) {
    const n = parseInt(m[1], 10);
    if (n >= 1 && n <= sourceCount) used.add(n);
  }
  return [...used].sort((a, b) => a - b);
}

/** Did object storage report that the file simply isn't there (permanent, not worth retrying)? */
export function isMissingFileError(err) {
  return err?.name === 'NoSuchKey' || err?.Code === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404
    || /specified key does not exist/i.test(err?.message || '');
}

/**
 * When a document's file can't be read (seeded/legacy records), still make its
 * title and description searchable instead of leaving it out of the index.
 */
export function metadataText({ title, description } = {}) {
  return [title, description].map((v) => (v || '').trim()).filter(Boolean).join('. ') || null;
}

/** pgvector text literal for a float array. */
export const toVectorLiteral = (vec) => `[${vec.join(',')}]`;
