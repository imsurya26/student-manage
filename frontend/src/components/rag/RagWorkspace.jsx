import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, BookOpen, RotateCcw, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  deleteRagDocument,
  fetchRagDocumentDetail,
  fetchRagDocuments,
  fetchRagStatus,
  isProcessingStatus,
  retryRagDocument,
  sendRagChat,
  uploadRagDocuments,
} from '../../services/ragApi';
import DocumentList from './DocumentList';
import DocumentStatus from './DocumentStatus';
import DocumentUpload from './DocumentUpload';
import RagChat from './RagChat';

const POLL_INTERVAL_MS = 2000;
const HISTORY_LIMIT = 6;

function createMessageId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildHistoryPayload(messageList) {
  return messageList
    .filter(
      (msg) =>
        (msg.role === 'user' || msg.role === 'assistant') &&
        msg.status !== 'error' &&
        msg.status !== 'stopped' &&
        !msg.isLoading &&
        typeof msg.content === 'string' &&
        msg.content.trim().length > 0
    )
    .slice(-HISTORY_LIMIT)
    .map((msg) => ({
      role: msg.role,
      content: msg.content.trim(),
    }));
}

function mergeDocuments(existing, incoming) {
  if (!Array.isArray(incoming) || incoming.length === 0) {
    return existing;
  }
  const byId = new Map();
  for (const doc of existing) {
    if (doc?.id) {
      byId.set(doc.id, doc);
    }
  }
  const merged = [];
  const seen = new Set();

  for (const doc of incoming) {
    if (doc?.id) {
      byId.set(doc.id, doc);
      merged.push(doc);
      seen.add(doc.id);
    }
  }
  for (const doc of existing) {
    if (doc?.id && !seen.has(doc.id)) {
      merged.push(doc);
    }
  }
  return merged;
}

function pruneSelection(prevSelected, docs) {
  const readyIds = new Set(
    docs.filter((doc) => doc.status === 'ready').map((doc) => doc.id)
  );
  let changed = false;
  const next = new Set();
  for (const id of prevSelected) {
    if (readyIds.has(id)) {
      next.add(id);
    } else {
      changed = true;
    }
  }
  return changed ? next : prevSelected;
}

