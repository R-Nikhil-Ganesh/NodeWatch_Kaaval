// API tests for the file size shown in the registrar's Case Files view (was "0 KB").
// Needs a running backend + Postgres + MinIO:   npm run test:documents
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { cleanupCases } from '../helpers/cleanup.js';

const API = process.env.API_BASE || 'http://127.0.0.1:4000';
const PASS = process.env.TEST_PASS || 'password123';
const caseId = `CASE_SIZE_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;

let registrar;

const login = async (path, username) =>
  (await (await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: PASS }) })).json());

async function upload(bytes, name) {
  const f = new FormData();
  f.append('file', new Blob([bytes], { type: 'application/octet-stream' }), name);
  f.append('caseId', caseId); f.append('title', name); f.append('docTypeLabel', 'FIR');
  const r = await fetch(`${API}/api/legal/documents/upload`, { method: 'POST', headers: { Authorization: `Bearer ${registrar.token}` }, body: f });
  assert.equal(r.status, 201, await r.clone().text());
  return r.json();
}
const listDocs = async () => (await (await fetch(`${API}/api/legal/documents?caseId=${caseId}`)).json());
const findDoc = async (id) => (await listDocs()).find((d) => d.document_id === id);

async function metadataOnly(title, fileUrl) {
  const r = await fetch(`${API}/api/legal/documents`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ caseId, title, type: 'FIR', description: 'metadata-only record', fileUrl }),
  });
  assert.equal(r.status, 201, await r.clone().text());
  return r.json();
}

test.before(async () => {
  assert.ok((await fetch(`${API}/health`).catch(() => null))?.ok, `Backend not reachable at ${API}`);
  registrar = await login('/api/legal/auth/login', 'legal5');
  const police = await login('/api/auth/login', 'police1');
  const c = await fetch(`${API}/cases`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caseId, title: 'File size test', location: 'T', userId: police.user.user_id || police.user.id }) });
  assert.equal(c.status, 201, await c.clone().text());
});
test.after(() => cleanupCases([caseId]));

test('a tiny uploaded file is recorded as 1 KB, not 0 KB', async () => {
  const doc = await upload(crypto.randomBytes(300), 'tiny.txt');
  assert.equal(doc.file_size_kb, 1);
  assert.equal(doc.file_format, 'TXT');
});

test('a larger file rounds up to whole KB', async () => {
  const doc = await upload(crypto.randomBytes(2500), 'bigger.txt');
  assert.equal(doc.file_size_kb, 3);
});

test('a record filed without a size gets it filled in from the stored file, and it is saved', async () => {
  const real = await upload(crypto.randomBytes(5000), 'source.txt');
  const key = real.file_url.replace('minio://', '');
  // Same situation as the copied FIR / witness statement records: points at a real file, no size recorded.
  const copy = await metadataOnly('Copied record', `minio://${key}`);
  assert.equal(copy.file_size_kb, null);

  const first = await findDoc(copy.document_id);
  assert.equal(first.file_size_kb, 5);
  assert.equal(first.file_format, 'TXT');

  const second = await findDoc(copy.document_id); // now a plain column read
  assert.equal(second.file_size_kb, 5);
});

test('a record whose file is missing stays unknown (null), without an error', async () => {
  const ghost = await metadataOnly('Ghost record', `minio://cases/${caseId}/does-not-exist.pdf`);
  const res = await fetch(`${API}/api/legal/documents?caseId=${caseId}`);
  assert.equal(res.status, 200);
  const doc = (await res.json()).find((d) => d.document_id === ghost.document_id);
  assert.equal(doc.file_size_kb, null);
});

test('a record with no file at all stays unknown', async () => {
  const nofile = await metadataOnly('No file', undefined);
  const doc = await findDoc(nofile.document_id);
  assert.equal(doc.file_size_kb, null);
});

test('regression: a file whose text contains NUL bytes uploads fine (was a 500)', async () => {
  const doc = await upload(Buffer.from([0x68, 0x69, 0x00, 0x21, 0x00, 0xff]), 'binary-named.txt');
  assert.equal(doc.file_size_kb, 1);
});
