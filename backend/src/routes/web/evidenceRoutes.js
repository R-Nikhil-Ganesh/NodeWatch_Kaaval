import express from 'express';
import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import { query, getClient } from '../../db/index.js';
import { storageService } from '../../services/storageService.js';
import { auditService } from '../../services/auditService.js';
import { hashingService } from '../../services/hashingService.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { classificationReason, isAcceptableVideo, resolveClassification } from '../../services/classification.js';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

const VALID_EVIDENCE_TYPES = new Set(['IMAGE', 'VIDEO', 'AUDIO', 'PDF', 'WORD', 'PHYSICAL', 'DISK_IMAGE']);

router.get('/', async (req, res) => {
  try {
    const { caseId } = req.query;
    const caseFilter = caseId ? 'AND e.case_id = $1' : '';
    const params = caseId ? [caseId] : [];

    const { rows } = await query(
      `SELECT e.*,
              e.evidence_id AS "evidenceId",
              e.case_id AS "caseId",
              e.file_name AS "fileName",
              e.file_hash AS "fileHash",
              e.source_hash AS "sourceHash",
              e.integrity_status AS "integrityStatus",
              e.approved_for_legal AS "approvedForLegal",
              e.on_chain_status AS "onChainStatus",
              e.blockchain_tx_id AS "blockchainTxId",
              ev.is_restricted, ev.allowed_roles, ev.allowed_designations, ev.allowed_user_ids,
              u.name AS uploaded_by_name,
              u.designation AS uploaded_by_designation,
              c.name AS custodian_display_name,
              s.certificate_ref AS "section63Certificate"
       FROM evidence e
       LEFT JOIN evidence_visibility ev ON e.evidence_id = ev.evidence_id
       LEFT JOIN users u ON e.uploaded_by = u.user_id
       LEFT JOIN users c ON e.current_custodian_id = c.user_id
       LEFT JOIN section63_certificates s ON e.section63_cert_id = s.certificate_id
       WHERE e.is_deleted = FALSE ${caseFilter}
       ORDER BY e.created_at DESC`,
      params
    );

    // Attach pre-signed URLs
    const formatted = await Promise.all(
      rows.map(async (ev) => {
        let presignedUrl = ev.file_url;
        if (ev.file_url && ev.file_url.startsWith('minio://')) {
          const key = ev.file_url.replace('minio://', '');
          presignedUrl = await storageService.getPresignedUrl(key).catch(() => ev.file_url);
        }
        const liftingVideoUri = ev.lifting_video_url?.startsWith('minio://')
          ? await storageService.getPresignedUrl(ev.lifting_video_url.replace('minio://', '')).catch(() => null)
          : null;
        return {
          ...ev,
          uri: presignedUrl,
          liftingVideoUri,
          classificationReason: classificationReason({
            classification: ev.classification,
            sourceHash: ev.source_hash,
            liftingVideoUrl: ev.lifting_video_url,
            section63CertId: ev.section63_cert_id,
          }),
          visibility: {
            isRestricted: ev.is_restricted || false,
            allowedRoles: ev.allowed_roles || [],
            allowedDesignations: ev.allowed_designations || [],
            allowedUserIds: ev.allowed_user_ids || [],
          },
        };
      })
    );

    res.json(formatted);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

router.post('/', async (req, res) => {
  try {
    const {
      evidenceId, caseId, name, type, fileName, mimeType, fileSizeBytes, fileUrl,
      uploadedBy, role, location, timestamp, fileHash, metadataHash,
      custodian, currentCustodianName, ownerMsp, transferTargetMsp,
      integrityStatus, lastVerifiedAt, approvedForLegal, section63CertId,
      notes, linkedEvidenceIds, classification, riskLevel,
      sourceHash, liftingVideo, liftingVideoHash, visibility,
      blockchainTxId, onChainStatus,
      actorId, actorRole,
    } = req.body || {};

    const id = evidenceId || `EV-${Date.now().toString(36).toUpperCase()}`;
    const resolvedClass = (sourceHash && (liftingVideo || liftingVideoHash)) ? 'PRIMARY' : (classification || 'SECONDARY');
    const resolvedRisk = (riskLevel || 'LOW').toUpperCase();
    const resolvedType = (type || 'IMAGE').toUpperCase();

    const computedMetaHash = metadataHash || hashingService.hashMetadata({
      caseId,
      evidenceId: id,
      name: name || fileName || id,
      type: resolvedType,
      location: location || 'Crime Scene',
      submittedBy: uploadedBy || actorId || 'Unknown',
      fileHash: fileHash || '',
      sourceHash: sourceHash || fileHash || '',
    });

    const dbClient = await getClient();
    try {
      await dbClient.query('BEGIN');

      let custodianName = currentCustodianName;
      if (!custodianName && (uploadedBy || actorId)) {
        const userRes = await dbClient.query('SELECT name FROM users WHERE user_id = $1', [uploadedBy || actorId]);
        if (userRes.rows.length > 0) {
          custodianName = userRes.rows[0].name;
        }
      }

      const { rows } = await dbClient.query(
        `INSERT INTO evidence
           (evidence_id, case_id, name, file_name, type, mime_type, file_size_bytes, file_url,
            file_hash, metadata_hash, source_hash, lifting_video_url, lifting_video_hash,
            classification, risk_level, integrity_status, last_verified_at, approved_for_legal,
            section63_cert_id, notes, uploaded_by, current_custodian_id, current_custodian_name,
            owner_msp, transfer_target_msp, collected_location, collected_timestamp,
            linked_evidence_ids, blockchain_tx_id, on_chain_status, version, is_deleted,
            created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,NOW(),NOW())
         RETURNING *`,
        [
          id,
          caseId,
          name || fileName || id,
          fileName || id,
          resolvedType,
          mimeType || null,
          fileSizeBytes ? parseInt(fileSizeBytes, 10) : null,
          fileUrl || '',
          fileHash || '',
          computedMetaHash,
          sourceHash || fileHash || null,
          liftingVideo || null,
          liftingVideoHash || null,
          resolvedClass,
          resolvedRisk,
          integrityStatus || 'NOT_CHECKED',
          lastVerifiedAt ? new Date(lastVerifiedAt) : null,
          approvedForLegal === true,
          section63CertId || null,
          notes || null,
          uploadedBy || actorId || null,
          custodian || uploadedBy || actorId || null,
          custodianName || null,
          ownerMsp || 'PoliceMSP',
          transferTargetMsp || null,
          location || 'Crime Scene',
          timestamp ? new Date(timestamp) : new Date(),
          JSON.stringify(linkedEvidenceIds || []),
          blockchainTxId || null,
          onChainStatus || 'BLOCKCHAIN_PENDING',
          1,
          false,
        ]
      );

      const v = visibility || {};
      await dbClient.query(
        `INSERT INTO evidence_visibility
           (evidence_id, is_restricted, allowed_roles, allowed_designations, allowed_user_ids)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (evidence_id) DO UPDATE SET
           is_restricted = EXCLUDED.is_restricted,
           allowed_roles = EXCLUDED.allowed_roles,
           allowed_designations = EXCLUDED.allowed_designations,
           allowed_user_ids = EXCLUDED.allowed_user_ids,
           updated_at = NOW()`,
        [
          id,
          v.isRestricted || false,
          JSON.stringify(v.allowedRoles || []),
          JSON.stringify(v.allowedDesignations || []),
          JSON.stringify(v.allowedUserIds || []),
        ]
      );

      // Enqueue to Blockchain Outbox (matching Fabric CreateEvidence smart contract)
      await dbClient.query(
        `INSERT INTO blockchain_outbox
           (event_type, entity_id, case_id, payload, status)
         VALUES ($1, $2, $3, $4, 'PENDING')`,
        [
          'CREATE_EVIDENCE',
          id,
          caseId,
          JSON.stringify({
            evidenceId: id,
            caseId,
            sourceHash: sourceHash || fileHash || '',
            serverHash: fileHash || '',
            metadataHash: computedMetaHash,
            riskLevel: resolvedRisk,
            actorId: actorId || uploadedBy || 'SYSTEM',
            actorRole: actorRole || role || 'POLICE',
          }),
        ]
      );

      // Register the item for forensic-lab tracking so it actually shows up
      // on the Forensics screen — nothing else in the upload path creates
      // this row, so without it every newly uploaded item was invisible
      // there (only the original seed data ever had one).
      await dbClient.query(
        `INSERT INTO forensic_records (record_id, evidence_id, case_id, examination_status)
         VALUES ($1, $2, $3, 'Pending Submission')
         ON CONFLICT (evidence_id) DO NOTHING`,
        [`FR-${id}`, id, caseId]
      );

      await dbClient.query('COMMIT');

      await auditService.log({
        caseId,
        evidenceId: id,
        userId: actorId || uploadedBy,
        userRole: actorRole || role,
        action: 'UPLOAD',
        source: 'WEB',
        details: { fileName, fileType: resolvedType, hash: fileHash, location, metadataHash: computedMetaHash, classification: resolvedClass, riskLevel: resolvedRisk },
      });

      res.status(201).json({
        ...rows[0],
        evidenceId: rows[0].evidence_id,
        caseId: rows[0].case_id,
        visibility: v,
      });
    } catch (e) {
      await dbClient.query('ROLLBACK');
      throw e;
    } finally {
      dbClient.release();
    }
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// Real file upload — actually persists the evidence bytes to MinIO.
//
// The JSON POST '/' above trusts a client-supplied `fileUrl` string and never
// touches storage, which is how the web upload flows ended up writing
// browser-only `blob:` URLs (or nothing) instead of a durable file. This
// endpoint computes the hash server-side from the real bytes and uploads them,
// mirroring the pattern already used by the mobile upload route.
// ---------------------------------------------------------------------------
router.post('/upload', upload.fields([{ name: 'file', maxCount: 1 }, { name: 'liftingVideo', maxCount: 1 }]), async (req, res) => {
  try {
    const file = req.files?.file?.[0];
    if (!file) return res.status(400).json({ message: 'A file is required' });

    const {
      caseId, name, type, location, notes, classification, riskLevel,
      sourceHash, linkedEvidenceIds, timestamp, actorId, actorRole, visibility,
    } = req.body || {};
    const parsedVisibility = visibility ? JSON.parse(visibility) : {};

    if (!caseId) return res.status(400).json({ message: 'caseId is required' });
    const { rows: caseRows } = await query(`SELECT case_id FROM cases WHERE case_id = $1 AND is_deleted = FALSE`, [caseId]);
    if (!caseRows.length) return res.status(404).json({ message: 'Case not found' });

    const resolvedType = (type || 'IMAGE').toUpperCase();
    if (!VALID_EVIDENCE_TYPES.has(resolvedType)) {
      return res.status(400).json({ message: `Invalid evidence type "${type}" — must be one of ${[...VALID_EVIDENCE_TYPES].join(', ')}` });
    }

    const evidenceId = `EV-${Date.now().toString(36).toUpperCase()}`;
    const ext = path.extname(file.originalname) || '';
    const objectKey = `cases/${caseId}/${evidenceId}${ext}`;
    const serverFileHash = hashingService.computeBufferHash(file.buffer);

    let liftingVideoUrl = null;
    let liftingVideoHash = null;
    const liftingVideoFile = req.files?.liftingVideo?.[0];
    if (liftingVideoFile) {
      const videoExt = path.extname(liftingVideoFile.originalname) || '.mp4';
      const videoKey = `cases/${caseId}/${evidenceId}_lifting${videoExt}`;
      await storageService.uploadFile({ key: videoKey, buffer: liftingVideoFile.buffer, mimeType: liftingVideoFile.mimetype });
      liftingVideoUrl = `minio://${videoKey}`;
      liftingVideoHash = hashingService.computeBufferHash(liftingVideoFile.buffer);
    }

    await storageService.uploadFile({
      key: objectKey,
      buffer: file.buffer,
      mimeType: file.mimetype,
      metadata: { caseId, evidenceId },
    });

    const resolvedClass = (sourceHash && liftingVideoFile) ? 'PRIMARY' : (classification || 'SECONDARY');
    const resolvedRisk = (riskLevel || 'LOW').toUpperCase();
    const computedMetaHash = hashingService.hashMetadata({
      caseId, evidenceId, name: name || file.originalname, type: resolvedType,
      location: location || 'Crime Scene', submittedBy: actorId || 'Unknown',
      fileHash: serverFileHash, sourceHash: sourceHash || serverFileHash,
    });

    const dbClient = await getClient();
    let savedRow;
    try {
      await dbClient.query('BEGIN');

      let custodianName = null;
      if (actorId) {
        const uRes = await dbClient.query('SELECT name FROM users WHERE user_id = $1', [actorId]);
        if (uRes.rows.length) custodianName = uRes.rows[0].name;
      }

      const { rows } = await dbClient.query(
        `INSERT INTO evidence
           (evidence_id, case_id, name, file_name, type, mime_type, file_size_bytes, file_url,
            file_hash, metadata_hash, source_hash, lifting_video_url, lifting_video_hash,
            classification, risk_level, integrity_status, notes,
            uploaded_by, current_custodian_id, current_custodian_name, owner_msp,
            collected_location, collected_timestamp, linked_evidence_ids,
            on_chain_status, version, is_deleted, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'UNVERIFIED',$16,
                 $17,$17,$18,'PoliceMSP',$19,$20,$21,'BLOCKCHAIN_PENDING',1,FALSE,NOW(),NOW())
         RETURNING *`,
        [
          evidenceId, caseId, name || file.originalname, file.originalname, resolvedType,
          file.mimetype, file.size, `minio://${objectKey}`,
          serverFileHash, computedMetaHash, sourceHash || serverFileHash, liftingVideoUrl, liftingVideoHash,
          resolvedClass, resolvedRisk, notes || null,
          actorId || null, custodianName,
          location || 'Crime Scene', timestamp ? new Date(timestamp) : new Date(),
          JSON.stringify(linkedEvidenceIds ? JSON.parse(linkedEvidenceIds) : []),
        ]
      );
      savedRow = rows[0];

      await dbClient.query(
        `INSERT INTO evidence_visibility
           (evidence_id, is_restricted, allowed_roles, allowed_designations, allowed_user_ids)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (evidence_id) DO UPDATE SET
           is_restricted = EXCLUDED.is_restricted,
           allowed_roles = EXCLUDED.allowed_roles,
           allowed_designations = EXCLUDED.allowed_designations,
           allowed_user_ids = EXCLUDED.allowed_user_ids,
           updated_at = NOW()`,
        [
          evidenceId,
          parsedVisibility.isRestricted || false,
          JSON.stringify(parsedVisibility.allowedRoles || []),
          JSON.stringify(parsedVisibility.allowedDesignations || []),
          JSON.stringify(parsedVisibility.allowedUserIds || []),
        ]
      );

      await dbClient.query(
        `INSERT INTO blockchain_outbox (event_type, entity_id, case_id, payload, status)
         VALUES ($1,$2,$3,$4,'PENDING')`,
        [
          'CREATE_EVIDENCE', evidenceId, caseId,
          JSON.stringify({
            evidenceId, caseId, sourceHash: sourceHash || serverFileHash, serverHash: serverFileHash,
            metadataHash: computedMetaHash, riskLevel: resolvedRisk,
            actorId: actorId || 'SYSTEM', actorRole: actorRole || 'POLICE',
          }),
        ]
      );

      await dbClient.query('COMMIT');
    } catch (e) {
      await dbClient.query('ROLLBACK');
      await storageService.deleteFile(objectKey).catch(() => {});
      if (liftingVideoUrl) await storageService.deleteFile(liftingVideoUrl.replace('minio://', '')).catch(() => {});
      throw e;
    } finally {
      dbClient.release();
    }

    await auditService.log({
      caseId, evidenceId, userId: actorId, userRole: actorRole,
      action: 'UPLOAD', source: 'WEB',
      details: { fileName: file.originalname, fileType: resolvedType, hash: serverFileHash, location, metadataHash: computedMetaHash },
    });

    const presignedUrl = await storageService.getPresignedUrl(objectKey).catch(() => null);
    res.status(201).json({
      ...savedRow,
      evidenceId: savedRow.evidence_id,
      caseId: savedRow.case_id,
      uri: presignedUrl || `minio://${objectKey}`,
    });
  } catch (err) {
    console.error('[WebEvidenceUpload Error]', err);
    res.status(500).json({ message: err.message || 'Server error' });
  }
});

// POST /api/web/evidence/:id/lifting-video — a Forensics officer attaches the
// lifting video to evidence that was filed without one. With a source hash on
// record that makes the evidence PRIMARY. The role is read from the JWT (not the
// request body), an existing video is never replaced, and the change is audited.
router.post('/:id/lifting-video', requireAuth, requireRole('FORENSICS'), upload.single('liftingVideo'), async (req, res) => {
  let videoKey = null;
  try {
    const { id } = req.params;
    const video = req.file;
    if (!video) return res.status(400).json({ message: 'A lifting video file is required' });
    if (!isAcceptableVideo(video)) {
      return res.status(400).json({ message: 'The lifting video must be a video file (mp4, mov, webm, mkv or avi)' });
    }

    const { rows: found } = await query(
      `SELECT * FROM evidence WHERE evidence_id = $1 AND is_deleted = FALSE`, [id]
    );
    if (!found.length) return res.status(404).json({ message: 'Evidence not found' });
    const ev = found[0];
    if (ev.lifting_video_url) {
      return res.status(409).json({ message: 'This evidence already has a lifting video; it cannot be replaced' });
    }
    if (ev.integrity_status === 'COMPROMISED') {
      return res.status(409).json({ message: 'Compromised evidence cannot be reclassified' });
    }

    const ext = path.extname(video.originalname) || '.mp4';
    // Unique per attempt so a losing concurrent request can only ever delete its own object.
    videoKey = `cases/${ev.case_id}/${id}_lifting_${crypto.randomBytes(4).toString('hex')}${ext}`;
    const videoHash = hashingService.computeBufferHash(video.buffer);
    await storageService.uploadFile({ key: videoKey, buffer: video.buffer, mimeType: video.mimetype, metadata: { caseId: ev.case_id, evidenceId: id } });

    const newClass = resolveClassification({ sourceHash: ev.source_hash, liftingVideo: true, fallback: ev.classification });
    // "AND lifting_video_url IS NULL" makes two simultaneous attachments safe: only one wins.
    const { rows } = await query(
      `UPDATE evidence SET lifting_video_url = $2, lifting_video_hash = $3, classification = $4::evidence_classification,
              updated_at = NOW(), version = version + 1
       WHERE evidence_id = $1 AND lifting_video_url IS NULL
       RETURNING *`,
      [id, `minio://${videoKey}`, videoHash, newClass]
    );
    if (!rows.length) {
      await storageService.deleteFile(videoKey).catch(() => {});
      return res.status(409).json({ message: 'This evidence already has a lifting video; it cannot be replaced' });
    }
    const saved = rows[0];

    await auditService.log({
      caseId: saved.case_id, evidenceId: id, userId: req.auth.userId, userRole: req.auth.role,
      action: 'ADD_LIFTING_VIDEO', source: 'WEB',
      details: {
        fileName: video.originalname, fileType: 'VIDEO', hash: videoHash,
        title: `Classification ${ev.classification} -> ${saved.classification}`,
      },
    });

    res.json({
      ...saved,
      evidenceId: saved.evidence_id,
      caseId: saved.case_id,
      liftingVideoUri: await storageService.getPresignedUrl(videoKey).catch(() => null),
      classificationReason: classificationReason({
        classification: saved.classification, sourceHash: saved.source_hash,
        liftingVideoUrl: saved.lifting_video_url, section63CertId: saved.section63_cert_id,
      }),
    });
  } catch (err) {
    if (videoKey) await storageService.deleteFile(videoKey).catch(() => {});
    console.error('[Lifting Video Error]', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// Presigned URLs handed out by GET '/' go stale (15 min default) if the list
// was fetched a while before the user actually opens the viewer. This mints
// a fresh one on demand right before the file is displayed.
router.get('/:id/file-url', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT file_url FROM evidence WHERE evidence_id = $1 AND is_deleted = FALSE`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ message: 'Evidence not found' });

    const fileUrl = rows[0].file_url || '';
    if (!fileUrl.startsWith('minio://')) {
      return res.json({ uri: fileUrl || null });
    }
    const key = fileUrl.replace('minio://', '');
    const uri = await storageService.getPresignedUrl(key);
    res.json({ uri });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/:id/visibility', async (req, res) => {
  try {
    const { id } = req.params;
    const { visibility, actorId, actorRole } = req.body || {};

    const { rows } = await query(
      `INSERT INTO evidence_visibility
         (evidence_id, is_restricted, allowed_roles, allowed_designations, allowed_user_ids, updated_at)
       VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (evidence_id) DO UPDATE SET
         is_restricted = EXCLUDED.is_restricted,
         allowed_roles = EXCLUDED.allowed_roles,
         allowed_designations = EXCLUDED.allowed_designations,
         allowed_user_ids = EXCLUDED.allowed_user_ids,
         updated_at = NOW()
       RETURNING *`,
      [
        id,
        visibility?.isRestricted || false,
        JSON.stringify(visibility?.allowedRoles || []),
        JSON.stringify(visibility?.allowedDesignations || []),
        JSON.stringify(visibility?.allowedUserIds || []),
      ]
    );

    const { rows: ev } = await query(`SELECT case_id FROM evidence WHERE evidence_id = $1`, [id]);
    await auditService.log({
      caseId: ev[0]?.case_id,
      evidenceId: id,
      userId: actorId,
      userRole: actorRole,
      action: 'VISIBILITY_UPDATE',
      source: 'WEB',
      details: { title: visibility?.isRestricted ? 'Restricted' : 'Public' },
    });

    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

router.patch('/:id/approve', async (req, res) => {
  try {
    const { id } = req.params;
    const { actorId, actorRole } = req.body || {};
    const { rows: existing } = await query(
      `SELECT e.*, s.certificate_id FROM evidence e
       LEFT JOIN section63_certificates s ON e.section63_cert_id = s.certificate_id
       WHERE e.evidence_id = $1`,
      [id]
    );
    if (!existing.length) return res.status(404).json({ message: 'Evidence not found' });

    const ev = existing[0];
    const canApprove = ev.classification === 'PRIMARY' || ev.section63_cert_id != null;
    if (!canApprove) {
      return res.status(400).json({ message: 'Cannot approve Secondary evidence without a Section 63 Certificate.' });
    }

    const { rows } = await query(
      `UPDATE evidence SET approved_for_legal = TRUE, updated_at = NOW() WHERE evidence_id = $1 RETURNING *`,
      [id]
    );

    await auditService.log({
      caseId: ev.case_id,
      evidenceId: id,
      userId: actorId,
      userRole: actorRole,
      action: 'APPROVE',
      source: 'WEB',
    });

    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
});

export default router;
