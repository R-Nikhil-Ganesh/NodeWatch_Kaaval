import { config } from '../config/index.js';

// Thin client for a local Ollama server. Every failure (server down, model not
// pulled, timeout) surfaces as AiUnavailableError so callers can fall back to
// plain full-text behaviour instead of breaking uploads or search.
export class AiUnavailableError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'AiUnavailableError';
    this.cause = cause;
  }
}

async function post(path, body, timeoutMs = config.ai.requestTimeoutMs) {
  if (!config.ai.enabled) throw new AiUnavailableError('AI features are disabled (AI_ENABLED=false)');
  let res;
  try {
    res = await fetch(`${config.ai.ollamaUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keep_alive: config.ai.keepAlive, ...body }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AiUnavailableError(`Ollama unreachable at ${config.ai.ollamaUrl}: ${err.message}`, err);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new AiUnavailableError(`Ollama ${path} failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  return res.json();
}

export const llmClient = {
  /** Cheap reachability probe used by the health check and the worker. */
  async isAvailable() {
    if (!config.ai.enabled) return false;
    try {
      const res = await fetch(`${config.ai.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(2000) });
      return res.ok;
    } catch {
      return false;
    }
  },

  /** Embed one or many strings -> array of float arrays (same order). */
  async embed(input) {
    const texts = Array.isArray(input) ? input : [input];
    if (!texts.length) return [];
    const data = await post('/api/embed', { model: config.ai.embedModel, input: texts });
    const vectors = data.embeddings;
    if (!Array.isArray(vectors) || vectors.length !== texts.length) {
      throw new AiUnavailableError('Ollama returned an unexpected embedding response');
    }
    if (vectors[0].length !== config.ai.embedDim) {
      throw new AiUnavailableError(
        `Embedding size ${vectors[0].length} != EMBED_DIM ${config.ai.embedDim}; ` +
        'EMBED_MODEL and the vector(N) column must match'
      );
    }
    return vectors;
  },

  /**
   * Chat completion with the text model. `json: true` constrains output to
   * valid JSON. Thinking is switched off for speed on small hardware.
   */
  async chat(messages, { json = false, temperature = 0 } = {}) {
    const data = await post('/api/chat', {
      model: config.ai.llmModel,
      messages,
      stream: false,
      think: false,
      ...(json ? { format: 'json' } : {}),
      options: { temperature },
    });
    return (data.message?.content || '').trim();
  },

  /** Transcribe the text in one page image (PNG/JPEG bytes) with the vision model. */
  async ocrImage(imageBuffer) {
    const data = await post('/api/chat', {
      model: config.ai.visionModel,
      stream: false,
      messages: [{
        role: 'user',
        content:
          'Transcribe all text in this document image exactly as written, preserving reading ' +
          'order. Output only the transcribed text, with no commentary. If there is no text, output nothing.',
        images: [Buffer.from(imageBuffer).toString('base64')],
      }],
      options: { temperature: 0 },
    });
    return (data.message?.content || '').trim();
  },
};
