const fs = require('fs');
const ragConfig = require('../../config/ragConfig');

let extractorPromise = null;
let loadedExtractor = null;

function createEmbeddingError(message, status = 503, code = 'embedding_error') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function makeAbortError() {
  const err = new Error('Embedding request aborted.');
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

// Lazily loads the ESM @huggingface/transformers pipeline once and caches the promise so
// concurrent requests share a single CPU model instance and never trigger duplicate downloads.
async function getExtractor() {
  if (loadedExtractor) {
    return loadedExtractor;
  }

  if (!extractorPromise) {
    extractorPromise = (async () => {
      fs.mkdirSync(ragConfig.CACHE_DIR, { recursive: true });
      const { env, pipeline } = await import('@huggingface/transformers');
      env.cacheDir = ragConfig.CACHE_DIR;

      const extractor = await pipeline('feature-extraction', ragConfig.RAG_EMBEDDING_MODEL, {
        dtype: ragConfig.RAG_EMBEDDING_DTYPE,
        device: 'cpu',
      });

      loadedExtractor = extractor;
      return extractor;
    })().catch((err) => {
      // Clear the cached promise on failure so a later retry can re-attempt initialization.
      extractorPromise = null;
      loadedExtractor = null;
      throw createEmbeddingError(
        `Failed to load local embedding model (${ragConfig.RAG_EMBEDDING_MODEL}): ${err?.message || 'unknown error'}`,
        503,
        'embedding_model_unavailable'
      );
    });
  }

  return extractorPromise;
}

function normalizeBatchVectors(output, expectedCount) {
  const raw = typeof output?.tolist === 'function' ? output.tolist() : null;
  if (!Array.isArray(raw)) {
    throw createEmbeddingError('Embedding model returned an unexpected tensor format.');
  }

  // Handle single-item 1D vector responses vs batched 2D arrays.
  const rows = expectedCount === 1 && typeof raw[0] === 'number' ? [raw] : raw;
  if (rows.length !== expectedCount) {
    throw createEmbeddingError(
      `Embedding batch size mismatch: expected ${expectedCount}, received ${rows.length}.`
    );
  }

  return rows.map((row) => {
    if (!Array.isArray(row) || row.length !== ragConfig.EMBEDDING_DIMS) {
      throw createEmbeddingError(
        `Embedding dimension mismatch: expected ${ragConfig.EMBEDDING_DIMS}, received ${Array.isArray(row) ? row.length : 0}.`
      );
    }

    const vector = new Array(row.length);
    for (let i = 0; i < row.length; i += 1) {
      const value = Number(row[i]);
      if (!Number.isFinite(value)) {
        throw createEmbeddingError('Embedding model produced a non-finite vector value.');
      }
      vector[i] = value;
    }
    return vector;
  });
}

// Formats a numeric vector as a JSON array string accepted by pgvector via PostgREST.
function formatVectorForPg(vector) {
  if (!Array.isArray(vector) || vector.length !== ragConfig.EMBEDDING_DIMS) {
    throw createEmbeddingError(
      `Vector must contain exactly ${ragConfig.EMBEDDING_DIMS} finite numbers.`
    );
  }
  return `[${vector.join(',')}]`;
}

// Generates normalized 384-dim embeddings in bounded CPU batches.
async function embedTexts(texts, { signal } = {}) {
  if (!Array.isArray(texts) || texts.length === 0) {
    return [];
  }

  const cleaned = texts.map((item) => (typeof item === 'string' ? item.trim() : ''));
  if (cleaned.some((item) => !item)) {
    throw createEmbeddingError('Cannot embed empty text content.', 400, 'invalid_embedding_input');
  }

  if (signal?.aborted) {
    throw makeAbortError();
  }

  const extractor = await getExtractor();
  const batchSize = ragConfig.EMBEDDING_BATCH_SIZE;
  const allVectors = [];

  for (let start = 0; start < cleaned.length; start += batchSize) {
    if (signal?.aborted) {
      throw makeAbortError();
    }

    const batch = cleaned.slice(start, start + batchSize);
    const output = await extractor(batch, {
      pooling: 'mean',
      normalize: true,
    });
    const vectors = normalizeBatchVectors(output, batch.length);
    for (const vec of vectors) {
      allVectors.push(vec);
    }
  }

  return allVectors;
}

async function embedQuery(text, { signal } = {}) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed) {
    throw createEmbeddingError('Query text cannot be empty.', 400, 'invalid_embedding_input');
  }

  const [vector] = await embedTexts([trimmed], { signal });
  return vector;
}

function getEmbeddingInfo() {
  return {
    model: ragConfig.RAG_EMBEDDING_MODEL,
    dtype: ragConfig.RAG_EMBEDDING_DTYPE,
    dims: ragConfig.EMBEDDING_DIMS,
    loaded: Boolean(loadedExtractor),
    loading: Boolean(extractorPromise && !loadedExtractor),
  };
}

module.exports = {
  embedTexts,
  embedQuery,
  formatVectorForPg,
  getEmbeddingInfo,
};
