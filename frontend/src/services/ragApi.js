const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export const RAG_BASE_URL = `${API_BASE}/api/rag`;

export const PROCESSING_DOCUMENT_STATUSES = new Set([
  'uploading',
  'extracting',
  'chunking',
  'indexing',
]);

function buildHeaders(accessToken, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  const token = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function parseJsonText(text) {
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function parseResponseJson(response) {
  try {
    const text = await response.text();
    return parseJsonText(text);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw err;
    }
    return null;
  }
}

function parseRetryAfterSeconds(headerValue) {
  if (typeof headerValue !== 'string') {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return null;
  }
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diffSeconds = Math.ceil((dateMs - Date.now()) / 1000);
    return diffSeconds > 0 ? diffSeconds : null;
  }
  return null;
}

function getFallbackRagErrorMessage(status, retryAfterSeconds, context = 'request') {
  if (status === 401) {
    return 'Your session has expired. Please sign in again.';
  }
  if (status === 403) {
    return 'You do not have permission to perform this action.';
  }
  if (status === 404) {
    return 'The requested document could not be found.';
  }
  if (status === 409) {
    if (context === 'retry') {
      return 'The original temporary file is no longer available. Please re-upload this document.';
    }
    return 'This document already exists or conflicts with a current operation.';
  }
  if (status === 413) {
    return 'One or more files exceed the maximum allowed upload size.';
  }
  if (status === 415) {
    return 'One or more selected files use an unsupported format.';
  }
  if (status === 422) {
    return 'The uploaded file could not be processed. Check the file contents and try again.';
  }
  if (status === 429) {
    return retryAfterSeconds
      ? `Rate limit reached. Please wait ${retryAfterSeconds} seconds and try again.`
      : 'Rate limit reached. Please wait a moment and try again.';
  }
  if (status === 503) {
    return 'The RAG document service is currently unavailable. Please try again shortly.';
  }
  return `Request failed (HTTP ${status}).`;
}

function createRagApiError(status, data, retryAfterHeader, context = 'request') {
  const retryAfter = parseRetryAfterSeconds(retryAfterHeader);
  const serverMessage =
    typeof data?.message === 'string' && data.message.trim()
      ? data.message.trim()
      : typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : '';

  const message =
    status === 429 && retryAfter && !serverMessage
      ? getFallbackRagErrorMessage(429, retryAfter, context)
      : serverMessage || getFallbackRagErrorMessage(status, retryAfter, context);

  const error = new Error(message);
  error.status = status;
  error.code = typeof data?.code === 'string' ? data.code : null;
  error.retryAfter = retryAfter;
  error.retryable =
    typeof data?.retryable === 'boolean'
      ? data.retryable
      : status === 429 || status === 503 || status >= 500;
  error.data = data;
  error.skippedDuplicates = Array.isArray(data?.skippedDuplicates) ? data.skippedDuplicates : [];
  error.rejected = Array.isArray(data?.rejected) ? data.rejected : [];
  return error;
}

export function isProcessingStatus(status) {
  return typeof status === 'string' && PROCESSING_DOCUMENT_STATUSES.has(status);
}

/**
 * Fetches RAG service configuration and limits.
 */
export async function fetchRagStatus(accessToken, options = {}) {
  const response = await fetch(`${RAG_BASE_URL}/status`, {
    method: 'GET',
    signal: options.signal,
    headers: buildHeaders(accessToken),
  });

  const data = await parseResponseJson(response);
  if (!response.ok) {
    throw createRagApiError(response.status, data, response.headers?.get?.('Retry-After'));
  }

  return {
    configured: Boolean(data?.configured),
    groqModel: typeof data?.groqModel === 'string' ? data.groqModel.trim() : '',
    embeddingModel: typeof data?.embeddingModel === 'string' ? data.embeddingModel.trim() : '',
    embeddingDims: Number.isFinite(Number(data?.embeddingDims)) ? Number(data.embeddingDims) : null,
    maxFileSizeMb: Number.isFinite(Number(data?.maxFileSizeMb)) ? Number(data.maxFileSizeMb) : 20,
    maxFilesPerUpload: Number.isFinite(Number(data?.maxFilesPerUpload))
      ? Number(data.maxFilesPerUpload)
      : 10,
    topK: Number.isFinite(Number(data?.topK)) ? Number(data.topK) : null,
    supportedExtensions: Array.isArray(data?.supportedExtensions)
      ? data.supportedExtensions.filter((ext) => typeof ext === 'string' && ext.trim())
      : [],
  };
}

/**
 * Fetches the list of documents uploaded by the signed-in user.
 */
export async function fetchRagDocuments(accessToken, options = {}) {
  const response = await fetch(`${RAG_BASE_URL}/documents`, {
    method: 'GET',
    signal: options.signal,
    headers: buildHeaders(accessToken),
  });

  const data = await parseResponseJson(response);
  if (!response.ok) {
    throw createRagApiError(response.status, data, response.headers?.get?.('Retry-After'));
  }

  return {
    documents: Array.isArray(data?.documents) ? data.documents : [],
  };
}

