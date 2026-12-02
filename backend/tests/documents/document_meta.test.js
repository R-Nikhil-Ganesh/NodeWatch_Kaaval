// Unit tests for document size/format helpers (no backend needed):  npm run test:documents:unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { kbFromBytes, formatFromKey, needsFileMeta } from '../../src/services/documentMeta.js';

test('kbFromBytes: tiny files are 1 KB, never 0', () => {
  assert.equal(kbFromBytes(1), 1);
  assert.equal(kbFromBytes(300), 1);
  assert.equal(kbFromBytes(1024), 1);
  assert.equal(kbFromBytes(1025), 2);
  assert.equal(kbFromBytes(152768), 150);
  assert.equal(kbFromBytes(11268854), 11005);
});

test('kbFromBytes: empty or invalid sizes are 0 (unknown), not NaN', () => {
  for (const bad of [0, -5, null, undefined, 'abc', NaN]) assert.equal(kbFromBytes(bad), 0);
  assert.equal(kbFromBytes('2048'), 2);
});

test('formatFromKey: extension in capitals, null when there is none', () => {
  assert.equal(formatFromKey('cases/C1/EV-1.pdf'), 'PDF');
  assert.equal(formatFromKey('cases/C1/documents/a.b.DOCX'), 'DOCX');
  assert.equal(formatFromKey('statement.txt'), 'TXT');
  assert.equal(formatFromKey('cases/C1/noextension'), null);
  assert.equal(formatFromKey(''), null);
  assert.equal(formatFromKey(null), null);
});

test('needsFileMeta: only stored files that lack a size or a format', () => {
  const url = 'minio://cases/C1/x.pdf';
  assert.equal(needsFileMeta({ file_url: url, file_size_kb: null, file_format: null }), true);
  assert.equal(needsFileMeta({ file_url: url, file_size_kb: 0, file_format: 'PDF' }), true); // old rounding bug
  assert.equal(needsFileMeta({ file_url: url, file_size_kb: 12, file_format: null }), true);
  assert.equal(needsFileMeta({ file_url: url, file_size_kb: 12, file_format: 'PDF' }), false);
  assert.equal(needsFileMeta({ file_url: null, file_size_kb: null, file_format: null }), false); // no file at all
  assert.equal(needsFileMeta({ file_url: 'https://example.com/x.pdf', file_size_kb: null, file_format: null }), false);
  assert.equal(needsFileMeta(null), false);
});

// ---- regression: NUL bytes in extracted text made the upload fail with a 500 ----
import { cleanText, textExtractionService } from '../../src/services/textExtractionService.js';

test('cleanText removes NUL and control characters and collapses whitespace', () => {
  assert.equal(cleanText('a\u0000b\u0001c   d\n\ne'), 'a b c d e');
  assert.equal(cleanText('\u0000\u0000'), '');
  assert.equal(cleanText(null), '');
  assert.equal(cleanText('  keep  Hindi: नमस्ते  and café '), 'keep Hindi: नमस्ते and café');
});

test('extractText on a binary-looking .txt never returns a NUL (Postgres would reject it)', async () => {
  const text = await textExtractionService.extractText(Buffer.from([0x68, 0x69, 0x00, 0x00, 0x21, 0xff, 0xfe]), '.txt');
  assert.ok(text === null || !text.includes('\u0000'));
});
