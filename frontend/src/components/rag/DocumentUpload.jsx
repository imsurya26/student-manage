import { useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, Upload, X } from 'lucide-react';

const FORMAT_GROUPS = [
  'PDF, DOCX, TXT, MD, RTF, ODT',
  'XLSX, XLS, CSV, TSV',
  'PPTX, ODP',
  'PNG, JPG, JPEG, WEBP (OCR)',
  'JSON, XML, YAML, HTML, source code',
];

export default function DocumentUpload({
  statusConfig,
  disabled,
  isUploading,
  uploadProgress,
  uploadFeedback,
  onDismissFeedback,
  onUploadFiles,
}) {
  const inputRef = useRef(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);

  const maxFileSizeMb = statusConfig?.maxFileSizeMb ?? 20;
  const maxFilesPerUpload = statusConfig?.maxFilesPerUpload ?? 10;

  const acceptAttr = useMemo(() => {
    const exts = statusConfig?.supportedExtensions;
    if (!Array.isArray(exts) || exts.length === 0) {
      return undefined;
    }
    return exts
      .map((ext) => (ext.startsWith('.') ? ext : `.${ext}`))
      .join(',');
  }, [statusConfig?.supportedExtensions]);

  const controlsDisabled = disabled || isUploading;

  function openFilePicker() {
    if (controlsDisabled) {
      return;
    }
    inputRef.current?.click();
  }

  function processSelectedFiles(fileList) {
    if (controlsDisabled || !fileList || fileList.length === 0) {
      return;
    }

    const rawFiles = Array.from(fileList);
    const localRejected = [];
    const maxBytes = maxFileSizeMb * 1024 * 1024;

    if (rawFiles.length > maxFilesPerUpload) {
      onUploadFiles([], [
        {
          filename: `${rawFiles.length} files selected`,
          status: 'rejected',
          message: `You can upload up to ${maxFilesPerUpload} files at a time.`,
        },
      ]);
      return;
    }

    const validFiles = [];
    for (const file of rawFiles) {
      if (file.size === 0) {
        localRejected.push({
          filename: file.name,
          status: 'rejected',
          message: 'File is empty.',
        });
      } else if (file.size > maxBytes) {
        localRejected.push({
          filename: file.name,
          status: 'rejected',
          message: `Exceeds the ${maxFileSizeMb} MB limit.`,
        });
      } else {
        validFiles.push(file);
      }
    }

    onUploadFiles(validFiles, localRejected);
  }

  function handleInputChange(event) {
    processSelectedFiles(event.target.files);
    event.target.value = '';
  }

  function handleDragEnter(event) {
    event.preventDefault();
    event.stopPropagation();
    if (controlsDisabled) {
      return;
    }
    dragDepthRef.current += 1;
    setIsDragging(true);
  }

  function handleDragOver(event) {
    event.preventDefault();
    event.stopPropagation();
    if (!controlsDisabled && event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
  }

  function handleDragLeave(event) {
    event.preventDefault();
    event.stopPropagation();
    if (controlsDisabled) {
      return;
    }
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  }

  function handleDrop(event) {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (controlsDisabled) {
      return;
    }
    processSelectedFiles(event.dataTransfer?.files);
  }

  const dropzoneClass = isDragging
    ? 'smd-rag-dropzone smd-rag-dropzone--active'
    : controlsDisabled
      ? 'smd-rag-dropzone smd-rag-dropzone--disabled'
      : 'smd-rag-dropzone';

  return (
    <section className="smd-rag-upload" aria-label="Upload documents">
      <div
        className={dropzoneClass}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={acceptAttr}
          className="sr-only"
          tabIndex={-1}
          aria-label="Choose files to upload"
          onChange={handleInputChange}
          disabled={controlsDisabled}
        />

        <div className="smd-rag-dropzone__icon" aria-hidden="true">
          <Upload size={20} strokeWidth={1.9} />
        </div>

        <div className="smd-rag-dropzone__copy">
          <p className="smd-rag-dropzone__title">
            {isDragging ? 'Drop files to upload' : 'Add documents to Knowledge Base'}
          </p>
          <p className="smd-rag-dropzone__hint">
            Drag and drop files here, or browse. Up to {maxFilesPerUpload} files, {maxFileSizeMb} MB each.
          </p>
        </div>

        <button
          type="button"
          className="smd-btn smd-btn--primary smd-btn--sm"
          onClick={openFilePicker}
          disabled={controlsDisabled}
        >
          <Upload size={15} strokeWidth={2} aria-hidden="true" />
          <span>{isUploading ? 'Uploading…' : 'Upload Files'}</span>
        </button>

        {isUploading && (
          <div className="smd-rag-progress">
            <div className="smd-rag-progress__meta">
              <span>Uploading files</span>
              <span className="smd-rag-progress__pct">{uploadProgress}%</span>
            </div>
            <div
              className="smd-rag-progress__track"
              role="progressbar"
              aria-label="Upload progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={uploadProgress}
            >
              <div
                className="smd-rag-progress__fill"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
          </div>
        )}
      </div>

      <p className="smd-rag-formats">
        Supported: {FORMAT_GROUPS.join('; ')}.
      </p>

      <div className="smd-rag-privacy">
        <Info size={14} strokeWidth={2} aria-hidden="true" />
        <p>
          Retrieved excerpts are sent to Groq for answer generation; embeddings &amp; OCR run locally. Originals are deleted after indexing.
        </p>
      </div>

      {uploadFeedback && (
        <div
          className={`smd-rag-feedback smd-rag-feedback--${uploadFeedback.type || 'info'}`}
          role={uploadFeedback.type === 'error' ? 'alert' : 'status'}
          aria-live="polite"
        >
          <div className="smd-rag-feedback__head">
            <span className="smd-rag-feedback__lead">
              {uploadFeedback.type === 'success' ? (
                <CheckCircle2 size={15} strokeWidth={2} aria-hidden="true" />
              ) : (
                <AlertCircle size={15} strokeWidth={2} aria-hidden="true" />
              )}
              <span>{uploadFeedback.message}</span>
            </span>
            {onDismissFeedback && (
              <button
                type="button"
                className="smd-rag-feedback__close"
                aria-label="Dismiss upload message"
                onClick={onDismissFeedback}
              >
                <X size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>

          {Array.isArray(uploadFeedback.skippedDuplicates) &&
            uploadFeedback.skippedDuplicates.length > 0 && (
              <div className="smd-rag-feedback__group">
                <p className="smd-rag-feedback__label">Skipped duplicates</p>
                <ul className="smd-rag-feedback__list">
                  {uploadFeedback.skippedDuplicates.map((item, idx) => (
                    <li key={`${item.filename || 'dup'}-${idx}`}>
                      <strong>{item.filename || 'File'}</strong>: {item.message || item.reason || 'Already uploaded.'}
                    </li>
                  ))}
                </ul>
              </div>
            )}

          {Array.isArray(uploadFeedback.rejected) && uploadFeedback.rejected.length > 0 && (
            <div className="smd-rag-feedback__group">
              <p className="smd-rag-feedback__label">Rejected files</p>
              <ul className="smd-rag-feedback__list">
                {uploadFeedback.rejected.map((item, idx) => (
                  <li key={`${item.filename || 'rej'}-${idx}`}>
                    <strong>{item.filename || 'File'}</strong>: {item.message || item.reason || 'Could not be uploaded.'}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