/**
 * Uploads one or more documents via FormData field `files`, reporting upload progress (0-100).
 */
export function uploadRagDocuments({ files, accessToken, onProgress, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Upload aborted.', 'AbortError'));
      return;
    }

    const formData = new FormData();
    for (const file of files) {
      formData.append('files', file);
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${RAG_BASE_URL}/documents`);

    const headers = buildHeaders(accessToken);
    for (const [key, value] of Object.entries(headers)) {
      xhr.setRequestHeader(key, value);
    }

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', handleAbort);
      }
    };

    const handleAbort = () => {
      xhr.abort();
    };

    if (signal) {
      signal.addEventListener('abort', handleAbort, { once: true });
    }

    if (typeof onProgress === 'function') {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
          onProgress(percent);
        }
      };
    }

    xhr.onload = () => {
      cleanup();
      const data = parseJsonText(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300) {
        if (typeof onProgress === 'function') {
          onProgress(100);
        }
        resolve({
          documents: Array.isArray(data?.documents) ? data.documents : [],
          skippedDuplicates: Array.isArray(data?.skippedDuplicates) ? data.skippedDuplicates : [],
          rejected: Array.isArray(data?.rejected) ? data.rejected : [],
        });
        return;
      }

      reject(
        createRagApiError(
          xhr.status,
          data,
          xhr.getResponseHeader('Retry-After'),
          'upload'
        )
      );
    };

    xhr.onerror = () => {
      cleanup();
      const error = new Error('Network error while uploading files. Please check your connection and try again.');
      error.status = 0;
      error.retryable = true;
      reject(error);
    };

    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Upload aborted.', 'AbortError'));
    };

    xhr.send(formData);
  });
}

/**
 * Fetches full document metadata and preview chunks for inspection.
 */
export async function fetchRagDocumentDetail(documentId, accessToken, options = {}) {
  const response = await fetch(`${RAG_BASE_URL}/documents/${encodeURIComponent(documentId)}`, {
    method: 'GET',
    signal: options.signal,
    headers: buildHeaders(accessToken),
  });

  const data = await parseResponseJson(response);
  if (!response.ok) {
    throw createRagApiError(response.status, data, response.headers?.get?.('Retry-After'));
  }

  return {
    document: data?.document || null,
    previewChunks: Array.isArray(data?.previewChunks) ? data.previewChunks : [],
  };
}

/**
 * Deletes an uploaded document and its indexed chunks.
 */
export async function deleteRagDocument(documentId, accessToken, options = {}) {
  const response = await fetch(`${RAG_BASE_URL}/documents/${encodeURIComponent(documentId)}`, {
    method: 'DELETE',
    signal: options.signal,
    headers: buildHeaders(accessToken),
  });

  const data = await parseResponseJson(response);
  if (!response.ok) {
    throw createRagApiError(response.status, data, response.headers?.get?.('Retry-After'));
  }

  return {
    message: typeof data?.message === 'string' ? data.message : 'Document deleted.',
    id: data?.id || documentId,
  };
}

/**
 * Retries indexing for a failed document while its temporary file is still available.
 */
export async function retryRagDocument(documentId, accessToken, options = {}) {
  const response = await fetch(`${RAG_BASE_URL}/documents/${encodeURIComponent(documentId)}/retry`, {
    method: 'POST',
    signal: options.signal,
    headers: buildHeaders(accessToken),
  });

  const data = await parseResponseJson(response);
  if (!response.ok) {
    throw createRagApiError(
      response.status,
      data,
      response.headers?.get?.('Retry-After'),
      'retry'
    );
  }

  return {
    document: data?.document || null,
  };
}

/**
 * Queries the RAG Document Assistant against the selected Ready document IDs.
 */
export async function sendRagChat({ question, documentIds, history, action, accessToken, signal }) {
  const payload = {
    question,
    documentIds,
    history,
  };
  if (typeof action === 'string' && action.trim()) {
    payload.action = action.trim();
  }

  const response = await fetch(`${RAG_BASE_URL}/chat`, {
    method: 'POST',
    signal,
    headers: buildHeaders(accessToken, {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: JSON.stringify(payload),
  });

  const data = await parseResponseJson(response);
  if (!response.ok) {
    throw createRagApiError(response.status, data, response.headers?.get?.('Retry-After'), 'chat');
  }

  return {
    answer: typeof data?.answer === 'string' ? data.answer : '',
    citations: Array.isArray(data?.citations) ? data.citations : [],
    retrievedCount: Number.isFinite(Number(data?.retrievedCount)) ? Number(data.retrievedCount) : 0,
    insufficientEvidence: Boolean(data?.insufficientEvidence),
    model: typeof data?.model === 'string' ? data.model.trim() : '',
    retrievedAt: typeof data?.retrievedAt === 'string' ? data.retrievedAt : null,
  };
}

export const askRagQuestion = sendRagChat;
