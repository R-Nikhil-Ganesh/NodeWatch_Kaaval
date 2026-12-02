// Integration tests for the AI document-intelligence API. Needs a running
// backend + Postgres + MinIO, but NOT Ollama or pgvector: every assertion holds
// whether the local model server is up or down (that graceful degradation is
// part of what is being tested).
//   API_BASE=http://127.0.0.1:4000 npm run test:ai
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { cleanupCases } from '../helpers/cleanup.js';

const API = process.env.API_BASE || 'http://127.0.0.1:4000';
const PASS = process.env.TEST_PASS || 'password123';
const uid = (p) => `${p}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

const createdCases = [];
let registrar;     // { token }
let prosecutor;    // LEGAL, not a Registrar
let caseId;
let documentId;
const marker = `zyxqwv${crypto.randomBytes(4).toString('hex')}`; // unique, searchable token

async function login(username) {
  const res = await fetch(`${API}/api/legal/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: PASS }),
  });
  assert.equal(res.status, 200, `login ${username} failed: ${await res.clone().text()}`);
  return res.json();
}
const authed = (u, extra = {}) => ({ Authorization: `Bearer ${u.token}`, ...extra });
const json = (u) => authed(u, { 'Content-Type': 'application/json' });

function uploadDoc(u, form) {
  return fetch(`${API}/api/legal/documents/upload`, { method: 'POST', headers: authed(u), body: form });
}

