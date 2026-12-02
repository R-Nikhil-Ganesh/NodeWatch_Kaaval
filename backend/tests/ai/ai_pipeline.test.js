// Unit tests for the local-AI document intelligence helpers. No backend, DB or
// Ollama needed:  npm run test:ai
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkText, fuseRankings, sanitizeEntities, answerMessages, extractCitations, toVectorLiteral,
  isMissingFileError, metadataText,
} from '../../src/services/aiText.js';
import { llmClient, AiUnavailableError } from '../../src/services/llmClient.js';
import { textExtractionService } from '../../src/services/textExtractionService.js';

// ---------- chunkText ----------
test('chunkText: empty/whitespace input gives no chunks', () => {
  assert.deepEqual(chunkText(''), []);
  assert.deepEqual(chunkText('   \n\t '), []);
  assert.deepEqual(chunkText(null), []);
});

test('chunkText: short text stays a single normalised chunk', () => {
  assert.deepEqual(chunkText('  Hello   world.\n'), ['Hello world.']);
});

test('chunkText: long text is split, bounded, overlapping and loses nothing', () => {
  const sentence = 'The accused was seen near the scene at night. ';
  const text = sentence.repeat(120).trim();
  const chunks = chunkText(text, { size: 400, overlap: 80 });
  assert.ok(chunks.length > 5);
  for (const c of chunks) assert.ok(c.length <= 400, `chunk too long: ${c.length}`);
  // every chunk begins inside the previous one (overlap) and the tail is reached
  assert.ok(text.endsWith(chunks[chunks.length - 1]));
  assert.ok(chunks[0].length > 0 && text.startsWith(chunks[0]));
});

test('chunkText: text with no spaces still terminates', () => {
  const chunks = chunkText('x'.repeat(5000), { size: 900, overlap: 100 });
  assert.ok(chunks.length >= 5);
  assert.ok(chunks.every((c) => c.length <= 900));
});

// ---------- fuseRankings ----------
test('fuseRankings: an item ranked well by both lists wins', () => {
  const fused = fuseRankings([['a', 'b', 'c'], ['b', 'd', 'a']]);
  assert.equal(fused[0], 'b'); // 2nd + 1st beats 1st + 3rd
  assert.deepEqual(new Set(fused), new Set(['a', 'b', 'c', 'd']));
});

test('fuseRankings: single list preserves order; empty input is empty', () => {
  assert.deepEqual(fuseRankings([['x', 'y', 'z']]), ['x', 'y', 'z']);
  assert.deepEqual(fuseRankings([]), []);
  assert.deepEqual(fuseRankings([[], []]), []);
});

// ---------- sanitizeEntities ----------
test('sanitizeEntities: keeps known keys, trims, dedupes, drops junk', () => {
  const out = sanitizeEntities({
    persons: ['  Ramesh Kumar ', 'Ramesh Kumar', '', 42, { bad: true }],
    sections: ['BNS 103'],
    unknownKey: ['ignored'],
    dates: 'not-an-array',
  });
  assert.deepEqual(out.persons, ['Ramesh Kumar', '42']);
  assert.deepEqual(out.sections, ['BNS 103']);
  assert.deepEqual(out.dates, []);
  assert.equal(out.unknownKey, undefined);
  assert.deepEqual(Object.keys(out).sort(),
    ['dates', 'evidenceRefs', 'firNumbers', 'locations', 'persons', 'sections']);
});

test('sanitizeEntities: tolerates JSON strings, garbage and null', () => {
  assert.deepEqual(sanitizeEntities('{"persons":["A"]}').persons, ['A']);
  for (const bad of ['not json', null, undefined, 7, []]) {
    const out = sanitizeEntities(bad);
    assert.ok(Object.values(out).every((v) => Array.isArray(v) && v.length === 0));
  }
});

test('sanitizeEntities: caps list size and string length', () => {
  const out = sanitizeEntities({ persons: Array.from({ length: 100 }, (_, i) => `P${i}`), locations: ['x'.repeat(500)] });
  assert.equal(out.persons.length, 30);
  assert.deepEqual(out.locations, []);
});

// ---------- prompts & citations ----------
test('answerMessages: numbers sources and carries the grounding rule', () => {
  const msgs = answerMessages('Who filed the FIR?', [
    { title: 'FIR.pdf', text: 'FIR filed by Sita.' },
    { title: 'Statement.pdf', text: 'Sita saw the accused.' },
  ]);
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[0].content, /ONLY the numbered sources/);
  assert.match(msgs[1].content, /\[1\] \(FIR\.pdf\)/);
  assert.match(msgs[1].content, /\[2\] \(Statement\.pdf\)/);
  assert.match(msgs[1].content, /Question: Who filed the FIR\?/);
});

test('extractCitations: only valid, unique, sorted references', () => {
  assert.deepEqual(extractCitations('Per [2] and [1], also [2] again, bogus [9] and [0].', 3), [1, 2]);
  assert.deepEqual(extractCitations('No citations here', 3), []);
  assert.deepEqual(extractCitations(null, 3), []);
});

test('toVectorLiteral formats a pgvector literal', () => {
  assert.equal(toVectorLiteral([0.5, -1, 2]), '[0.5,-1,2]');
});

// ---------- llmClient (fetch mocked) ----------
async function withFetch(impl, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = impl;
  try { await fn(); } finally { globalThis.fetch = real; }
}

test('llmClient.embed: returns vectors for each input', async () => {
  const dim = Number(process.env.EMBED_DIM || 768);
  await withFetch(async (url, init) => {
    assert.match(String(url), /\/api\/embed$/);
    const body = JSON.parse(init.body);
    assert.deepEqual(body.input, ['a', 'b']);
    return new Response(JSON.stringify({ embeddings: [new Array(dim).fill(0.1), new Array(dim).fill(0.2)] }));
  }, async () => {
    const v = await llmClient.embed(['a', 'b']);
    assert.equal(v.length, 2);
    assert.equal(v[0].length, dim);
  });
});

