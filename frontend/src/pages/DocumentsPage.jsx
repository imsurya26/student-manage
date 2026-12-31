import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  FileText,
  Info,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../services/sisApi';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const CATEGORIES = [
  { value: 'id_proof', label: 'ID Proof' },
  { value: 'transcript', label: 'Transcript' },
  { value: 'certificate', label: 'Certificate' },
  { value: 'admission', label: 'Admission Record' },
  { value: 'fee_receipt', label: 'Fee Receipt' },
  { value: 'general', label: 'General' },
];

function extractList(data, ...keys) {
  if (Array.isArray(data)) {
    return data;
  }
  for (const key of keys) {
    if (Array.isArray(data?.[key])) {
      return data[key];
    }
  }
  return Array.isArray(data?.items) ? data.items : Array.isArray(data?.data) ? data.data : [];
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) {
    return '0 B';
  }
  if (value < 1024) {
    return `${value} B`;
  }
  if (value < 1024 * 1024) {
    return `${(value / 1024).toFixed(1)} KB`;
  }
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

export default function DocumentsPage() {
  const { isAdmin, accessToken } = useAuth();

  const [documents, setDocuments] = useState([]);
  const [students, setStudents] = useState([]);
  const [studentFilter, setStudentFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadStudentId, setUploadStudentId] = useState('');
  const [uploadCategory, setUploadCategory] = useState('general');
  const [uploadFile, setUploadFile] = useState(null);
  const [uploading, setUploading] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const loadData = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const qs = studentFilter ? `?studentId=${encodeURIComponent(studentFilter)}` : '';
        const [dRes, sRes] = await Promise.all([
          apiFetch(`/api/documents${qs}`, { accessToken, signal }),
          isAdmin ? apiFetch('/students', { accessToken, signal }).catch(() => []) : Promise.resolve([]),
        ]);
        if (signal?.aborted) {
          return;
        }
        const nextStudents = extractList(sRes, 'students');
        setDocuments(extractList(dRes, 'documents', 'student_documents'));
        setStudents(nextStudents);
        setUploadStudentId((prev) => prev || (nextStudents[0]?.id ? String(nextStudents[0].id) : ''));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err?.message || 'Unable to load student documents.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [accessToken, isAdmin, studentFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const studentMap = useMemo(() => new Map(students.map((s) => [Number(s.id), s])), [students]);

  async function handleUpload(event) {
    event.preventDefault();
    if (!uploadFile) {
      setFeedback({ type: 'error', message: 'Please choose a file to upload.' });
      return;
    }
    if (uploadFile.size > MAX_FILE_BYTES) {
      setFeedback({ type: 'error', message: 'File exceeds the 10 MB size limit.' });
      return;
    }

    setUploading(true);
    setFeedback(null);
    try {
      const formData = new FormData();
      formData.append('student_id', uploadStudentId);
      formData.append('category', uploadCategory);
      formData.append('file', uploadFile);

      await apiFetch('/api/documents', {
        method: 'POST',
        body: formData,
        isFormData: true,
        accessToken,
      });

      setUploadOpen(false);
      setUploadFile(null);
      setFeedback({ type: 'success', message: 'Administrative document uploaded.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to upload document.' });
    } finally {
      setUploading(false);
    }
  }

  async function handleOpenSignedUrl(doc, download = false) {
    try {
      const res = await apiFetch(
        `/api/documents/${encodeURIComponent(doc.id)}/url${download ? '?download=true' : ''}`,
        { accessToken }
      );
      const url = res?.url || res?.signedUrl || res?.signed_url;
      if (!url) {
        setFeedback({ type: 'error', message: 'Signed URL was not returned by the server.' });
        return;
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to generate secure download link.' });
    }
  }

  async function handleDelete() {
    if (!deleteTarget) {
      return;
    }
    setDeleting(true);
    try {
      await apiFetch(`/api/documents/${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
        accessToken,
      });
      setDeleteTarget(null);
      setFeedback({ type: 'success', message: 'Document deleted.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to delete document.' });
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="sis-page">
      <header className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Student Documents</h1>
          <p className="sis-page-head__subtitle">
            {isAdmin
              ? 'Upload and manage private student administrative files stored securely via signed URLs.'
              : 'Preview and download your private administrative documents.'}
          </p>
        </div>

        <div className="sis-page-head__actions">
          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadData()}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>Refresh</span>
          </button>
          {isAdmin && (
            <button type="button" className="smd-btn smd-btn--primary smd-btn--sm" onClick={() => setUploadOpen(true)} disabled={students.length === 0}>
              <Upload size={14} aria-hidden="true" />
              <span>Upload Document</span>
            </button>
          )}
        </div>
      </header>

      <div className="sis-disclaimer sis-disclaimer--info" role="note">
        <Info size={16} aria-hidden="true" />
        <div>
          <strong>Separate from RAG Study Library:</strong> Files here are private administrative records
          (max 10 MB, served only via temporary signed URLs). They are never indexed into personal RAG Document Assistant uploads.
        </div>
      </div>

      {feedback && (
        <div
          className={`smd-banner ${feedback.type === 'error' ? 'smd-banner--error' : 'smd-banner--success'}`}
          role={feedback.type === 'error' ? 'alert' : 'status'}
        >
          <span>{feedback.message}</span>
          <button type="button" className="smd-banner__close" onClick={() => setFeedback(null)} aria-label="Dismiss notification">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      {isAdmin && students.length > 0 && (
        <div className="sis-toolbar">
          <div className="sis-field-inline">
            <label htmlFor="doc-student-filter" className="sis-label">Filter by Student</label>
            <select id="doc-student-filter" className="sis-select" value={studentFilter} onChange={(e) => setStudentFilter(e.target.value)}>
              <option value="">All students</option>
              {students.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        </div>
      )}

      {loading ? (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Loading student documents…</p>
        </div>
      ) : error ? (
        <div className="smd-banner smd-banner--error" role="alert">
          <span>{error}</span>
        </div>
      ) : documents.length === 0 ? (
        <div className="sis-empty">
          <FileText size={24} aria-hidden="true" />
          <h2 className="sis-empty__title">No administrative documents</h2>
          <p className="sis-empty__copy">
            {isAdmin ? 'Upload a student file (up to 10 MB) to store it securely.' : 'No official records have been uploaded to your profile yet.'}
          </p>
        </div>
      ) : (
        <div className="sis-table-wrap">
          <table className="sis-table">
            <thead>
              <tr>
                <th>Filename</th>
                {isAdmin && <th>Student</th>}
                <th>Category</th>
                <th className="sis-table__num">Size</th>
                <th>Uploaded</th>
                <th className="sis-table__actions-col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {documents.map((doc) => (
                <tr key={doc.id}>
                  <td><strong>{doc.filename}</strong></td>
                  {isAdmin && (
                    <td>{doc.student_name || studentMap.get(Number(doc.student_id))?.name || `Student #${doc.student_id}`}</td>
                  )}
                  <td><span className="sis-badge sis-badge--info">{doc.category}</span></td>
                  <td className="sis-table__num">{formatBytes(doc.file_size)}</td>
                  <td>{doc.created_at ? new Date(doc.created_at).toLocaleDateString() : '—'}</td>
                  <td className="sis-table__actions-col">
                    <div className="sis-table__actions">
                      <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => handleOpenSignedUrl(doc, false)}>
                        <ExternalLink size={13} aria-hidden="true" />
                        <span>Preview</span>
                      </button>
                      <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => handleOpenSignedUrl(doc, true)}>
                        <Download size={13} aria-hidden="true" />
                        <span>Download</span>
                      </button>
                      {isAdmin && (
                        <button type="button" className="smd-btn smd-btn--danger-ghost smd-btn--sm" onClick={() => setDeleteTarget(doc)} aria-label={`Delete ${doc.filename}`}>
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {uploadOpen && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setUploadOpen(false)}>
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="doc-upload-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="doc-upload-title" className="smd-modal__title">Upload Administrative Document</h2>
              <button type="button" className="smd-icon-btn" onClick={() => setUploadOpen(false)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form className="smd-modal__body" onSubmit={handleUpload}>
              <div className="sis-form-grid">
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="doc-stu" className="sis-label">Student</label>
                  <select id="doc-stu" className="sis-select" required value={uploadStudentId} onChange={(e) => setUploadStudentId(e.target.value)}>
                    <option value="">Select student</option>
                    {students.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="doc-cat" className="sis-label">Category</label>
                  <select id="doc-cat" className="sis-select" value={uploadCategory} onChange={(e) => setUploadCategory(e.target.value)}>
                    {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </div>
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="doc-file" className="sis-label">File (Max 10 MB)</label>
                  <input
                    id="doc-file"
                    type="file"
                    className="sis-input"
                    required
                    onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                  />
                  {uploadFile && (
                    <span className="sis-panel__subtitle">
                      Selected: {uploadFile.name} ({formatBytes(uploadFile.size)})
                    </span>
                  )}
                </div>
              </div>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setUploadOpen(false)}>Cancel</button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={uploading}>
                  {uploading ? 'Uploading…' : 'Upload'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setDeleteTarget(null)}>
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="doc-del-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="doc-del-title" className="smd-modal__title">Delete Document?</h2>
              <button type="button" className="smd-icon-btn" onClick={() => setDeleteTarget(null)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="smd-modal__body">
              <p>Are you sure you want to permanently remove <strong>{deleteTarget.filename}</strong>?</p>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setDeleteTarget(null)}>Cancel</button>
                <button type="button" className="smd-btn smd-btn--danger" onClick={handleDelete} disabled={deleting}>
                  {deleting ? 'Deleting…' : 'Delete Document'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
