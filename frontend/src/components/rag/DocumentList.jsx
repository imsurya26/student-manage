import { useState } from 'react';
import {
  AlertCircle,
  Eye,
  File,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Presentation,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import DocumentStatus from './DocumentStatus';

function getFileIcon(doc) {
  const ext = String(doc?.file_ext || doc?.filename?.split('.').pop() || '')
    .toLowerCase()
    .replace(/^\./, '');
  const mime = String(doc?.mime_type || '').toLowerCase();

  if (['xlsx', 'xls', 'csv', 'tsv'].includes(ext) || mime.includes('spreadsheet') || mime.includes('csv')) {
    return FileSpreadsheet;
  }
  if (['pptx', 'odp', 'ppt'].includes(ext) || mime.includes('presentation')) {
    return Presentation;
  }
  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext) || mime.startsWith('image/')) {
    return ImageIcon;
  }
  if (
    ['json', 'xml', 'yaml', 'yml', 'html', 'htm', 'js', 'jsx', 'ts', 'tsx', 'py', 'java', 'c', 'cpp', 'h', 'css', 'sql', 'sh', 'go', 'rs'].includes(ext)
  ) {
    return FileCode2;
  }
  if (['pdf', 'doc', 'docx', 'txt', 'md', 'rtf', 'odt'].includes(ext) || mime.includes('pdf') || mime.startsWith('text/')) {
    return FileText;
  }
  return File;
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

function formatTimestamp(iso) {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return '';
  }
}

function formatUnitCount(doc) {
  const count = Number(doc?.page_or_section_count);
  if (!Number.isFinite(count) || count <= 0) {
    return '';
  }
  const ext = String(doc?.file_ext || '').toLowerCase().replace(/^\./, '');
  if (ext === 'pdf') {
    return `${count} ${count === 1 ? 'page' : 'pages'}`;
  }
  if (ext === 'pptx' || ext === 'odp' || ext === 'ppt') {
    return `${count} ${count === 1 ? 'slide' : 'slides'}`;
  }
  if (ext === 'xlsx' || ext === 'xls') {
    return `${count} ${count === 1 ? 'sheet' : 'sheets'}`;
  }
  return `${count} ${count === 1 ? 'section' : 'sections'}`;
}

