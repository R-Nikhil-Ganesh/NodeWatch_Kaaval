// Unit tests for the PRIMARY/SECONDARY explanation logic (no backend needed):  npm run test:evidence:unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { classificationReason, isAcceptableVideo, resolveClassification } from '../../src/services/classification.js';

test('resolveClassification: PRIMARY only with source hash AND lifting video', () => {
  assert.equal(resolveClassification({ sourceHash: 'abc', liftingVideo: true }), 'PRIMARY');
  assert.equal(resolveClassification({ sourceHash: 'abc', liftingVideo: false }), 'SECONDARY');
  assert.equal(resolveClassification({ sourceHash: '', liftingVideo: true }), 'SECONDARY');
  assert.equal(resolveClassification({ sourceHash: null, liftingVideo: null }), 'SECONDARY');
});

test('resolveClassification: keeps the existing class when requirements are not met', () => {
  assert.equal(resolveClassification({ sourceHash: null, liftingVideo: true, fallback: 'PRIMARY' }), 'PRIMARY');
});

test('reason: secondary because the lifting video is missing', () => {
  const r = classificationReason({ classification: 'SECONDARY', sourceHash: 'h', liftingVideoUrl: null });
  assert.deepEqual(r.missing, ['LIFTING_VIDEO']);
  assert.equal(r.hasSourceHash, true);
  assert.equal(r.hasLiftingVideo, false);
  assert.match(r.summary, /no lifting video/i);
  assert.match(r.summary, /Section 63 certificate is issued/i);
});

test('reason: secondary because the source hash is missing, or both', () => {
  assert.deepEqual(classificationReason({ classification: 'SECONDARY', sourceHash: null, liftingVideoUrl: 'minio://x' }).missing, ['SOURCE_HASH']);
  const both = classificationReason({ classification: 'SECONDARY' });
  assert.deepEqual(both.missing, ['SOURCE_HASH', 'LIFTING_VIDEO']);
  assert.match(both.summary, /no source hash and no lifting video/i);
});

test('reason: a Section 63 certificate is acknowledged', () => {
  const r = classificationReason({ classification: 'SECONDARY', sourceHash: 'h', section63CertId: 'cert-1' });
  assert.equal(r.hasSection63, true);
  assert.match(r.summary, /certificate has been issued/i);
});

test('reason: primary has nothing missing and no certificate advice', () => {
  const r = classificationReason({ classification: 'PRIMARY', sourceHash: 'h', liftingVideoUrl: 'minio://v' });
  assert.deepEqual(r.missing, []);
  assert.equal(r.classification, 'PRIMARY');
  assert.match(r.summary, /^Primary:/);
  assert.doesNotMatch(r.summary, /Section 63/);
});

test('reason: unknown classification values are treated as secondary', () => {
  assert.equal(classificationReason({ classification: 'weird' }).classification, 'SECONDARY');
  assert.equal(classificationReason().classification, 'SECONDARY');
});

test('isAcceptableVideo: by mime type or extension, not arbitrary files', () => {
  assert.equal(isAcceptableVideo({ mimetype: 'video/mp4', originalname: 'a.bin' }), true);
  assert.equal(isAcceptableVideo({ mimetype: 'application/octet-stream', originalname: 'lift.MOV' }), true);
  assert.equal(isAcceptableVideo({ mimetype: 'video/x-matroska', originalname: 'x' }), true);
  assert.equal(isAcceptableVideo({ mimetype: 'text/plain', originalname: 'notes.txt' }), false);
  assert.equal(isAcceptableVideo({ mimetype: 'image/png', originalname: 'p.png' }), false);
  assert.equal(isAcceptableVideo({}), false);
  assert.equal(isAcceptableVideo(), false);
});