test.before(async () => {
  const health = await fetch(`${API}/health`).catch(() => null);
  assert.ok(health?.ok, `Backend not reachable at ${API}`);
  registrar = await login('legal5');
  prosecutor = await login('legal1');
  const police = await (await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'police1', password: PASS }),
  })).json();

  caseId = uid('CASE_AI');
  createdCases.push(caseId);
  const created = await fetch(`${API}/cases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ caseId, title: 'AI test case', location: 'Test', userId: police.user.user_id || police.user.id }),
  });
  assert.equal(created.status, 201, await created.clone().text());

  // A chargesheet onboards the case to the court domain (court_stage set), which
  // is what search and Q&A are scoped to.
  const form = new FormData();
  form.append('file', new Blob([`Witness statement. The accused carried a ${marker} near the market at night.`], { type: 'text/plain' }), 'statement.txt');
  form.append('caseId', caseId);
  form.append('title', 'AI test chargesheet');
  form.append('docTypeLabel', 'Chargesheet');
  const up = await uploadDoc(registrar, form);
  assert.equal(up.status, 201, await up.clone().text());
  documentId = (await up.json()).document_id;
});

test.after(() => cleanupCases(createdCases));

// ---------- auth ----------
test('AI endpoints reject unauthenticated callers', async () => {
  assert.equal((await fetch(`${API}/api/legal/ai/status`)).status, 401);
  const ask = await fetch(`${API}/api/legal/ai/ask`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ caseId, question: 'who?' }),
  });
  assert.equal(ask.status, 401);
  const put = await fetch(`${API}/api/legal/ai/documents/${documentId}/entities`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(put.status, 401);
});

test('GET /ai/status reports enabled/available flags', async () => {
  const res = await fetch(`${API}/api/legal/ai/status`, { headers: authed(prosecutor) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(typeof body.enabled, 'boolean');
  assert.equal(typeof body.available, 'boolean');
});

// ---------- upload is never blocked by AI ----------
test('filing a document succeeds and queues it for AI indexing', async () => {
  const res = await fetch(`${API}/api/legal/documents?caseId=${caseId}`);
  assert.equal(res.status, 200);
  const doc = (await res.json()).find((d) => d.document_id === documentId);
  assert.ok(doc, 'uploaded document is listed');
  // With AI switched off on the server nothing is queued, which is a valid state too.
  const { enabled } = await (await fetch(`${API}/api/legal/ai/status`, { headers: authed(prosecutor) })).json();
  const allowed = enabled ? ['PENDING', 'PROCESSING', 'DONE', 'FAILED'] : ['NONE'];
  assert.ok(allowed.includes(doc.ai_status), `ai_status was ${doc.ai_status} (AI enabled: ${enabled})`);
  assert.equal(doc.content_text, undefined, 'content_text must not leak in listings');
});

// ---------- ask validation & scoping ----------
test('POST /ai/ask validates input', async () => {
  const post = (body) => fetch(`${API}/api/legal/ai/ask`, { method: 'POST', headers: json(prosecutor), body: JSON.stringify(body) });
  assert.equal((await post({ question: 'who filed it?' })).status, 400);          // no caseId
  assert.equal((await post({ caseId, question: 'hi' })).status, 400);              // too short
  assert.equal((await post({ caseId, question: 'x'.repeat(501) })).status, 400);   // too long
  assert.equal((await post({ caseId: 'NO_SUCH_CASE', question: 'who filed it?' })).status, 404);
});

test('ask never returns a 500 when AI is down or pgvector is missing', async () => {
  const res = await fetch(`${API}/api/legal/ai/ask`, {
    method: 'POST', headers: json(prosecutor),
    body: JSON.stringify({ caseId, question: 'What did the accused carry?' }),
  });
  assert.ok([200, 503].includes(res.status), `unexpected ${res.status}: ${await res.clone().text()}`);
  const body = await res.json();
  if (res.status === 200) {
    assert.equal(typeof body.answer, 'string');
    assert.ok(Array.isArray(body.citations));
    for (const c of body.citations) assert.equal(typeof c.documentId, 'string');
  } else {
    assert.equal(typeof body.message, 'string');
  }
});

test('ask refuses cases that are not onboarded to court', async () => {
  const police = await (await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'police1', password: PASS }),
  })).json();
  const plainCase = uid('CASE_AI_NOCOURT');
  createdCases.push(plainCase);
  const c = await fetch(`${API}/cases`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ caseId: plainCase, title: 'Police-only case', location: 'Test', userId: police.user.user_id || police.user.id }),
  });
  assert.equal(c.status, 201);
  const res = await fetch(`${API}/api/legal/ai/ask`, {
    method: 'POST', headers: json(prosecutor),
    body: JSON.stringify({ caseId: plainCase, question: 'What is in this case?' }),
  });
  assert.equal(res.status, 404);
});

// ---------- search keeps working (hybrid falls back to full-text) ----------
test('legal search still finds a filed document by its body text', async () => {
  const res = await fetch(`${API}/api/legal/search?q=${marker}`, { headers: authed(prosecutor) });
  assert.equal(res.status, 200);
  const rows = await res.json();
  assert.ok(Array.isArray(rows));
  const hit = rows.find((r) => r.entityType === 'document' && r.id === documentId);
  assert.ok(hit, 'document body text is searchable');
  assert.ok(!('dist' in hit), 'internal vector distance is not exposed');
});

test('legal search ignores too-short queries and requires auth', async () => {
  assert.deepEqual(await (await fetch(`${API}/api/legal/search?q=a`, { headers: authed(prosecutor) })).json(), []);
  assert.equal((await fetch(`${API}/api/legal/search?q=${marker}`)).status, 401);
});

// ---------- entity confirmation ----------
test('only a Registrar can confirm AI-suggested details', async () => {
  const res = await fetch(`${API}/api/legal/ai/documents/${documentId}/entities`, {
    method: 'PUT', headers: json(prosecutor),
    body: JSON.stringify({ entities: { persons: ['X'] } }),
  });
  assert.equal(res.status, 403);
});

test('Registrar confirmation validates input, sanitises entities and records who confirmed', async () => {
  const put = (id, body) => fetch(`${API}/api/legal/ai/documents/${id}/entities`, {
    method: 'PUT', headers: json(registrar), body: JSON.stringify(body),
  });
  assert.equal((await put(documentId, {})).status, 400);
  assert.equal((await put(crypto.randomUUID(), { entities: { persons: ['A'] } })).status, 404);

  const res = await put(documentId, {
    entities: { persons: ['  Ramesh  ', 'Ramesh', ''], sections: ['BNS 103'], bogusKey: ['x'] },
  });
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.status, 'CONFIRMED');
  assert.deepEqual(body.entities.persons, ['Ramesh']);
  assert.deepEqual(body.entities.sections, ['BNS 103']);
  assert.equal(body.entities.bogusKey, undefined);
  assert.ok(body.confirmedBy && body.confirmedAt);

  // and it is visible on the document listing the UI uses
  const list = await (await fetch(`${API}/api/legal/documents?caseId=${caseId}`)).json();
  const doc = list.find((d) => d.document_id === documentId);
  assert.equal(doc.ai_entities.status, 'CONFIRMED');
});

// ---------- audit trail ----------
test('AI actions leave audit records', async () => {
  const res = await fetch(`${API}/api/legal/audit/logs?caseId=${caseId}`);
  assert.equal(res.status, 200);
  const logs = await res.json();
  const actions = logs.map((l) => l.action);
  assert.ok(actions.includes('AI_CONFIRM'), `actions: ${actions.join(',')}`);
});
