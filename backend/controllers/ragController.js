const ragConfig = require('../config/ragConfig');
const { createUserScopedClient } = require('../config/supabase');
const { isGroqConfigured, getConfiguredModel, classifyGroqError } = require('../ai/groqClient');
const { getEmbeddingInfo } = require('../services/rag/embeddingService');
const {
  ingestUploadedFiles,
  listDocuments,
  getDocumentWithPreview,
  deleteDocument,
  retryDocument,
} = require('../services/rag/documentService');
const { validateRagChatInput, runRagChat } = require('../services/rag/ragChatService');

// Maps known HTTP/Supabase/RAG errors into safe JSON responses without exposing stack traces.
function handleRagError(err, res, next, fallbackMessage) {
  if (err?.status >= 400 && err?.status < 600) {
    return res.status(err.status).json({
      message: err.message,
      code: err.code || 'rag_error',
    });
  }

  // PostgreSQL invalid UUID input or RLS/PostgREST errors.
  if (err?.code === '22P02') {
    return res.status(400).json({ message: 'Invalid document ID format.' });
  }
  if (err?.code === 'PGRST301' || err?.statusCode === 401) {
    return res.status(401).json({ message: 'Invalid or expired session. Please sign in again.' });
  }

  // Pass unexpected server errors to Express's central safe error handler.
  console.error(`${fallbackMessage}: ${err?.code || err?.name || 'error'}`);
  return next(err);
}

// GET /api/rag/status -> reports model/config readiness and upload limits without secrets.
function getRagStatus(req, res) {
  const embedding = getEmbeddingInfo();
  return res.status(200).json({
    configured: isGroqConfigured(),
    groqModel: getConfiguredModel(),
    embeddingModel: embedding.model,
    embeddingDims: embedding.dims,
    maxFileSizeMb: ragConfig.RAG_MAX_FILE_SIZE_MB,
    maxFilesPerUpload: ragConfig.RAG_MAX_FILES_PER_UPLOAD,
    maxChunksPerDoc: ragConfig.MAX_CHUNKS_PER_DOC,
    topK: ragConfig.RAG_TOP_K,
    minSimilarity: ragConfig.RAG_MIN_SIMILARITY,
    ocrLanguages: ragConfig.RAG_OCR_LANGS,
    supportedExtensions: ragConfig.SUPPORTED_EXTENSIONS,
  });
}

// GET /api/rag/documents -> lists documents owned by the signed-in user (enforced via RLS).
async function listRagDocuments(req, res, next) {
  try {
    const userClient = createUserScopedClient(req.accessToken);
    const documents = await listDocuments(userClient);
    return res.status(200).json({ documents });
  } catch (err) {
    return handleRagError(err, res, next, 'Failed to list RAG documents');
  }
}

// POST /api/rag/documents -> validates, deduplicates, registers, and queues async indexing.
// Returns 202 for accepted batches, or 409/415/422 cleanly when a single file cannot proceed.
async function uploadRagDocuments(req, res, next) {
  try {
    const files = Array.isArray(req.files) ? req.files : [];
    const rejectedFromMiddleware = Array.isArray(req.rejectedUploads) ? req.rejectedUploads : [];

    if (files.length === 0 && rejectedFromMiddleware.length === 0) {
      return res.status(400).json({
        message: 'Please attach at least one file under the "files" field.',
      });
    }

    if (files.length === 0 && rejectedFromMiddleware.length > 0) {
      const first = rejectedFromMiddleware[0];
      return res.status(first.status || 415).json({
        message: first.reason,
        documents: [],
        skippedDuplicates: [],
        rejected: rejectedFromMiddleware,
      });
    }

    const userClient = createUserScopedClient(req.accessToken);
    const result = await ingestUploadedFiles({
      userClient,
      accessToken: req.accessToken,
      user: req.user,
      files,
      rejectedFromMiddleware,
    });

    if (
      result.documents.length === 0 &&
      result.skippedDuplicates.length === 1 &&
      result.rejected.length === 0
    ) {
      return res.status(409).json({
        message: result.skippedDuplicates[0].reason,
        ...result,
      });
    }

    if (
      result.documents.length === 0 &&
      result.skippedDuplicates.length === 0 &&
      result.rejected.length > 0
    ) {
      const first = result.rejected[0];
      return res.status(first.status || 422).json({
        message: first.reason,
        ...result,
      });
    }

    return res.status(202).json(result);
  } catch (err) {
    return handleRagError(err, res, next, 'Failed to upload RAG documents');
  }
}