export default function DocumentList({
  documents,
  selectedIds,
  isLoading,
  loadError,
  onRetryLoad,
  onToggleSelect,
  onSelectAllReady,
  onClearSelection,
  onPreview,
  onRetryDoc,
  onDeleteDoc,
  retryingId,
  deletingId,
}) {
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const readyDocs = documents.filter((doc) => doc.status === 'ready');
  const selectedCount = readyDocs.filter((doc) => selectedIds.has(doc.id)).length;
  const allReadySelected = readyDocs.length > 0 && selectedCount === readyDocs.length;

  async function handleConfirmDelete(doc) {
    await onDeleteDoc(doc);
    setConfirmDeleteId((prev) => (prev === doc.id ? null : prev));
  }

  return (
    <section className="smd-rag-docs" aria-label="Uploaded documents">
      <div className="smd-rag-docs__toolbar">
        <div className="smd-rag-docs__summary">
          <span className="smd-rag-docs__heading">Documents</span>
          <span className="smd-rag-docs__count">
            {readyDocs.length} ready of {documents.length}
          </span>
        </div>

        <div className="smd-rag-docs__bulk">
          <button
            type="button"
            className="smd-rag-text-btn"
            onClick={onSelectAllReady}
            disabled={readyDocs.length === 0 || allReadySelected}
          >
            Select All
          </button>
          <button
            type="button"
            className="smd-rag-text-btn"
            onClick={onClearSelection}
            disabled={selectedCount === 0}
          >
            Clear
          </button>
        </div>
      </div>

      {isLoading && documents.length === 0 && (
        <div className="smd-rag-docs__state" role="status" aria-live="polite">
          <span className="smd-spinner smd-rag-spinner" aria-hidden="true" />
          <span>Loading documents…</span>
        </div>
      )}

      {loadError && documents.length === 0 && !isLoading && (
        <div className="smd-rag-docs__state smd-rag-docs__state--error" role="alert">
          <AlertCircle size={18} strokeWidth={2} aria-hidden="true" />
          <p>{loadError}</p>
          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={onRetryLoad}>
            <RotateCcw size={14} strokeWidth={2} aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {!isLoading && !loadError && documents.length === 0 && (
        <div className="smd-rag-docs__empty">
          <p className="smd-rag-docs__empty-title">No documents yet</p>
          <p className="smd-rag-docs__empty-text">
            Upload files above to extract, index, and query them with citations.
          </p>
        </div>
      )}

      {documents.length > 0 && (
        <ul className="smd-rag-doc-list">
          {documents.map((doc) => {
            const Icon = getFileIcon(doc);
            const isReady = doc.status === 'ready';
            const isChecked = isReady && selectedIds.has(doc.id);
            const isRetrying = retryingId === doc.id;
            const isDeleting = deletingId === doc.id;
            const isConfirming = confirmDeleteId === doc.id;
            const unitLabel = formatUnitCount(doc);
            const chunkCount = Number(doc.chunk_count);
            const chunkLabel = Number.isFinite(chunkCount) && chunkCount > 0
              ? `${chunkCount} ${chunkCount === 1 ? 'chunk' : 'chunks'}`
              : '';
            const timestampLabel = formatTimestamp(doc.created_at);
            const canPreview = isReady || (Number.isFinite(chunkCount) && chunkCount > 0);
            const checkboxId = `smd-rag-select-${doc.id}`;

            return (
              <li
                key={doc.id}
                className={isChecked ? 'smd-rag-doc smd-rag-doc--selected' : 'smd-rag-doc'}
              >
                <div className="smd-rag-doc__top">
                  <div className="smd-rag-doc__check-wrap">
                    <input
                      id={checkboxId}
                      type="checkbox"
                      className="smd-rag-checkbox"
                      checked={isChecked}
                      disabled={!isReady}
                      aria-label={
                        isReady
                          ? `Select ${doc.filename} for chat`
                          : `${doc.filename} cannot be selected until ready`
                      }
                      onChange={() => onToggleSelect(doc.id)}
                    />
                  </div>

                  <div className="smd-rag-doc__icon" aria-hidden="true">
                    <Icon size={17} strokeWidth={1.9} />
                  </div>

                  <div className="smd-rag-doc__main">
                    <label
                      htmlFor={isReady ? checkboxId : undefined}
                      className={isReady ? 'smd-rag-doc__name smd-rag-doc__name--selectable' : 'smd-rag-doc__name'}
                      title={doc.filename}
                    >
                      {doc.filename}
                    </label>
                    <div className="smd-rag-doc__status-row">
                      <DocumentStatus status={doc.status} />
                    </div>
                  </div>
                </div>

                <div className="smd-rag-doc__meta">
                  <span>{formatFileSize(doc.file_size)}</span>
                  {timestampLabel && <span>{timestampLabel}</span>}
                  {unitLabel && <span>{unitLabel}</span>}
                  {chunkLabel && <span>{chunkLabel}</span>}
                </div>

                {(doc.status === 'failed' || doc.status === 'unsupported') && doc.error_message && (
                  <p className="smd-rag-doc__error">{doc.error_message}</p>
                )}

                {doc.status === 'failed' && !doc.can_retry && (
                  <p className="smd-rag-doc__retry-note">
                    Temporary file expired. Re-upload this file to index it again.
                  </p>
                )}

                <div className="smd-rag-doc__actions">
                  {canPreview && (
                    <button
                      type="button"
                      className="smd-rag-doc-btn"
                      onClick={() => onPreview(doc)}
                      aria-label={`Preview indexed chunks for ${doc.filename}`}
                    >
                      <Eye size={13} strokeWidth={2} aria-hidden="true" />
                      <span>Preview</span>
                    </button>
                  )}

                  {doc.status === 'failed' && (
                    <button
                      type="button"
                      className="smd-rag-doc-btn"
                      disabled={!doc.can_retry || isRetrying || isDeleting}
                      title={
                        doc.can_retry
                          ? 'Retry indexing this document'
                          : 'Temporary file expired; re-upload this document to retry'
                      }
                      onClick={() => onRetryDoc(doc)}
                    >
                      {isRetrying ? (
                        <span className="smd-spinner smd-rag-spinner" aria-hidden="true" />
                      ) : (
                        <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
                      )}
                      <span>{isRetrying ? 'Retrying…' : 'Retry'}</span>
                    </button>
                  )}

                  {isConfirming ? (
                    <div
                      className="smd-rag-doc__confirm"
                      role="group"
                      aria-label={`Confirm deleting ${doc.filename}`}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' && !isDeleting) {
                          setConfirmDeleteId(null);
                        }
                      }}
                    >
                      <span className="smd-rag-doc__confirm-text">Delete?</span>
                      <button
                        type="button"
                        className="smd-rag-doc-btn smd-rag-doc-btn--danger"
                        disabled={isDeleting}
                        onClick={() => handleConfirmDelete(doc)}
                      >
                        {isDeleting ? 'Deleting…' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        className="smd-rag-doc-btn"
                        disabled={isDeleting}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="smd-rag-doc-btn smd-rag-doc-btn--danger-ghost"
                      disabled={isDeleting}
                      aria-label={`Delete ${doc.filename}`}
                      onClick={() => setConfirmDeleteId(doc.id)}
                    >
                      <Trash2 size={13} strokeWidth={2} aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
