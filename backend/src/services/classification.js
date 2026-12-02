// Single source of truth for explaining WHY evidence is PRIMARY or SECONDARY
// (BSA 2023 / Section 63). The rule itself lives where evidence is created:
// PRIMARY needs BOTH a source hash and a lifting video; anything else is SECONDARY
// and needs a Section 63 certificate before it can be approved for legal use.

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi']);

export const isAcceptableVideo = ({ mimetype, originalname } = {}) => {
  if ((mimetype || '').toLowerCase().startsWith('video/')) return true;
  const ext = (originalname || '').toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  return !!ext && VIDEO_EXTS.has(ext);
};

/** What the stored classification should be given the evidence we hold. */
export const resolveClassification = ({ sourceHash, liftingVideo, fallback = 'SECONDARY' }) =>
  (sourceHash && liftingVideo) ? 'PRIMARY' : fallback;

/**
 * Human-readable explanation, safe to show to any role.
 * `missing` lists the requirements that are not met, for the UI to render as rows.
 */
export function classificationReason({ classification, sourceHash, liftingVideoUrl, section63CertId } = {}) {
  const hasSourceHash = !!sourceHash;
  const hasLiftingVideo = !!liftingVideoUrl;
  const hasSection63 = !!section63CertId;
  const missing = [];
  if (!hasSourceHash) missing.push('SOURCE_HASH');
  if (!hasLiftingVideo) missing.push('LIFTING_VIDEO');

  const cls = classification === 'PRIMARY' ? 'PRIMARY' : 'SECONDARY';
  let summary;
  if (cls === 'PRIMARY') {
    summary = 'Primary: both a source hash and a lifting video are on record, so the file is treated as the original electronic record.';
  } else if (missing.length === 2) {
    summary = 'Secondary: there is no source hash and no lifting video on record. Primary evidence needs both.';
  } else if (missing[0] === 'LIFTING_VIDEO') {
    summary = 'Secondary: no lifting video is on record. Primary evidence needs both a source hash and an unbroken video of the file being lifted from the original device.';
  } else if (missing[0] === 'SOURCE_HASH') {
    summary = 'Secondary: no source hash is on record. Primary evidence needs both a source hash and a lifting video.';
  } else {
    summary = 'Secondary: this evidence was classified as secondary when it was recorded.';
  }
  if (cls === 'SECONDARY') {
    summary += hasSection63
      ? ' A Section 63 certificate has been issued, so it can still be approved for legal use.'
      : ' Until a Section 63 certificate is issued it cannot be approved for legal use.';
  }

  return { classification: cls, hasSourceHash, hasLiftingVideo, hasSection63, missing, summary };
}
