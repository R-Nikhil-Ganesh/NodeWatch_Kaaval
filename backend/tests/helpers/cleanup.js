// Best-effort removal of the cases a test run created (and their evidence, documents,
// audit rows, outbox events and stored files), so runs don't pile up test data.
// Only touches the exact case ids passed in. Skipped quietly if the DB isn't reachable
// from the test process (e.g. testing a remote backend).
import 'dotenv/config';
import pg from 'pg';
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';

export async function cleanupCases(caseIds) {
  const ids = [...new Set((caseIds || []).filter(Boolean))];
  if (!ids.length || !process.env.DATABASE_URL) return;
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  try { await c.connect(); } catch { return; }
  try {
    const evIds = (await c.query('select evidence_id from evidence where case_id = any($1)', [ids])).rows.map((r) => r.evidence_id);
    const keys = new Set();
    for (const r of (await c.query('select file_url, thumbnail_url, lifting_video_url from evidence where case_id = any($1)', [ids])).rows)
      for (const u of [r.file_url, r.thumbnail_url, r.lifting_video_url]) if (u?.startsWith('minio://')) keys.add(u.slice(8));
    for (const r of (await c.query('select file_url from case_documents where case_id = any($1)', [ids])).rows)
      if (r.file_url?.startsWith('minio://')) keys.add(r.file_url.slice(8));

    await c.query('BEGIN');
    await c.query('update evidence set section63_cert_id = null where case_id = any($1)', [ids]);
    await c.query('delete from section63_certificates where case_id = any($1) or evidence_id = any($2)', [ids, evIds]);
    await c.query('delete from custody_transfers where case_id = any($1) or evidence_id = any($2)', [ids, evIds]);
    await c.query('delete from case_custody_transfers where case_id = any($1)', [ids]);
    await c.query('delete from case_merge_sources where case_id = any($1) or source_case_id = any($1)', [ids]);
    await c.query('delete from audit_logs where case_id = any($1) or evidence_id = any($2)', [ids, evIds]);
    await c.query('delete from blockchain_outbox where entity_id = any($1) or entity_id = any($2)', [evIds, ids]);
    await c.query('delete from cases where case_id = any($1)', [ids]);
    await c.query('COMMIT');

    const s3 = new S3Client({
      endpoint: process.env.MINIO_ENDPOINT || 'http://127.0.0.1:9000', region: 'us-east-1', forcePathStyle: true,
      credentials: { accessKeyId: process.env.MINIO_ROOT_USER, secretAccessKey: process.env.MINIO_ROOT_PASSWORD },
    });
    for (const Key of keys) {
      await s3.send(new DeleteObjectCommand({ Bucket: process.env.MINIO_BUCKET || 'evidence-vault', Key })).catch(() => {});
    }
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    console.warn('[test cleanup] skipped:', err.message);
  } finally {
    await c.end().catch(() => {});
  }
}
