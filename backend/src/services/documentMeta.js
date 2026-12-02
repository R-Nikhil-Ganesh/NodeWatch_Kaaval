// Small pure helpers for the file-size / format shown next to a filed document.

/** Whole KB for display. Any non-empty file is at least 1 KB (it used to round tiny files to "0 KB"). */
export const kbFromBytes = (bytes) => {
  const n = Number(bytes);
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.ceil(n / 1024)) : 0;
};

/** "PDF", "DOCX", ... from a storage key or file name; null if there is no extension. */
export const formatFromKey = (key) => {
  const ext = (key || '').toString().toLowerCase().match(/\.([a-z0-9]{1,10})$/)?.[1];
  return ext ? ext.toUpperCase() : null;
};

/** Does this record still need its size/format read from the stored file? */
export const needsFileMeta = (doc) =>
  !!doc?.file_url && doc.file_url.startsWith('minio://') &&
  (doc.file_size_kb == null || doc.file_size_kb === 0 || !doc.file_format);