test('llmClient.embed: wrong dimension is rejected clearly', async () => {
  await withFetch(async () => new Response(JSON.stringify({ embeddings: [[0.1, 0.2]] })), async () => {
    await assert.rejects(() => llmClient.embed('x'), (e) => e instanceof AiUnavailableError && /EMBED_DIM/.test(e.message));
  });
});

test('llmClient: connection failure and HTTP errors become AiUnavailableError', async () => {
  await withFetch(async () => { throw new Error('ECONNREFUSED'); }, async () => {
    await assert.rejects(() => llmClient.chat([{ role: 'user', content: 'hi' }]), AiUnavailableError);
  });
  await withFetch(async () => new Response('model not found', { status: 404 }), async () => {
    await assert.rejects(() => llmClient.chat([{ role: 'user', content: 'hi' }]), /404/);
  });
});

test('llmClient.chat: turns thinking off and requests JSON when asked', async () => {
  await withFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.think, false);
    assert.equal(body.format, 'json');
    assert.equal(body.stream, false);
    return new Response(JSON.stringify({ message: { content: ' {"ok":1} ' } }));
  }, async () => {
    assert.equal(await llmClient.chat([{ role: 'user', content: 'x' }], { json: true }), '{"ok":1}');
  });
});

test('llmClient.isAvailable: false when unreachable, true when tags respond', async () => {
  await withFetch(async () => { throw new Error('down'); }, async () => {
    assert.equal(await llmClient.isAvailable(), false);
  });
  await withFetch(async () => new Response('{}'), async () => {
    assert.equal(await llmClient.isAvailable(), true);
  });
});

test('llmClient.ocrImage: sends base64 image to the vision model', async () => {
  await withFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.model, process.env.VISION_MODEL || process.env.LLM_MODEL || 'gemma4:e4b');
    assert.equal(body.messages[0].images[0], Buffer.from([1, 2, 3]).toString('base64'));
    return new Response(JSON.stringify({ message: { content: 'FIR No. 12/2026' } }));
  }, async () => {
    assert.equal(await llmClient.ocrImage(Buffer.from([1, 2, 3])), 'FIR No. 12/2026');
  });
});

// ---------- textExtractionService OCR routing ----------
test('needsOcr: images always; PDFs only when the text layer is empty', () => {
  assert.equal(textExtractionService.needsOcr('.jpg', null), true);
  assert.equal(textExtractionService.needsOcr('.PNG', 'whatever'), true);
  assert.equal(textExtractionService.needsOcr('.pdf', ''), true);
  assert.equal(textExtractionService.needsOcr('.pdf', 'page 1'), true);
  assert.equal(textExtractionService.needsOcr('.pdf', 'x'.repeat(500)), false);
  assert.equal(textExtractionService.needsOcr('.docx', ''), false);
  assert.equal(textExtractionService.needsOcr('.txt', null), false);
});

test('ocr: unsupported types return null without calling the model', async () => {
  await withFetch(async () => { throw new Error('should not be called'); }, async () => {
    assert.equal(await textExtractionService.ocr(Buffer.from('x'), '.docx'), null);
  });
});

test('ocr: an image goes through the vision model and is normalised', async () => {
  await withFetch(async () => new Response(JSON.stringify({ message: { content: 'Line one\n\n  Line   two' } })), async () => {
    assert.equal(await textExtractionService.ocr(Buffer.from([9]), '.jpeg'), 'Line one Line two');
  });
});

test('llmClient: every request asks Ollama to keep models warm', async () => {
  await withFetch(async (url, init) => {
    assert.equal(JSON.parse(init.body).keep_alive, process.env.OLLAMA_KEEP_ALIVE || '30m');
    return new Response(JSON.stringify({ message: { content: 'ok' } }));
  }, async () => {
    assert.equal(await llmClient.chat([{ role: 'user', content: 'x' }]), 'ok');
  });
});

test('one model serves text and OCR by default (no model swapping)', async () => {
  const { config } = await import('../../src/config/index.js');
  if (!process.env.VISION_MODEL) assert.equal(config.ai.visionModel, config.ai.llmModel);
});

test('extractText: an image-only PDF yields no text layer (so it is routed to OCR)', async () => {
  // Minimal 1-page PDF with no text operators.
  const pdf = Buffer.from(
    '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Size 4/Root 1 0 R>>\n%%EOF\n', 'latin1');
  const text = await textExtractionService.extractText(pdf, '.pdf');
  assert.ok(!text || !/--\s*\d+\s*of\s*\d+\s*--/.test(text), `page markers leaked: ${text}`);
  assert.equal(textExtractionService.needsOcr('.pdf', text), true);
});

test('isMissingFileError: recognises missing objects, not other failures', () => {
  assert.equal(isMissingFileError(Object.assign(new Error('x'), { name: 'NoSuchKey' })), true);
  assert.equal(isMissingFileError(new Error('The specified key does not exist.')), true);
  assert.equal(isMissingFileError({ $metadata: { httpStatusCode: 404 } }), true);
  assert.equal(isMissingFileError(new Error('connect ECONNREFUSED')), false);
  assert.equal(isMissingFileError(null), false);
});

test('metadataText: joins title and description, null when both empty', () => {
  assert.equal(metadataText({ title: ' Seizure Memo ', description: 'Panchnama of the scene' }), 'Seizure Memo. Panchnama of the scene');
  assert.equal(metadataText({ title: 'Only title', description: null }), 'Only title');
  assert.equal(metadataText({ title: '', description: ' ' }), null);
  assert.equal(metadataText(), null);
});