function formatFileSize(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) {
    return '0 B';
  }
  if (value < 1024) {
    return `${value} B`;
  }
  if (value < 1024 * 1024) {
    return `${(value / 1024).toFixed(1)} KB`;
  }
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export default function RagWorkspace() {
  const { accessToken, user, profile, isAuthenticated } = useAuth();
  const userKey = isAuthenticated ? user?.id || profile?.id || null : null;

  const [ragStatus, setRagStatus] = useState(null);
  const [statusLoading, setStatusLoading] = useState(() => Boolean(userKey));
  const [statusError, setStatusError] = useState('');

  const [documents, setDocuments] = useState([]);
  const [docsLoading, setDocsLoading] = useState(() => Boolean(userKey));
  const [docsError, setDocsError] = useState('');
  const [selectedIds, setSelectedIds] = useState(() => new Set());

  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadFeedback, setUploadFeedback] = useState(null);

  const [retryingId, setRetryingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);

  const [mobileKbOpen, setMobileKbOpen] = useState(false);

  const [previewDoc, setPreviewDoc] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewChunks, setPreviewChunks] = useState([]);

  const accessTokenRef = useRef(accessToken);
  const messagesRef = useRef(messages);
  const prevUserKeyRef = useRef(userKey);
  const statusAbortRef = useRef(null);
  const docsAbortRef = useRef(null);
  const pollAbortRef = useRef(null);
  const uploadAbortRef = useRef(null);
  const chatAbortRef = useRef(null);
  const previewAbortRef = useRef(null);
  const pollTimerRef = useRef(null);
  const previewCloseBtnRef = useRef(null);
  const kbCloseBtnRef = useRef(null);
  const kbToggleBtnRef = useRef(null);

  useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const abortAllRequests = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    statusAbortRef.current?.abort();
    statusAbortRef.current = null;
    docsAbortRef.current?.abort();
    docsAbortRef.current = null;
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
  }, []);

  const loadStatus = useCallback(async () => {
    const token = accessTokenRef.current;
    if (!token || !userKey) {
      return;
    }

    statusAbortRef.current?.abort();
    const controller = new AbortController();
    statusAbortRef.current = controller;
    setStatusLoading(true);
    setStatusError('');

    try {
      const nextStatus = await fetchRagStatus(token, { signal: controller.signal });
      if (statusAbortRef.current !== controller || controller.signal.aborted) {
        return;
      }
      setRagStatus(nextStatus);
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        return;
      }
      if (statusAbortRef.current === controller) {
        setStatusError(err?.message || 'Unable to verify RAG service availability.');
        setRagStatus(null);
      }
    } finally {
      if (statusAbortRef.current === controller) {
        statusAbortRef.current = null;
        setStatusLoading(false);
      }
    }
  }, [userKey]);

  const loadDocuments = useCallback(async ({ silent = false } = {}) => {
    const token = accessTokenRef.current;
    if (!token || !userKey) {
      return;
    }

    if (silent) {
      pollAbortRef.current?.abort();
    } else {
      docsAbortRef.current?.abort();
      setDocsLoading(true);
      setDocsError('');
    }

    const controller = new AbortController();
    if (silent) {
      pollAbortRef.current = controller;
    } else {
      docsAbortRef.current = controller;
    }

    try {
      const result = await fetchRagDocuments(token, { signal: controller.signal });
      if (controller.signal.aborted) {
        return;
      }
      const nextDocs = result.documents;
      setDocuments(nextDocs);
      setSelectedIds((prev) => pruneSelection(prev, nextDocs));
      if (!silent) {
        setDocsError('');
      }
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        return;
      }
      if (!silent) {
        setDocsError(err?.message || 'Unable to load your documents.');
      }
    } finally {
      if (silent && pollAbortRef.current === controller) {
        pollAbortRef.current = null;
      }
      if (!silent && docsAbortRef.current === controller) {
        docsAbortRef.current = null;
        setDocsLoading(false);
      }
    }
  }, [userKey]);

  // Wipe independent RAG session state on sign-out or user switch.
  useEffect(() => {
    if (prevUserKeyRef.current !== userKey) {
      abortAllRequests();
      prevUserKeyRef.current = userKey;
      setRagStatus(null);
      setStatusLoading(Boolean(userKey));
      setStatusError('');
      setDocuments([]);
      setDocsLoading(Boolean(userKey));
      setDocsError('');
      setSelectedIds(new Set());
      setIsUploading(false);
      setUploadProgress(0);
      setUploadFeedback(null);
      setRetryingId(null);
      setDeletingId(null);
      setMessages([]);
      setDraft('');
      setIsSending(false);
      setMobileKbOpen(false);
      setPreviewDoc(null);
      setPreviewLoading(false);
      setPreviewError('');
      setPreviewChunks([]);
    }
  }, [userKey, abortAllRequests]);

  // Initial load on mount / authenticated user change (async callbacks only).
  useEffect(() => {
    const token = accessTokenRef.current;
    if (!userKey || !token) {
      return undefined;
    }

    const statusController = new AbortController();
    const docsController = new AbortController();
    statusAbortRef.current = statusController;
    docsAbortRef.current = docsController;

    fetchRagStatus(token, { signal: statusController.signal })
      .then((nextStatus) => {
        if (statusAbortRef.current === statusController && !statusController.signal.aborted) {
          setRagStatus(nextStatus);
          setStatusError('');
        }
      })
      .catch((err) => {
        if (statusController.signal.aborted || err?.name === 'AbortError') {
          return;
        }
        if (statusAbortRef.current === statusController) {
          setStatusError(err?.message || 'Unable to verify RAG service availability.');
          setRagStatus(null);
        }
      })
      .finally(() => {
        if (statusAbortRef.current === statusController) {
          statusAbortRef.current = null;
          setStatusLoading(false);
        }
      });

    fetchRagDocuments(token, { signal: docsController.signal })
      .then((result) => {
        if (docsAbortRef.current === docsController && !docsController.signal.aborted) {
          const nextDocs = result.documents;
          setDocuments(nextDocs);
          setSelectedIds((prev) => pruneSelection(prev, nextDocs));
          setDocsError('');
        }
      })
      .catch((err) => {
        if (docsController.signal.aborted || err?.name === 'AbortError') {
          return;
        }
        if (docsAbortRef.current === docsController) {
          setDocsError(err?.message || 'Unable to load your documents.');
        }
      })
      .finally(() => {
        if (docsAbortRef.current === docsController) {
          docsAbortRef.current = null;
          setDocsLoading(false);
        }
      });

    return () => {
      abortAllRequests();
    };
  }, [userKey, abortAllRequests]);

  const hasProcessingDocs = useMemo(
    () => documents.some((doc) => isProcessingStatus(doc.status)),
    [documents]
  );

  // Poll every 2s ONLY while any document is in uploading/extracting/chunking/indexing.
  useEffect(() => {
    if (!userKey || !hasProcessingDocs) {
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return undefined;
    }

    let cancelled = false;
    const scheduleNext = () => {
      pollTimerRef.current = setTimeout(async () => {
        if (cancelled) {
          return;
        }
        await loadDocuments({ silent: true });
        if (!cancelled) {
          scheduleNext();
        }
      }, POLL_INTERVAL_MS);
    };

    scheduleNext();

    return () => {
      cancelled = true;
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
    };
  }, [userKey, hasProcessingDocs, loadDocuments]);

  // Escape closes preview modal first, or mobile Knowledge Base drawer.
  useEffect(() => {
    if (!previewDoc && !mobileKbOpen) {
      return undefined;
    }

    function handleKeyDown(event) {
      if (event.key !== 'Escape') {
        return;
      }
      if (previewDoc) {
        event.preventDefault();
        closePreview();
      } else if (mobileKbOpen) {
        event.preventDefault();
        setMobileKbOpen(false);
        kbToggleBtnRef.current?.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  });

  useEffect(() => {
    if (previewDoc) {
      requestAnimationFrame(() => {
        previewCloseBtnRef.current?.focus();
      });
    }
  }, [previewDoc]);

  useEffect(() => {
    if (mobileKbOpen) {
      requestAnimationFrame(() => {
        kbCloseBtnRef.current?.focus();
      });
    }
  }, [mobileKbOpen]);

  function closePreview() {
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    setPreviewDoc(null);
    setPreviewLoading(false);
    setPreviewError('');
    setPreviewChunks([]);
  }

  async function handlePreview(doc) {
    const token = accessTokenRef.current;
    if (!token || !doc?.id) {
      return;
    }

    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;

    setPreviewDoc(doc);
    setPreviewLoading(true);
    setPreviewError('');
    setPreviewChunks([]);

    try {
      const detail = await fetchRagDocumentDetail(doc.id, token, { signal: controller.signal });
      if (previewAbortRef.current !== controller || controller.signal.aborted) {
        return;
      }
      if (detail.document) {
        setPreviewDoc(detail.document);
      }
      setPreviewChunks(detail.previewChunks);
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        return;
      }
      if (previewAbortRef.current === controller) {
        setPreviewError(err?.message || 'Unable to load document preview.');
      }
    } finally {
      if (previewAbortRef.current === controller) {
        previewAbortRef.current = null;
        setPreviewLoading(false);
      }
    }
  }

  async function handleUploadFiles(validFiles, localRejected = []) {
    const token = accessTokenRef.current;
    if (!token) {
      setUploadFeedback({
        type: 'error',
        message: 'Your session has expired. Please sign in again.',
        skippedDuplicates: [],
        rejected: localRejected,
      });
      return;
    }

    if (!validFiles || validFiles.length === 0) {
      setUploadFeedback({
        type: 'error',
        message: 'No files were uploaded.',
        skippedDuplicates: [],
        rejected: localRejected,
      });
      return;
    }

    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;

    setIsUploading(true);
    setUploadProgress(0);
    setUploadFeedback(null);

    try {
      const result = await uploadRagDocuments({
        files: validFiles,
        accessToken: token,
        onProgress: setUploadProgress,
        signal: controller.signal,
      });

      if (controller.signal.aborted) {
        return;
      }

      const uploadedCount = result.documents.length;
      const allRejected = [...localRejected, ...result.rejected];
      const skipped = result.skippedDuplicates;

      if (uploadedCount > 0) {
        setDocuments((prev) => mergeDocuments(prev, result.documents));
        loadDocuments({ silent: true });
      }

      const hasIssues = allRejected.length > 0 || skipped.length > 0;
      let message = '';
      if (uploadedCount > 0) {
        message = `${uploadedCount} ${uploadedCount === 1 ? 'file' : 'files'} queued for indexing.`;
      } else if (skipped.length > 0 && allRejected.length === 0) {
        message = 'All selected files were already uploaded.';
      } else {
        message = 'No new files could be uploaded.';
      }

      setUploadFeedback({
        type: uploadedCount > 0 && !hasIssues ? 'success' : uploadedCount > 0 ? 'warning' : 'error',
        message,
        skippedDuplicates: skipped,
        rejected: allRejected,
      });
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        return;
      }
      const combinedRejected = [...localRejected, ...(err?.rejected || [])];
      const skipped = err?.skippedDuplicates || [];
      setUploadFeedback({
        type: 'error',
        message: err?.message || 'Upload failed. Please try again.',
        skippedDuplicates: skipped,
        rejected: combinedRejected,
      });
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
        setIsUploading(false);
        setUploadProgress(0);
      }
    }
  }

  async function handleRetryDoc(doc) {
    const token = accessTokenRef.current;
    if (!token || !doc?.id || retryingId) {
      return;
    }

    setRetryingId(doc.id);
    setUploadFeedback(null);

    try {
      const result = await retryRagDocument(doc.id, token);
      if (result.document) {
        setDocuments((prev) =>
          prev.map((item) => (item.id === doc.id ? result.document : item))
        );
      }
      await loadDocuments({ silent: true });
      setUploadFeedback({
        type: 'success',
        message: `Retry queued for ${doc.filename}.`,
        skippedDuplicates: [],
        rejected: [],
      });
    } catch (err) {
      if (err?.status === 409) {
        setDocuments((prev) =>
          prev.map((item) => (item.id === doc.id ? { ...item, can_retry: false } : item))
        );
      }
      setUploadFeedback({
        type: 'error',
        message: err?.message || `Unable to retry ${doc.filename}.`,
        skippedDuplicates: [],
        rejected: [],
      });
    } finally {
      setRetryingId(null);
    }
  }

  async function handleDeleteDoc(doc) {
    const token = accessTokenRef.current;
    if (!token || !doc?.id || deletingId) {
      return;
    }

    setDeletingId(doc.id);
    try {
      await deleteRagDocument(doc.id, token);
      setDocuments((prev) => prev.filter((item) => item.id !== doc.id));
      setSelectedIds((prev) => {
        if (!prev.has(doc.id)) {
          return prev;
        }
        const next = new Set(prev);
        next.delete(doc.id);
        return next;
      });
      if (previewDoc?.id === doc.id) {
        closePreview();
      }
    } catch (err) {
      setUploadFeedback({
        type: 'error',
        message: err?.message || `Unable to delete ${doc.filename}.`,
        skippedDuplicates: [],
        rejected: [],
      });
    } finally {
      setDeletingId(null);
    }
  }

  function handleToggleSelect(docId) {
    const doc = documents.find((item) => item.id === docId);
    if (!doc || doc.status !== 'ready') {
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) {
        next.delete(docId);
      } else {
        next.add(docId);
      }
      return next;
    });
  }

  function handleSelectAllReady() {
    setSelectedIds(
      new Set(documents.filter((doc) => doc.status === 'ready').map((doc) => doc.id))
    );
  }

  function handleClearSelection() {
    setSelectedIds(new Set());
  }

  function updateAssistantMessage(assistantId, updater) {
    setMessages((prev) =>
      prev.map((msg) => (msg.id === assistantId ? updater(msg) : msg))
    );
  }

  function handleStopChat() {
    if (chatAbortRef.current) {
      chatAbortRef.current.abort();
      chatAbortRef.current = null;
    }
  }

  async function executeChatTurn({ question, history, assistantId, docIds, action = '' }) {
    const token = accessTokenRef.current;
    if (!token) {
      updateAssistantMessage(assistantId, (msg) => ({
        ...msg,
        isLoading: false,
        status: 'error',
        errorMessage: 'Your session has expired. Please sign in again.',
        canRetry: false,
      }));
      return;
    }

    handleStopChat();
    const controller = new AbortController();
    chatAbortRef.current = controller;
    setIsSending(true);

    try {
      const result = await sendRagChat({
        question,
        documentIds: docIds,
        history,
        action,
        accessToken: token,
        signal: controller.signal,
      });

      if (chatAbortRef.current !== controller || controller.signal.aborted) {
        return;
      }

      updateAssistantMessage(assistantId, (msg) => ({
        ...msg,
        content: result.answer,
        citations: result.citations,
        retrievedCount: result.retrievedCount,
        insufficientEvidence: result.insufficientEvidence,
        model: result.model,
        retrievedAt: result.retrievedAt,
        isLoading: false,
        status: 'complete',
        errorMessage: '',
        canRetry: false,
      }));
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        updateAssistantMessage(assistantId, (msg) => ({
          ...msg,
          isLoading: false,
          status: 'stopped',
          canRetry: true,
        }));
        return;
      }

      if (chatAbortRef.current === controller) {
        const isAuthFailure = err?.status === 401 || err?.status === 403;
        updateAssistantMessage(assistantId, (msg) => ({
          ...msg,
          isLoading: false,
          status: 'error',
          errorMessage: err?.message || 'Unable to generate an answer right now.',
          canRetry: !isAuthFailure && err?.retryable !== false,
        }));
      }
    } finally {
      if (chatAbortRef.current === controller) {
        chatAbortRef.current = null;
        setIsSending(false);
      }
    }
  }

  async function handleSendQuestion(rawText, action = '') {
    const question = (typeof rawText === 'string' ? rawText : draft).trim();
    const safeAction = typeof action === 'string' ? action.trim() : '';
    const readyDocIds = documents
      .filter((doc) => doc.status === 'ready' && selectedIds.has(doc.id))
      .map((doc) => doc.id);

    if (!question || isSending || ragStatus?.configured !== true || readyDocIds.length === 0) {
      return;
    }

    const history = buildHistoryPayload(messagesRef.current);

    const userMessage = {
      id: createMessageId('rag-user'),
      role: 'user',
      content: question,
      action: safeAction,
      createdAt: Date.now(),
      status: 'complete',
    };

    const assistantId = createMessageId('rag-assistant');
    const assistantPlaceholder = {
      id: assistantId,
      role: 'assistant',
      content: '',
      citations: [],
      retrievedCount: 0,
      insufficientEvidence: false,
      createdAt: Date.now(),
      status: 'loading',
      isLoading: true,
    };

    setDraft('');
    setMessages((prev) => [...prev, userMessage, assistantPlaceholder]);

    await executeChatTurn({
      question,
      history,
      assistantId,
      docIds: readyDocIds,
      action: safeAction,
    });
  }

  async function handleRetryMessage(assistantId) {
    if (isSending || ragStatus?.configured !== true) {
      return;
    }
    const readyDocIds = documents
      .filter((doc) => doc.status === 'ready' && selectedIds.has(doc.id))
      .map((doc) => doc.id);
    if (readyDocIds.length === 0) {
      return;
    }

    const current = messagesRef.current;
    const targetIndex = current.findIndex((msg) => msg.id === assistantId);
    if (targetIndex <= 0) {
      return;
    }

    let userIndex = -1;
    for (let i = targetIndex - 1; i >= 0; i -= 1) {
      if (current[i].role === 'user') {
        userIndex = i;
        break;
      }
    }
    if (userIndex === -1) {
      return;
    }

    const question = current[userIndex].content.trim();
    const action = current[userIndex].action || '';
    const history = buildHistoryPayload(current.slice(0, userIndex));

    updateAssistantMessage(assistantId, (msg) => ({
      ...msg,
      content: '',
      citations: [],
      retrievedCount: 0,
      insufficientEvidence: false,
      status: 'loading',
      isLoading: true,
      errorMessage: '',
      canRetry: false,
    }));

    await executeChatTurn({
      question,
      history,
      assistantId,
      docIds: readyDocIds,
      action,
    });
  }

  function handleNewChat() {
    handleStopChat();
    setIsSending(false);
    setMessages([]);
    setDraft('');
  }

  if (!isAuthenticated || !userKey) {
    return null;
  }

  const readyCount = documents.filter((doc) => doc.status === 'ready').length;
  const selectedReadyCount = documents.filter(
    (doc) => doc.status === 'ready' && selectedIds.has(doc.id)
  ).length;

  return (
    <div className="smd-rag-workspace">
      <div className="smd-rag-mobile-bar">
        <button
          ref={kbToggleBtnRef}
          type="button"
          className="smd-btn smd-btn--secondary smd-rag-mobile-toggle"
          aria-expanded={mobileKbOpen}
          aria-controls="smd-rag-kb-panel"
          onClick={() => setMobileKbOpen((prev) => !prev)}
        >
          <BookOpen size={16} strokeWidth={2} aria-hidden="true" />
          <span>Knowledge Base ({documents.length})</span>
        </button>
        <span
          className={
            selectedReadyCount > 0
              ? 'smd-rag-count-badge smd-rag-count-badge--active'
              : 'smd-rag-count-badge'
          }
        >
          {selectedReadyCount} selected
        </span>
      </div>

      {mobileKbOpen && (
        <div
          className="smd-rag-drawer-backdrop"
          aria-hidden="true"
          onClick={() => {
            setMobileKbOpen(false);
            kbToggleBtnRef.current?.focus();
          }}
        />
      )}

      <div className="smd-rag-layout">
        <aside
          id="smd-rag-kb-panel"
          aria-label="Knowledge Base"
          className={
            mobileKbOpen
              ? 'smd-rag-kb smd-rag-kb--open'
              : 'smd-rag-kb'
          }
        >
          <div className="smd-rag-kb__header">
            <div className="smd-rag-kb__title-group">
              <h2 className="smd-rag-kb__title">Knowledge Base</h2>
              <p className="smd-rag-kb__subtitle">
                Upload and select documents to ground answers.
              </p>
            </div>
            <button
              ref={kbCloseBtnRef}
              type="button"
              className="smd-chat-icon-btn smd-rag-kb__close"
              aria-label="Close Knowledge Base drawer"
              onClick={() => {
                setMobileKbOpen(false);
                kbToggleBtnRef.current?.focus();
              }}
            >
              <X size={18} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>

          <div className="smd-rag-kb__body">
            <DocumentUpload
              statusConfig={ragStatus}
              disabled={!userKey}
              isUploading={isUploading}
              uploadProgress={uploadProgress}
              uploadFeedback={uploadFeedback}
              onDismissFeedback={() => setUploadFeedback(null)}
              onUploadFiles={handleUploadFiles}
            />

            <DocumentList
              documents={documents}
              selectedIds={selectedIds}
              isLoading={docsLoading}
              loadError={docsError}
              onRetryLoad={() => loadDocuments({ silent: false })}
              onToggleSelect={handleToggleSelect}
              onSelectAllReady={handleSelectAllReady}
              onClearSelection={handleClearSelection}
              onPreview={handlePreview}
              onRetryDoc={handleRetryDoc}
              onDeleteDoc={handleDeleteDoc}
              retryingId={retryingId}
              deletingId={deletingId}
            />
          </div>
        </aside>

        <div className="smd-rag-chat-col">
          <RagChat
            messages={messages}
            draft={draft}
            onDraftChange={setDraft}
            onSend={handleSendQuestion}
            onStop={handleStopChat}
            onRetryMessage={handleRetryMessage}
            onNewChat={handleNewChat}
            isSending={isSending}
            selectedCount={selectedReadyCount}
            readyCount={readyCount}
            ragConfigured={ragStatus ? ragStatus.configured : null}
            ragModel={ragStatus?.groqModel || ''}
            statusLoading={statusLoading}
            statusError={statusError}
            onRetryStatus={loadStatus}
            onOpenKnowledgeBase={() => setMobileKbOpen(true)}
          />
        </div>
      </div>

      {previewDoc && (
        <div
          className="smd-modal-backdrop smd-rag-preview-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              closePreview();
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="smd-rag-preview-title"
            className="smd-modal smd-rag-preview-modal"
          >
            <div className="smd-modal__header">
              <div className="smd-rag-preview-head">
                <h2 id="smd-rag-preview-title" className="smd-modal__title">
                  {previewDoc.filename}
                </h2>
                <div className="smd-rag-preview-meta">
                  <DocumentStatus status={previewDoc.status} />
                  <span>{formatFileSize(previewDoc.file_size)}</span>
                  {previewDoc.parser_used && <span>Parser: {previewDoc.parser_used}</span>}
                  {Number(previewDoc.chunk_count) > 0 && (
                    <span>{previewDoc.chunk_count} indexed chunks</span>
                  )}
                </div>
              </div>
              <button
                ref={previewCloseBtnRef}
                type="button"
                className="smd-modal__close"
                onClick={closePreview}
                aria-label="Close document preview"
              >
                <X size={18} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>

            <div className="smd-modal__body smd-rag-preview-body">
              {previewLoading && (
                <div className="smd-rag-docs__state" role="status" aria-live="polite">
                  <span className="smd-spinner smd-rag-spinner" aria-hidden="true" />
                  <span>Loading indexed chunks…</span>
                </div>
              )}

              {previewError && !previewLoading && (
                <div className="smd-rag-docs__state smd-rag-docs__state--error" role="alert">
                  <AlertCircle size={18} strokeWidth={2} aria-hidden="true" />
                  <p>{previewError}</p>
                  <button
                    type="button"
                    className="smd-btn smd-btn--secondary smd-btn--sm"
                    onClick={() => handlePreview(previewDoc)}
                  >
                    <RotateCcw size={14} strokeWidth={2} aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                </div>
              )}

              {!previewLoading && !previewError && previewChunks.length === 0 && (
                <p className="smd-modal__description">
                  No preview chunks are available for this document.
                </p>
              )}

              {!previewLoading && !previewError && previewChunks.length > 0 && (
                <ul className="smd-rag-chunk-list">
                  {previewChunks.map((chunk, idx) => (
                    <li key={chunk.id || `${chunk.chunk_index ?? idx}`} className="smd-rag-chunk">
                      <div className="smd-rag-chunk__head">
                        <span className="smd-rag-chunk__index">
                          Chunk {(chunk.chunk_index ?? idx) + 1}
                        </span>
                        {chunk.source_label && (
                          <span className="smd-rag-chunk__label">{chunk.source_label}</span>
                        )}
                      </div>
                      <p className="smd-rag-chunk__content">{chunk.content}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="smd-modal__footer">
              <button type="button" className="smd-btn smd-btn--secondary" onClick={closePreview}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
