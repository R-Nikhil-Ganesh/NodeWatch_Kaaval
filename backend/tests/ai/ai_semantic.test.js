// Full-stack semantic search + grounded Q&A against REAL Ollama and pgvector.
// Skipped unless AI_FULL=1 (needs the models pulled and the pgvector image):
//   AI_FULL=1 API_BASE=http://127.0.0.1:4000 npm run test:ai:full
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { cleanupCases } from '../helpers/cleanup.js';

const FULL = process.env.AI_FULL === '1';
const API = process.env.API_BASE || 'http://127.0.0.1:4000';
const PASS = process.env.TEST_PASS || 'password123';
const stamp = `${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;

const post = (p, b, h = {}) => fetch(API + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(b) });
const login = async (path, username) => (await post(path, { username, password: PASS })).json();

const createdCases = [];
let registrar, prosecutor, A, B, docA, docB;
test.after(() => cleanupCases(createdCases));

async function fileDoc(caseId, text, police) {
  const c = await post('/cases', { caseId, title: `Semantic ${caseId}`, location: 'T', userId: police.user.user_id || police.user.id });
  assert.equal(c.status, 201);
  const f = new FormData();
  f.append('file', new Blob([text], { type: 'text/plain' }), 's.txt');
  f.append('caseId', caseId); f.append('title', 'Statement'); f.append('docTypeLabel', 'Chargesheet');
  const r = await fetch(API + '/api/legal/documents/upload', { method: 'POST', headers: { Authorization: `Bearer ${registrar.token}` }, body: f });
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json()).document_id;
}

async function waitIndexed(docIds, ms = 180000) {
  // Indexed documents expose ai_status DONE in the listing the UI uses.
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const states = await Promise.all(docIds.map(async ({ caseId, id }) =>
      (await (await fetch(`${API}/api/legal/documents?caseId=${caseId}`)).json()).find((d) => d.document_id === id)?.ai_status));
    if (states.every((s) => s === 'DONE')) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
  assert.fail('documents were not indexed in time (is Ollama running with the models?)');
}

test.before(async () => {
  if (!FULL) return;
  const st = await (await fetch(`${API}/api/legal/ai/status`, { headers: { Authorization: `Bearer ${(await login('/api/legal/auth/login', 'legal1')).token}` } })).json();
  assert.ok(st.available, 'Ollama must be reachable for AI_FULL tests');
  registrar = await login('/api/legal/auth/login', 'legal5');
  prosecutor = await login('/api/legal/auth/login', 'legal1');
  const police = await login('/api/auth/login', 'police1');
  A = `CASE_SEM_A_${stamp}`; B = `CASE_SEM_B_${stamp}`;
  createdCases.push(A, B);
  docA = await fileDoc(A, 'Inspector noted that the suspect was found holding a sharp blade near the old bus stand at midnight. The blade was seized and sealed in a bag.', police);
  docB = await fileDoc(B, 'The complainant stated that her red bicycle was stolen from outside the temple on Sunday morning.', police);
  await waitIndexed([{ caseId: A, id: docA }, { caseId: B, id: docB }]);
});

const H = () => ({ Authorization: `Bearer ${prosecutor.token}` });
const ask = async (caseId, question) => { const r = await post('/api/legal/ai/ask', { caseId, question }, H()); return { status: r.status, ...(await r.json()) }; };

test('semantic search finds a document with no shared words ("knife" -> "blade")', { skip: !FULL }, async () => {
  const rows = await (await fetch(`${API}/api/legal/search?q=${encodeURIComponent('knife recovered from the scene')}`, { headers: H() })).json();
  const a = rows.findIndex((r) => r.id === docA);
  const b = rows.findIndex((r) => r.id === docB);
  assert.ok(a >= 0, 'blade document is returned');
  assert.ok(b === -1 || a < b, 'blade document outranks the unrelated bicycle document');
});

test('Q&A answers from the case with a citation to its own document', { skip: !FULL }, async () => {
  const r = await ask(A, 'What weapon was the suspect carrying and where?');
  assert.equal(r.status, 200);
  assert.match(r.answer, /blade/i);
  assert.ok(r.citations.length >= 1 && r.citations.every((c) => c.documentId === docA));
});

test('Q&A refuses facts that are only in another case', { skip: !FULL }, async () => {
  const r = await ask(A, 'What was stolen?');
  assert.equal(r.status, 200);
  assert.match(r.answer, /do not contain this information/i);
  assert.equal(r.citations.length, 0);
});

test('Q&A never cites documents from a different case', { skip: !FULL }, async () => {
  const r = await ask(B, 'What was stolen and when?');
  assert.match(r.answer, /bicycle/i);
  assert.ok(r.citations.every((c) => c.documentId === docB));
});
