const ragConfig = require('../../config/ragConfig');
const { isValidUuid } = require('./documentService');
const { embedQuery, formatVectorForPg } = require('./embeddingService');

// Separate English ASCII word-boundary matching from Tamil substring matching because
// JavaScript \b only recognizes ASCII word characters.
const ENGLISH_SUMMARY_PATTERN =
  /\b(summariz\w*|summary|overview|compare|comparison|all topics|key findings|main points|highlights|table of contents|outline)\b/i;
const TAMIL_SUMMARY_PATTERN = /(?:முக்கிய|சுருக்கம்|ஒப்பிடு|மேலோட்டம்|முழு விவரம்)/;

const JACCARD_DEDUP_THRESHOLD = 0.8;
const KEYWORD_MATCH_BOOST = 0.04;
const MAX_EXCERPT_CHARS = 320;

function createRetrievalError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isBroadSummaryQuery(queryText) {
  const text = String(queryText || '');
  return ENGLISH_SUMMARY_PATTERN.test(text) || TAMIL_SUMMARY_PATTERN.test(text);
}

function tokenizeForOverlap(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .split(/[\s.,;:!?()[\]{}"'`/\\|<>=-]+/)
      .filter((token) => token.length >= 2)
  );
}

function computeJaccardOverlap(setA, setB) {
  if (setA.size === 0 || setB.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) {
      intersection += 1;
    }
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function buildExcerpt(content) {
  const normalized = String(content || '').replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_EXCERPT_CHARS) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_EXCERPT_CHARS - 1).trim()}…`;
}

// Validates and deduplicates requested document UUIDs before querying Supabase.
function validateDocumentIds(documentIds) {
  if (!Array.isArray(documentIds) || documentIds.length === 0) {
    throw createRetrievalError(
      400,
      'missing_document_ids',
      'Please select at least one ready document to query.'
    );
  }

  const uniqueIds = [];
  const seen = new Set();
  for (const rawId of documentIds) {
    if (!isValidUuid(rawId)) {
      throw createRetrievalError(400, 'invalid_document_id', 'One or more document IDs are invalid.');
    }
    const normalized = rawId.trim().toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      uniqueIds.push(normalized);
    }
  }

  if (uniqueIds.length > ragConfig.MAX_DOCUMENT_IDS_PER_CHAT) {
    throw createRetrievalError(
      400,
      'too_many_documents',
      `You can query at most ${ragConfig.MAX_DOCUMENT_IDS_PER_CHAT} documents at once.`
    );
  }

  return uniqueIds;
}

// Verifies every requested document exists under the caller's RLS scope and is Ready.
async function verifyReadyDocuments(userClient, documentIds) {
  const { data: docs, error } = await userClient
    .from('rag_documents')
    .select('id, filename, status, chunk_count')
    .in('id', documentIds);

  if (error) {
    throw error;
  }

  const found = Array.isArray(docs) ? docs : [];
  if (found.length !== documentIds.length) {
    // Return 404 without leaking whether missing IDs belong to another user.
    throw createRetrievalError(
      404,
      'document_not_found',
      'One or more selected documents were not found.'
    );
  }

  const notReady = found.filter((doc) => doc.status !== 'ready');
  if (notReady.length > 0) {
    const names = notReady.map((doc) => doc.filename).join(', ');
    throw createRetrievalError(
      409,
      'documents_not_ready',
      `Please wait until all selected documents are ready: ${names}.`
    );
  }

  return found;
}

function buildEvenIndices(totalCount, targetCount) {
  if (totalCount <= 0 || targetCount <= 0) {
    return [];
  }
  if (targetCount >= totalCount) {
    return Array.from({ length: totalCount }, (_, i) => i);
  }
  if (targetCount === 1) {
    return [0];
  }

  const indices = new Set();
  for (let i = 0; i < targetCount; i += 1) {
    const idx = Math.round((i * (totalCount - 1)) / (targetCount - 1));
    indices.add(idx);
  }
  return [...indices].sort((a, b) => a - b);
}

// Samples evenly spaced chunks across each selected document so broad summary/compare
// prompts represent the whole document instead of only the top few vector matches.
async function sampleDocumentChunks(userClient, readyDocs, maxTotal = ragConfig.SUMMARY_MAX_CHUNKS) {
  const docCount = readyDocs.length;
  const totalBudget = Math.max(docCount, maxTotal);
  const totalChunksAcrossDocs = readyDocs.reduce(
    (sum, doc) => sum + Math.max(1, Number(doc.chunk_count) || 0),
    0
  );

  // Allocate at least 1 chunk per doc, proportional to doc length within the budget.
  const allocations = readyDocs.map((doc) => {
    const docChunkCount = Math.max(1, Number(doc.chunk_count) || 1);
    const proportional = Math.max(1, Math.round((docChunkCount / totalChunksAcrossDocs) * totalBudget));
    return {
      doc,
      take: Math.min(docChunkCount, proportional),
    };
  });

  // Trim any rounding overflow down to maxTotal (keeping >= 1 per doc when possible).
  let allocatedTotal = allocations.reduce((sum, item) => sum + item.take, 0);
  let guard = 0;
  while (allocatedTotal > maxTotal && guard < 100) {
    guard += 1;
    allocations.sort((a, b) => b.take - a.take);
    if (allocations[0].take <= 1) {
      break;
    }
    allocations[0].take -= 1;
    allocatedTotal -= 1;
  }

  const sampled = [];
  for (const { doc, take } of allocations) {
    const targetIndices = buildEvenIndices(Number(doc.chunk_count) || take, take);
    const { data: rows, error } = await userClient
      .from('rag_chunks')
      .select('id, document_id, chunk_index, content, metadata, embedding_model')
      .eq('document_id', doc.id)
      .in('chunk_index', targetIndices)
      .order('chunk_index', { ascending: true });

    if (error) {
      throw error;
    }

    let selectedRows = Array.isArray(rows) ? rows : [];
    if (selectedRows.length === 0) {
      const { data: fallbackRows, error: fallbackErr } = await userClient
        .from('rag_chunks')
        .select('id, document_id, chunk_index, content, metadata, embedding_model')
        .eq('document_id', doc.id)
        .order('chunk_index', { ascending: true })
        .limit(take);

      if (fallbackErr) {
        throw fallbackErr;
      }
      selectedRows = Array.isArray(fallbackRows) ? fallbackRows : [];
    }

    for (const row of selectedRows) {
      sampled.push({
        chunkId: row.id,
        documentId: row.document_id,
        filename: doc.filename,
        chunkIndex: row.chunk_index,
        content: row.content,
        metadata: row.metadata || {},
        embeddingModel: row.embedding_model,
        vectorSimilarity: null,
        keywordRank: null,
        score: 1,
      });
    }
  }

  return sampled.slice(0, maxTotal);
}

function formatCitations(chunks) {
  return chunks.map((chunk, idx) => {
    const metadata = chunk.metadata && typeof chunk.metadata === 'object' ? chunk.metadata : {};
    return {
      index: idx + 1,
      chunkId: chunk.chunkId,
      documentId: chunk.documentId,
      filename: chunk.filename,
      chunkIndex: chunk.chunkIndex,
      content: chunk.content,
      metadata,
      sourceLabel: metadata.source_label || chunk.filename,
      excerpt: buildExcerpt(chunk.content),
      score: chunk.score !== null && chunk.score !== undefined ? Number(chunk.score.toFixed(4)) : null,
      vectorSimilarity:
        chunk.vectorSimilarity !== null && chunk.vectorSimilarity !== undefined
          ? Number(Number(chunk.vectorSimilarity).toFixed(4))
          : null,
      keywordRank:
        chunk.keywordRank !== null && chunk.keywordRank !== undefined
          ? Number(Number(chunk.keywordRank).toFixed(4))
          : null,
    };
  });
}

function deduplicateNearIdentical(candidates) {
  const kept = [];
  const tokenSets = [];

  for (const candidate of candidates) {
    const tokens = tokenizeForOverlap(candidate.content);
    const isDuplicate = tokenSets.some(
      (existing) => computeJaccardOverlap(existing, tokens) > JACCARD_DEDUP_THRESHOLD
    );
    if (!isDuplicate) {
      kept.push(candidate);
      tokenSets.push(tokens);
    }
  }

  return kept;
}

// Retrieves grounded chunks via user-scoped PostgreSQL RLS RPC (hybrid vector + keyword)
// or evenly distributed whole-document sampling for summary/comparison questions.
async function retrieveRelevantChunks({
  userClient,
  queryText,
  documentIds,
  topK = ragConfig.RAG_TOP_K,
  minSimilarity = ragConfig.RAG_MIN_SIMILARITY,
  signal,
}) {
  const validIds = validateDocumentIds(documentIds);
  const readyDocs = await verifyReadyDocuments(userClient, validIds);
  const safeTopK = Math.max(1, Math.min(20, Number(topK) || ragConfig.RAG_TOP_K));
  const parsedMinSim = Number(minSimilarity);
  const safeMinSim = Math.max(
    0,
    Math.min(1, Number.isFinite(parsedMinSim) ? parsedMinSim : ragConfig.RAG_MIN_SIMILARITY)
  );

  if (isBroadSummaryQuery(queryText)) {
    const sampled = await sampleDocumentChunks(userClient, readyDocs, ragConfig.SUMMARY_MAX_CHUNKS);
    return {
      chunks: formatCitations(sampled),
      retrievalMode: 'summary_sample',
      documentsQueried: readyDocs.map((d) => ({ id: d.id, filename: d.filename })),
    };
  }

  const queryEmbedding = await embedQuery(queryText, { signal });
  const { data: rows, error } = await userClient.rpc('match_rag_chunks', {
    query_embedding: formatVectorForPg(queryEmbedding),
    query_text: queryText,
    match_document_ids: validIds,
    match_count: safeTopK * 2,
    min_similarity: safeMinSim,
  });

  if (error) {
    throw error;
  }

  const candidates = (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const vectorSimilarity = Number(row.vector_similarity ?? 0);
      const keywordRank = Number(row.keyword_rank ?? 0);
      const baseHybrid = Number(row.hybrid_score ?? vectorSimilarity);
      const boostedScore = keywordRank > 0 ? baseHybrid + KEYWORD_MATCH_BOOST : baseHybrid;
      return {
        chunkId: row.id,
        documentId: row.document_id,
        filename: row.filename,
        chunkIndex: row.chunk_index,
        content: row.content,
        metadata: row.metadata || {},
        embeddingModel: row.embedding_model,
        vectorSimilarity,
        keywordRank,
        score: boostedScore,
      };
    })
    .filter((item) => item.vectorSimilarity >= safeMinSim || item.score >= safeMinSim)
    .sort((a, b) => b.score - a.score);

  const uniqueCandidates = deduplicateNearIdentical(candidates).slice(0, safeTopK);

  return {
    chunks: formatCitations(uniqueCandidates),
    retrievalMode: 'hybrid',
    documentsQueried: readyDocs.map((d) => ({ id: d.id, filename: d.filename })),
  };
}

module.exports = {
  isBroadSummaryQuery,
  validateDocumentIds,
  retrieveRelevantChunks,
};
