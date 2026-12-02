import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';
import { config } from '../config/index.js';
import { llmClient } from './llmClient.js';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
// A scanned PDF often still has a few stray characters (page numbers, a stamp);
// below this we treat the text layer as empty and fall back to OCR.
const MIN_TEXT_LAYER_CHARS = 80;

// Postgres tsvector indexing has diminishing returns past a few pages of
// text and no interest in indexing megabytes of scanned-report filler, so
// extracted content is capped well below the 200MB upload limit.
const MAX_CONTENT_CHARS = 200_000;

// Postgres text columns cannot hold NUL (U+0000) and reject it with "invalid byte sequence",
// which used to turn the whole upload into a 500 for a mislabeled binary or an odd PDF.
// Drop NULs and other control characters, then collapse whitespace.
export const cleanText = (text) =>
  (text || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const EXTRACTORS = {
  '.pdf': async (buffer) => {
    const parser = new PDFParse({ data: buffer });
    try {
      // No page-boundary markers ("-- 1 of 9 --"): they would count toward the
      // text-layer length and stop multi-page scans from being sent to OCR.
      const result = await parser.getText({ pageJoiner: '' });
      return result.text;
    } finally {
      await parser.destroy();
    }
  },
  '.docx': async (buffer) => {
    const { value } = await mammoth.extractRawText({ buffer });
    return value;
  },
  '.txt': async (buffer) => buffer.toString('utf8'),
};

export const textExtractionService = {
  /**
   * Best-effort plain-text extraction for full-text search indexing.
   * Unsupported formats (images, legacy .doc, etc.) and parse failures
   * resolve to null rather than blocking the upload — extraction is an
   * indexing nicety, not a requirement for filing a document.
   */
  async extractText(buffer, ext) {
    const extractor = EXTRACTORS[(ext || '').toLowerCase()];
    if (!extractor) return null;

    try {
      const text = await extractor(buffer);
      const normalized = cleanText(text);
      if (!normalized) return null;
      return normalized.slice(0, MAX_CONTENT_CHARS);
    } catch (err) {
      console.error('[Text Extraction Error]', err);
      return null;
    }
  },

  /** Does this file need OCR to yield any text? (images, or PDFs with ~no text layer) */
  needsOcr(ext, extractedText) {
    const e = (ext || '').toLowerCase();
    if (IMAGE_EXTS.has(e)) return true;
    return e === '.pdf' && (extractedText || '').length < MIN_TEXT_LAYER_CHARS;
  },

  /**
   * OCR via the local vision model: images go through as-is, PDFs are rasterised
   * page by page (capped by AI_OCR_MAX_PAGES). Throws AiUnavailableError if the
   * model is unreachable; returns null when nothing legible came back.
   */
  async ocr(buffer, ext) {
    const e = (ext || '').toLowerCase();
    let pages = [];
    if (IMAGE_EXTS.has(e)) {
      pages = [buffer];
    } else if (e === '.pdf') {
      const parser = new PDFParse({ data: buffer });
      try {
        const info = await parser.getInfo();
        const count = Math.min(info.total || 1, config.ai.ocrMaxPages);
        const shots = await parser.getScreenshot({
          partial: Array.from({ length: count }, (_, i) => i + 1),
          scale: 1.5,
          imageDataUrl: false,
        });
        pages = shots.pages.map((p) => p.data);
      } finally {
        await parser.destroy();
      }
    } else {
      return null;
    }

    const parts = [];
    for (const page of pages) {
      const text = await llmClient.ocrImage(page);
      if (text) parts.push(text);
    }
    const normalized = cleanText(parts.join('\n\n'));
    return normalized ? normalized.slice(0, MAX_CONTENT_CHARS) : null;
  },
};
