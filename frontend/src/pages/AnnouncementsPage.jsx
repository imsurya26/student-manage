import { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, Megaphone, Pencil, Plus, RefreshCw, RotateCcw, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../services/sisApi';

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

export default function AnnouncementsPage() {
  const { isStaff, accessToken } = useAuth();

  const [announcements, setAnnouncements] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [sections, setSections] = useState([]);
  const [scopeFilter, setScopeFilter] = useState('');
  const [showArchived, setShowArchived] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formState, setFormState] = useState({
    title: '',
    body: '',
    scope: 'global',
    department_id: '',
    section_id: '',
    is_important: false,
  });

  const loadData = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const suffix = showArchived ? '?includeArchived=true' : '';
        const [aRes, dRes, sRes] = await Promise.all([
          apiFetch(`/api/announcements${suffix}`, { accessToken, signal }),
          apiFetch('/api/departments', { accessToken, signal }).catch(() => []),
          apiFetch('/api/sections', { accessToken, signal }).catch(() => []),
        ]);
        if (signal?.aborted) {
          return;
        }
        setAnnouncements(extractList(aRes, 'announcements'));
        setDepartments(extractList(dRes, 'departments'));
        setSections(extractList(sRes, 'sections', 'class_sections'));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err?.message || 'Unable to load announcements.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [accessToken, showArchived]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const deptMap = useMemo(() => new Map(departments.map((d) => [Number(d.id), d])), [departments]);
  const sectionMap = useMemo(() => new Map(sections.map((s) => [Number(s.id), s])), [sections]);

  const visibleAnnouncements = useMemo(() => {
    return announcements.filter((a) => {
      if (!showArchived && a.archived) {
        return false;
      }
      if (scopeFilter && a.scope !== scopeFilter) {
        return false;
      }
      return true;
    });
  }, [announcements, scopeFilter, showArchived]);

  function openCreate() {
    setEditing(null);
    setFormState({
      title: '',
      body: '',
      scope: 'global',
      department_id: '',
      section_id: '',
      is_important: false,
    });
    setModalOpen(true);
  }

  function openEdit(item) {
    setEditing(item);
    setFormState({
      title: item.title || '',
      body: item.body || '',
      scope: item.scope || 'global',
      department_id: item.department_id ? String(item.department_id) : '',
      section_id: item.section_id ? String(item.section_id) : '',
      is_important: Boolean(item.is_important),
    });
    setModalOpen(true);
  }

  async function handleSave(event) {
    event.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const payload = {
        title: formState.title.trim(),
        body: formState.body.trim(),
        scope: formState.scope,
        department_id: formState.scope === 'department' && formState.department_id ? Number(formState.department_id) : null,
        section_id: formState.scope === 'section' && formState.section_id ? Number(formState.section_id) : null,
        is_important: Boolean(formState.is_important),
      };
      const url = editing ? `/api/announcements/${editing.id}` : '/api/announcements';
      await apiFetch(url, {
        method: editing ? 'PUT' : 'POST',
        body: payload,
        accessToken,
      });
      setModalOpen(false);
      setFeedback({ type: 'success', message: editing ? 'Announcement updated.' : 'Announcement published.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to save announcement.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleArchive(item) {
    try {
      await apiFetch(`/api/announcements/${item.id}`, {
        method: 'PUT',
        body: { archived: !item.archived },
        accessToken,
      });
      setFeedback({ type: 'success', message: item.archived ? 'Announcement restored.' : 'Announcement archived.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to update announcement.' });
    }
  }

  function renderScopeLabel(item) {
    if (item.scope === 'department') {
      return item.department_name || deptMap.get(Number(item.department_id))?.name || 'Department';
    }
    if (item.scope === 'section') {
      return item.section_name || sectionMap.get(Number(item.section_id))?.name || 'Section';
    }
    return 'All users';
  }

  return (
    <div className="sis-page">
      <header className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Announcements</h1>
          <p className="sis-page-head__subtitle">
            Global, department, and section notices with priority marking.
          </p>
        </div>

        {isStaff && (
          <button type="button" className="smd-btn smd-btn--primary smd-btn--sm" onClick={openCreate}>
            <Plus size={14} aria-hidden="true" />
            <span>New Announcement</span>
          </button>
        )}
      </header>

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

      <div className="sis-toolbar">
        <div className="sis-filters">
          <div className="sis-field-inline">
            <label htmlFor="ann-scope" className="sis-label">Audience</label>
            <select id="ann-scope" className="sis-select" value={scopeFilter} onChange={(e) => setScopeFilter(e.target.value)}>
              <option value="">All scopes</option>
              <option value="global">Global</option>
              <option value="department">Department</option>
              <option value="section">Section</option>
            </select>
          </div>
          {isStaff && (
            <label className="sis-checkbox-row">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              <span>Show archived</span>
            </label>
          )}
        </div>

        <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadData()}>
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {loading ? (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Loading announcements…</p>
        </div>
      ) : error ? (
        <div className="smd-banner smd-banner--error" role="alert">
          <span>{error}</span>
        </div>
      ) : visibleAnnouncements.length === 0 ? (
        <div className="sis-empty">
          <Megaphone size={24} aria-hidden="true" />
          <h2 className="sis-empty__title">No announcements yet</h2>
          <p className="sis-empty__copy">Published notices for your campus, department, or section will appear here.</p>
        </div>
      ) : (
        <div className="sis-card-list">
          {visibleAnnouncements.map((item) => (
            <article
              key={item.id}
              className={
                item.is_important
                  ? 'sis-announcement-card sis-announcement-card--important'
                  : 'sis-announcement-card'
              }
            >
              <div className="sis-announcement-card__head">
                <div>
                  <h2 className="sis-announcement-card__title">{item.title}</h2>
                  <p className="sis-panel__subtitle">
                    Posted {item.created_at ? new Date(item.created_at).toLocaleString() : 'recently'}
                  </p>
                </div>

                <div className="sis-tag-row">
                  {item.is_important && <span className="sis-badge sis-badge--danger">Important</span>}
                  <span className="sis-badge sis-badge--info">{renderScopeLabel(item)}</span>
                  {item.archived && <span className="sis-badge sis-badge--warning">Archived</span>}
                </div>
              </div>

              <p className="sis-announcement-card__body">{item.body}</p>

              {isStaff && (
                <div className="sis-table__actions">
                  <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => openEdit(item)}>
                    <Pencil size={13} aria-hidden="true" />
                    <span>Edit</span>
                  </button>
                  <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => handleToggleArchive(item)}>
                    {item.archived ? <RotateCcw size={13} aria-hidden="true" /> : <Archive size={13} aria-hidden="true" />}
                    <span>{item.archived ? 'Restore' : 'Archive'}</span>
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {modalOpen && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setModalOpen(false)}>
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="ann-modal-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="ann-modal-title" className="smd-modal__title">
                {editing ? 'Edit Announcement' : 'New Announcement'}
              </h2>
              <button type="button" className="smd-icon-btn" onClick={() => setModalOpen(false)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form className="smd-modal__body" onSubmit={handleSave}>
              <div className="sis-form-grid">
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="ann-title" className="sis-label">Title</label>
                  <input id="ann-title" className="sis-input" required maxLength={160} value={formState.title} onChange={(e) => setFormState((prev) => ({ ...prev, title: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="ann-form-scope" className="sis-label">Scope</label>
                  <select id="ann-form-scope" className="sis-select" value={formState.scope} onChange={(e) => setFormState((prev) => ({ ...prev, scope: e.target.value }))}>
                    <option value="global">Global</option>
                    <option value="department">Department</option>
                    <option value="section">Section</option>
                  </select>
                </div>
                {formState.scope === 'department' && (
                  <div className="smd-field">
                    <label htmlFor="ann-dept" className="sis-label">Department</label>
                    <select id="ann-dept" className="sis-select" required value={formState.department_id} onChange={(e) => setFormState((prev) => ({ ...prev, department_id: e.target.value }))}>
                      <option value="">Select department</option>
                      {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  </div>
                )}
                {formState.scope === 'section' && (
                  <div className="smd-field">
                    <label htmlFor="ann-sec" className="sis-label">Section</label>
                    <select id="ann-sec" className="sis-select" required value={formState.section_id} onChange={(e) => setFormState((prev) => ({ ...prev, section_id: e.target.value }))}>
                      <option value="">Select section</option>
                      {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </div>
                )}
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="ann-body" className="sis-label">Message</label>
                  <textarea id="ann-body" className="sis-textarea" required maxLength={3000} value={formState.body} onChange={(e) => setFormState((prev) => ({ ...prev, body: e.target.value }))} />
                </div>
                <label className="sis-checkbox-row sis-form-span-2">
                  <input type="checkbox" checked={formState.is_important} onChange={(e) => setFormState((prev) => ({ ...prev, is_important: e.target.checked }))} />
                  <span>Mark as important announcement</span>
                </label>
              </div>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setModalOpen(false)}>Cancel</button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={saving}>
                  {saving ? 'Saving…' : editing ? 'Save Changes' : 'Publish'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
