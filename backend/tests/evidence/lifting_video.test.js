// API tests for "Forensics attaches a lifting video" and the classification explanation.
// Needs a running backend + Postgres + MinIO:   npm run test:evidence
// Env: API_BASE (default http://127.0.0.1:4000), TEST_PASS.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { cleanupCases } from '../helpers/cleanup.js';

const API = process.env.API_BASE || 'http://127.0.0.1:4000';
const PASS = process.env.TEST_PASS || 'password123';
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const stamp = `${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
const caseIds = [];

let forensics, police, legal, caseId;

const login = async (username) => {
  const r = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: PASS }),
  });
  assert.equal(r.status, 200, `login ${username}: ${await r.clone().text()}`);
  return r.json();
};
const bearer = (u) => ({ Authorization: `Bearer ${u.token}` });

async function newEvidence() {
  const f = new FormData();
  f.append('file', new Blob([crypto.randomBytes(64)], { type: 'image/jpeg' }), 'photo.jpg');
  f.append('caseId', caseId); f.append('type', 'IMAGE'); f.append('location', 'Test');
  f.append('actorId', police.user.user_id || police.user.id); f.append('actorRole', 'POLICE');
  const r = await fetch(`${API}/api/evidence/upload`, { method: 'POST', body: f });
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json()).evidence_id;
}
const videoForm = (bytes, { name = 'lift.mp4', type = 'video/mp4' } = {}) => {
  const f = new FormData();
  f.append('liftingVideo', new Blob([bytes], { type }), name);
  return f;
};
const attach = (id, user, form) =>
  fetch(`${API}/api/evidence/${id}/lifting-video`, { method: 'POST', headers: user ? bearer(user) : {}, body: form });
const fetchOne = async (id) =>
  (await (await fetch(`${API}/api/evidence?caseId=${caseId}`)).json()).find((e) => e.evidence_id === id);

test.before(async () => {
  assert.ok((await fetch(`${API}/health`).catch(() => null))?.ok, `Backend not reachable at ${API}`);
  forensics = await login('forensic1');
  police = await login('police1');
  legal = await login('legal1');
  caseId = `CASE_LIFT_${stamp}`;
  caseIds.push(caseId);
  const c = await fetch(`${API}/cases`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ caseId, title: 'Lifting video test', location: 'T', userId: police.user.user_id || police.user.id }),
  });
  assert.equal(c.status, 201, await c.clone().text());
});
test.after(() => cleanupCases(caseIds));

test('new evidence is SECONDARY and the API explains why (no lifting video)', async () => {
  const id = await newEvidence();
  const ev = await fetchOne(id);
  assert.equal(ev.classification, 'SECONDARY');
  assert.equal(ev.classificationReason.classification, 'SECONDARY');
  assert.deepEqual(ev.classificationReason.missing, ['LIFTING_VIDEO']);
  assert.match(ev.classificationReason.summary, /no lifting video/i);
  assert.equal(ev.liftingVideoUri, null);
});

test('attaching a lifting video requires a login', async () => {
  const id = await newEvidence();
  assert.equal((await attach(id, null, videoForm(Buffer.from('v')))).status, 401);
});

test('only Forensics can attach it; Police and Legal are refused and nothing changes', async () => {
  const id = await newEvidence();
  assert.equal((await attach(id, police, videoForm(Buffer.from('v')))).status, 403);
  assert.equal((await attach(id, legal, videoForm(Buffer.from('v')))).status, 403);
  const ev = await fetchOne(id);
  assert.equal(ev.classification, 'SECONDARY');
  assert.equal(ev.lifting_video_url, null);
});

test('rejects a missing file, a non-video file, and unknown evidence', async () => {
  const id = await newEvidence();
  assert.equal((await attach(id, forensics, new FormData())).status, 400);
  assert.equal((await attach(id, forensics, videoForm(Buffer.from('hello'), { name: 'notes.txt', type: 'text/plain' }))).status, 400);
  assert.equal((await attach('EV-DOES-NOT-EXIST', forensics, videoForm(Buffer.from('v')))).status, 404);
  assert.equal((await fetchOne(id)).classification, 'SECONDARY');
});

test('Forensics attaches a video: evidence becomes PRIMARY, hash recorded, audited', async () => {
  const id = await newEvidence();
  const bytes = crypto.randomBytes(2048);
  const res = await attach(id, forensics, videoForm(bytes));
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.classification, 'PRIMARY');
  assert.equal(body.lifting_video_hash, sha256(bytes));
  assert.equal(body.classificationReason.classification, 'PRIMARY');
  assert.deepEqual(body.classificationReason.missing, []);
  assert.ok(body.liftingVideoUri);

  const ev = await fetchOne(id);
  assert.equal(ev.classification, 'PRIMARY');
  assert.match(ev.classificationReason.summary, /^Primary:/);
  assert.ok(ev.liftingVideoUri);

  const logs = await (await fetch(`${API}/api/legal/audit/logs?caseId=${caseId}`)).json();
  const entry = logs.find((l) => l.action === 'ADD_LIFTING_VIDEO' && l.evidence_id === id);
  assert.ok(entry, 'audit entry exists');
  assert.equal(entry.user_role, 'FORENSICS');
  assert.equal(entry.detail_hash, sha256(bytes));
  assert.match(entry.detail_title, /SECONDARY -> PRIMARY/);
});

test('a second video cannot replace the first', async () => {
  const id = await newEvidence();
  const first = crypto.randomBytes(256);
  assert.equal((await attach(id, forensics, videoForm(first))).status, 200);
  assert.equal((await attach(id, forensics, videoForm(crypto.randomBytes(256)))).status, 409);
  assert.equal((await fetchOne(id)).lifting_video_hash, sha256(first));
});

test('two simultaneous attachments: exactly one wins and the record matches the winner', async () => {
  const id = await newEvidence();
  const a = crypto.randomBytes(512);
  const b = crypto.randomBytes(512);
  const [ra, rb] = await Promise.all([attach(id, forensics, videoForm(a)), attach(id, forensics, videoForm(b))]);
  assert.deepEqual([ra.status, rb.status].sort(), [200, 409]);
  const winner = ra.status === 200 ? a : b;
  assert.equal((await fetchOne(id)).lifting_video_hash, sha256(winner));
});

test('compromised evidence cannot be reclassified', async () => {
  const id = await newEvidence();
  const flag = await fetch(`${API}/api/forensics/flag`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ evidenceId: id, reason: 'test', detectedHash: 'deadbeef', actorId: forensics.user.user_id || forensics.user.id, actorRole: 'FORENSICS' }),
  });
  assert.ok(flag.ok, await flag.clone().text());
  assert.equal((await attach(id, forensics, videoForm(Buffer.from('v')))).status, 409);
  assert.equal((await fetchOne(id)).classification, 'SECONDARY');
});

test('the legal portal evidence list carries the same explanation', async () => {
  const id = await newEvidence();
  const rows = await (await fetch(`${API}/api/legal/evidence?caseId=${caseId}`)).json();
  const ev = rows.find((e) => e.evidence_id === id);
  assert.match(ev.classificationReason.summary, /no lifting video/i);
});
