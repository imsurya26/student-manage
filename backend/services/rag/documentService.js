const crypto = require('crypto');
const fs = require('fs');
const ragConfig = require('../../config/ragConfig');
const { createUserScopedClient } = require('../../config/supabase');
const { sanitizeFilename, extractExtension, removeTempFile } = require('../../middleware/uploadMiddleware');
const { parseDocument } = require('./parserRegistry');
const { chunkSegments } = require('./chunkingService');
const { embedTexts, formatVectorForPg } = require('./embeddingService');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ERROR_MESSAGE_LENGTH = 500;
const DOCUMENT_SELECT_COLUMNS =
  'id, owner_id, filename, mime_type, file_ext, file_size, content_hash, parser_used, status, page_or_section_count, chunk_count, error_message, created_at, updated_at';

// In-memory bounded job queue and temp-file registry for safe manual retries.
const pendingQueue = [];
let activeJobs = 0;
const retryTempFiles = new Map();
const inFlightDocIds = new Set();

function isValidUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value.trim());
}

function createHttpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function truncateErrorMessage(message) {
  const raw = typeof message === 'string' && message.trim() ? message.trim() : 'Document processing failed.';
  return raw.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

function getSafeProcessingErrorMessage(err) {
  if (err?.status === 415 || err?.status === 422) {
    return truncateErrorMessage(err.message);
  }
  if (err?.status === 401 || err?.code === 'PGRST301') {
    return 'Session expired during processing. Please retry this document.';
  }
  if (err?.code === 'embedding_model_unavailable') {
    return 'Local embedding model is temporarily unavailable. Please retry.';
  }
  return truncateErrorMessage('Document indexing failed due to a temporary server error. Please retry.');
}

function attachRetryFlag(doc) {
  if (!doc) {
    return doc;
  }
  const entry = retryTempFiles.get(doc.id);
  const canRetry =
    doc.status === 'failed' &&
    Boolean(entry) &&
    entry.ownerId === doc.owner_id &&
    Date.now() - entry.savedAt <= ragConfig.RETRY_TEMP_TTL_MS &&
    fs.existsSync(entry.filePath);

  // Strip owner_id from API payloads if not needed while preserving clean metadata.
  const { owner_id: _ownerId, ...publicDoc } = doc;
  return { ...publicDoc, can_retry: canRetry };
}

// Deletes expired retry temp files (older than 30 min) that are not actively processing.
async function pruneStaleRetryFiles() {
  const now = Date.now();
  const expiredEntries = [];

  for (const [docId, entry] of retryTempFiles.entries()) {
    if (inFlightDocIds.has(docId)) {
      continue;
    }
    if (now - entry.savedAt > ragConfig.RETRY_TEMP_TTL_MS) {
      expiredEntries.push([docId, entry]);
    }
  }

  for (const [docId, entry] of expiredEntries) {
    retryTempFiles.delete(docId);
    await removeTempFile(entry.filePath);
  }
}

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function updateDocumentRow(userClient, docId, patch) {
  const safePatch = { ...patch };
  if (typeof safePatch.error_message === 'string') {
    safePatch.error_message = truncateErrorMessage(safePatch.error_message);
  }
  safePatch.updated_at = new Date().toISOString();

  const { data, error } = await userClient
    .from('rag_documents')
    .update(safePatch)
    .eq('id', docId)
    .select(DOCUMENT_SELECT_COLUMNS)
    .maybeSingle();

  if (error) {
    throw error;
  }
  return data;
}

async function deleteDocumentChunks(userClient, docId) {
  const { error } = await userClient
    .from('rag_chunks')
    .delete()
    .eq('document_id', docId);

  if (error) {
    // Log only safe metadata when cleaning up partial chunks after a failed index.
    console.error(`Failed to clean up partial RAG chunks (${docId}): ${error?.code || 'unknown'}`);
  }
}

// Processes a single document through extracting -> chunking -> indexing -> ready.
// Uses ONLY a user-scoped Supabase client so PostgreSQL RLS enforces owner isolation.
async function processDocumentJob(job) {
  const { docId, accessToken, ownerId, filePath, filename, ext } = job;
  let userClient = null;
  let shouldKeepTempForRetry = false;
  let enteredIndexing = false;

  try {
    userClient = createUserScopedClient(accessToken);

    await updateDocumentRow(userClient, docId, {
      status: 'extracting',
      error_message: '',
    });

    const buffer = await fs.promises.readFile(filePath);
    const parsed = await parseDocument({ buffer, ext, filename });

    await updateDocumentRow(userClient, docId, {
      status: 'chunking',
      parser_used: parsed.parserUsed,
      page_or_section_count: parsed.pageOrSectionCount,
    });

    const chunks = chunkSegments(parsed.segments, filename);
    if (chunks.length === 0) {
      const err = new Error('No readable text chunks could be created from this document.');
      err.status = 422;
      err.code = 'empty_chunks';
      err.permanent = true;
      throw err;
    }

    await updateDocumentRow(userClient, docId, {
      status: 'indexing',
      parser_used: parsed.parserUsed,
      page_or_section_count: parsed.pageOrSectionCount,
    });
    enteredIndexing = true;

    const vectors = await embedTexts(chunks.map((chunk) => chunk.content));
    if (vectors.length !== chunks.length) {
      const err = new Error('Embedding count did not match chunk count.');
      err.status = 500;
      err.code = 'embedding_count_mismatch';
      throw err;
    }

    // Clear any leftover chunks before inserting (important during manual retries).
    await deleteDocumentChunks(userClient, docId);

    const rows = chunks.map((chunk, idx) => ({
      document_id: docId,
      owner_id: ownerId,
      chunk_index: chunk.chunk_index,
      content: chunk.content,
      embedding: formatVectorForPg(vectors[idx]),
      embedding_model: ragConfig.RAG_EMBEDDING_MODEL,
      token_estimate: chunk.token_estimate,
      metadata: chunk.metadata,
    }));

    let insertedTotal = 0;
    for (let i = 0; i < rows.length; i += ragConfig.CHUNK_BATCH_SIZE) {
      const batch = rows.slice(i, i + ragConfig.CHUNK_BATCH_SIZE);
      const { data: insertedRows, error: insertError } = await userClient
        .from('rag_chunks')
        .insert(batch)
        .select('id');

      if (insertError) {
        throw insertError;
      }
      insertedTotal += Array.isArray(insertedRows) ? insertedRows.length : 0;
    }

    // Verify all chunks were persisted before transitioning to "ready".
    if (insertedTotal !== rows.length) {
      const err = new Error(`Indexed chunk count mismatch (${insertedTotal}/${rows.length}).`);
      err.status = 500;
      err.code = 'chunk_count_mismatch';
      throw err;
    }

    await updateDocumentRow(userClient, docId, {
      status: 'ready',
      parser_used: parsed.parserUsed,
      page_or_section_count: parsed.pageOrSectionCount,
      chunk_count: insertedTotal,
      error_message: '',
    });
  } catch (err) {
    const isUnsupported = err?.status === 415;
    const isPermanent = Boolean(err?.permanent) || err?.status === 415 || err?.status === 422;
    const finalStatus = isUnsupported ? 'unsupported' : 'failed';

    // Never leave partially indexed chunks attached to a failed document.
    if (enteredIndexing && userClient) {
      await deleteDocumentChunks(userClient, docId);
    }

    if (userClient) {
      try {
        await updateDocumentRow(userClient, docId, {
          status: finalStatus,
          chunk_count: 0,
          error_message: getSafeProcessingErrorMessage(err),
        });
      } catch (updateErr) {
        console.error(
          `Failed to update RAG document status (${docId}): ${updateErr?.code || 'unknown'}`
        );
      }
    }

    shouldKeepTempForRetry = !isPermanent && fs.existsSync(filePath);
    console.error(
      `RAG document processing ${finalStatus} (${docId}): ${err?.code || err?.name || 'error'}`
    );
  } finally {
    inFlightDocIds.delete(docId);
    if (shouldKeepTempForRetry) {
      retryTempFiles.set(docId, {
        filePath,
        ext,
        filename,
        ownerId,
        savedAt: Date.now(),
      });
    } else {
      retryTempFiles.delete(docId);
      await removeTempFile(filePath);
    }
  }
}

function drainQueue() {
  while (activeJobs < ragConfig.MAX_CONCURRENT_JOBS && pendingQueue.length > 0) {
    const nextJob = pendingQueue.shift();
    activeJobs += 1;

    Promise.resolve()
      .then(() => processDocumentJob(nextJob))
      .finally(() => {
        activeJobs -= 1;
        drainQueue();
      });
  }
}

function enqueueDocumentJob(job) {
  inFlightDocIds.add(job.docId);
  retryTempFiles.set(job.docId, {
    filePath: job.filePath,
    ext: job.ext,
    filename: job.filename,
    ownerId: job.ownerId,
    savedAt: Date.now(),
  });
  pendingQueue.push(job);
  drainQueue();
}

// Registers uploaded files in rag_documents (deduplicating by SHA-256 per owner) and
// schedules bounded background processing so the upload endpoint returns HTTP 202 quickly.
async function ingestUploadedFiles({
  userClient,
  accessToken,
  user,
  files = [],
  rejectedFromMiddleware = [],
}) {
  await pruneStaleRetryFiles();

  const documents = [];
  const skippedDuplicates = [];
  const rejected = Array.isArray(rejectedFromMiddleware) ? [...rejectedFromMiddleware] : [];

  for (const file of files) {
    const filename = file.sanitizedName || sanitizeFilename(file.originalname);
    const ext = file.detectedExt || extractExtension(filename);
    const mimeType = typeof file.mimetype === 'string' ? file.mimetype.slice(0, 120) : 'application/octet-stream';
    let keepTemp = false;

    try {
      if (!file.size || file.size <= 0) {
        rejected.push({
          filename,
          status: 422,
          code: 'empty_file',
          reason: 'The uploaded file is empty.',
        });
        continue;
      }

      const contentHash = await computeFileSha256(file.path);

      const { data: existingDoc, error: existingErr } = await userClient
        .from('rag_documents')
        .select('id, filename, status, created_at')
        .eq('owner_id', user.id)
        .eq('content_hash', contentHash)
        .maybeSingle();

      if (existingErr) {
        throw existingErr;
      }

      if (existingDoc) {
        skippedDuplicates.push({
          filename,
          existingDocumentId: existingDoc.id,
          existingFilename: existingDoc.filename,
          status: existingDoc.status,
          reason: 'This exact file has already been uploaded.',
        });
        continue;
      }

      const { data: insertedDoc, error: insertErr } = await userClient
        .from('rag_documents')
        .insert({
          owner_id: user.id,
          filename,
          mime_type: mimeType,
          file_ext: ext,
          file_size: file.size,
          content_hash: contentHash,
          status: 'extracting',
          page_or_section_count: 0,
          chunk_count: 0,
          error_message: '',
        })
        .select(DOCUMENT_SELECT_COLUMNS)
        .single();

      if (insertErr) {
        // Guard against concurrent duplicate uploads hitting the unique constraint.
        if (insertErr.code === '23505') {
          skippedDuplicates.push({
            filename,
            reason: 'This exact file has already been uploaded.',
          });
          continue;
        }
        throw insertErr;
      }

      keepTemp = true;
      enqueueDocumentJob({
        docId: insertedDoc.id,
        accessToken,
        ownerId: user.id,
        filePath: file.path,
        filename,
        ext,
      });

      documents.push(attachRetryFlag(insertedDoc));
    } catch (err) {
      rejected.push({
        filename,
        status: err?.status || 500,
        code: err?.code || 'upload_register_failed',
        reason: 'Could not register this document for processing. Please try again.',
      });
    } finally {
      if (!keepTemp) {
        await removeTempFile(file.path);
      }
    }
  }

  return { documents, skippedDuplicates, rejected };
}

async function listDocuments(userClient) {
  await pruneStaleRetryFiles();

  const { data, error } = await userClient
    .from('rag_documents')
    .select(DOCUMENT_SELECT_COLUMNS)
    .order('created_at', { ascending: false });

  if (error) {
    throw error;
  }

  return (data || []).map(attachRetryFlag);
}

async function getDocumentWithPreview(userClient, docId) {
  if (!isValidUuid(docId)) {
    throw createHttpError(400, 'invalid_document_id', 'Invalid document ID format.');
  }

  const { data: doc, error: docErr } = await userClient
    .from('rag_documents')
    .select(DOCUMENT_SELECT_COLUMNS)
    .eq('id', docId)
    .maybeSingle();

  if (docErr) {
    throw docErr;
  }
  if (!doc) {
    throw createHttpError(404, 'document_not_found', 'Document not found.');
  }

  const { data: previewChunks, error: chunkErr } = await userClient
    .from('rag_chunks')
    .select('id, chunk_index, content, token_estimate, metadata, created_at')
    .eq('document_id', docId)
    .order('chunk_index', { ascending: true })
    .limit(5);

  if (chunkErr) {
    throw chunkErr;
  }

  return {
    document: attachRetryFlag(doc),
    previewChunks: (previewChunks || []).map((chunk) => ({
      ...chunk,
      source_label: chunk.metadata?.source_label || doc.filename,
    })),
  };
}

async function deleteDocument(userClient, docId) {
  if (!isValidUuid(docId)) {
    throw createHttpError(400, 'invalid_document_id', 'Invalid document ID format.');
  }

  const { data: deleted, error } = await userClient
    .from('rag_documents')
    .delete()
    .eq('id', docId)
    .select('id, filename')
    .maybeSingle();

  if (error) {
    throw error;
  }
  if (!deleted) {
    throw createHttpError(404, 'document_not_found', 'Document not found.');
  }

  const tempEntry = retryTempFiles.get(docId);
  retryTempFiles.delete(docId);
  if (tempEntry?.filePath) {
    await removeTempFile(tempEntry.filePath);
  }

  return deleted;
}

async function retryDocument(userClient, accessToken, user, docId) {
  if (!isValidUuid(docId)) {
    throw createHttpError(400, 'invalid_document_id', 'Invalid document ID format.');
  }

  await pruneStaleRetryFiles();

  const { data: doc, error: docErr } = await userClient
    .from('rag_documents')
    .select(DOCUMENT_SELECT_COLUMNS)
    .eq('id', docId)
    .maybeSingle();

  if (docErr) {
    throw docErr;
  }
  if (!doc) {
    throw createHttpError(404, 'document_not_found', 'Document not found.');
  }

  if (doc.status === 'ready') {
    throw createHttpError(409, 'document_already_ready', 'This document is already indexed and ready.');
  }
  if (inFlightDocIds.has(docId) || ['uploading', 'extracting', 'chunking', 'indexing'].includes(doc.status)) {
    throw createHttpError(409, 'document_in_progress', 'This document is already being processed.');
  }
  if (doc.status === 'unsupported') {
    throw createHttpError(
      409,
      'document_unsupported',
      'Unsupported files cannot be retried. Please upload a supported format.'
    );
  }

  const tempEntry = retryTempFiles.get(docId);
  if (!tempEntry || tempEntry.ownerId !== user.id || !fs.existsSync(tempEntry.filePath)) {
    retryTempFiles.delete(docId);
    throw createHttpError(
      409,
      'retry_file_expired',
      'Original upload is no longer available for retry. Please re-upload this document.'
    );
  }

  await deleteDocumentChunks(userClient, docId);
  const updated = await updateDocumentRow(userClient, docId, {
    status: 'extracting',
    chunk_count: 0,
    error_message: '',
  });

  enqueueDocumentJob({
    docId: updated.id,
    accessToken,
    ownerId: user.id,
    filePath: tempEntry.filePath,
    filename: doc.filename,
    ext: doc.file_ext,
  });

  return attachRetryFlag(updated);
}

module.exports = {
  isValidUuid,
  ingestUploadedFiles,
  listDocuments,
  getDocumentWithPreview,
  deleteDocument,
  retryDocument,
};