// GET /api/rag/documents/:id -> returns document metadata plus up to 5 preview chunks.
async function getRagDocument(req, res, next) {
  try {
    const userClient = createUserScopedClient(req.accessToken);
    const result = await getDocumentWithPreview(userClient, req.params.id);
    return res.status(200).json(result);
  } catch (err) {
    return handleRagError(err, res, next, 'Failed to load RAG document');
  }
}

// DELETE /api/rag/documents/:id -> deletes the document (chunks cascade) under RLS.
async function deleteRagDocument(req, res, next) {
  try {
    const userClient = createUserScopedClient(req.accessToken);
    const deleted = await deleteDocument(userClient, req.params.id);
    return res.status(200).json({
      message: 'Document deleted.',
      id: deleted.id,
      document: deleted,
    });
  } catch (err) {
    return handleRagError(err, res, next, 'Failed to delete RAG document');
  }
}

// POST /api/rag/documents/:id/retry -> re-queues a failed document if its temp file remains.
async function retryRagDocument(req, res, next) {
  try {
    const userClient = createUserScopedClient(req.accessToken);
    const document = await retryDocument(userClient, req.accessToken, req.user, req.params.id);
    return res.status(202).json({ document });
  } catch (err) {
    return handleRagError(err, res, next, 'Failed to retry RAG document');
  }
}

// POST /api/rag/chat -> executes grounded document Q&A with inline citation verification.
async function askRagChat(req, res, next) {
  const abortController = new AbortController();
  let completed = false;

  const cancelIfActive = () => {
    if (!completed && !res.writableEnded && !abortController.signal.aborted) {
      abortController.abort();
    }
  };

  // Track client disconnects via res.close / req.aborted (Node 18+ POST body caveat).
  res.on('close', cancelIfActive);
  req.on('aborted', cancelIfActive);

  try {
    const { question, documentIds, history, action } = validateRagChatInput(req.body);
    const userClient = createUserScopedClient(req.accessToken);

    const responsePayload = await runRagChat({
      userClient,
      question,
      documentIds,
      history,
      action,
      signal: abortController.signal,
    });

    if (abortController.signal.aborted || res.writableEnded) {
      return undefined;
    }
    return res.status(200).json(responsePayload);
  } catch (err) {
    if (abortController.signal.aborted) {
      return undefined;
    }

    // Check RAG validation / retrieval / Supabase errors before classifying Groq provider errors.
    if (
      err?.code === 'invalid_rag_chat_request' ||
      err?.code === 'missing_document_ids' ||
      err?.code === 'invalid_document_id' ||
      err?.code === 'too_many_documents' ||
      err?.code === 'document_not_found' ||
      err?.code === 'documents_not_ready' ||
      err?.code === 'embedding_model_unavailable' ||
      err?.code === '22P02' ||
      err?.code === 'PGRST301'
    ) {
      return handleRagError(err, res, next, 'RAG chat validation/retrieval error');
    }

    const classified = classifyGroqError(err);
    if (classified.code === 'request_cancelled') {
      return undefined;
    }

    console.error(`RAG chat error: ${classified.code} (${classified.status})`);
    return res.status(classified.status).json({
      message: classified.message,
      code: classified.code,
      retryable: classified.retryable,
    });
  } finally {
    completed = true;
    res.removeListener('close', cancelIfActive);
    req.removeListener('aborted', cancelIfActive);
  }
}

module.exports = {
  getRagStatus,
  listRagDocuments,
  uploadRagDocuments,
  getRagDocument,
  deleteRagDocument,
  retryRagDocument,
  askRagChat,
};
