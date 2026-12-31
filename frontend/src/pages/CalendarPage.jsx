import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  List,
  Calendar as CalendarIcon,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../services/sisApi';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const EVENT_TYPES = ['exam', 'holiday', 'deadline', 'workshop', 'seminar', 'other'];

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

function getBadgeClass(type) {
  if (type === 'exam') {
    return 'sis-badge sis-badge--danger';
  }
  if (type === 'deadline') {
    return 'sis-badge sis-badge--warning';
  }
  if (type === 'holiday') {
    return 'sis-badge sis-badge--success';
  }
  if (type === 'workshop' || type === 'seminar') {
    return 'sis-badge sis-badge--info';
  }
  return 'sis-badge sis-badge--neutral';
}

function toDayKey(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export default function CalendarPage() {
  const { isAdmin, accessToken } = useAuth();

  const [view, setView] = useState('month');
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const [events, setEvents] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [assessments, setAssessments] = useState([]);
  const [departments, setDepartments] = useState([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formState, setFormState] = useState({
    title: '',
    event_type: 'other',
    start_date: '',
    end_date: '',
    department_id: '',
    description: '',
  });

  const loadData = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const [eRes, aRes, assRes, dRes] = await Promise.all([
          apiFetch('/api/events', { accessToken, signal }),
          apiFetch('/api/assignments', { accessToken, signal }).catch(() => []),
          apiFetch('/api/assessments', { accessToken, signal }).catch(() => []),
          apiFetch('/api/departments', { accessToken, signal }).catch(() => []),
        ]);
        if (signal?.aborted) {
          return;
        }
        setEvents(extractList(eRes, 'events', 'academic_events'));
        setAssignments(extractList(aRes, 'assignments'));
        setAssessments(extractList(assRes, 'assessments'));
        setDepartments(extractList(dRes, 'departments'));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err?.message || 'Unable to load calendar events.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [accessToken]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  // Merge academic events, exam schedules, and assignment deadlines chronologically.
  const mergedItems = useMemo(() => {
    const list = [];

    for (const ev of events) {
      list.push({
        uid: `ev-${ev.id}`,
        id: ev.id,
        source: 'event',
        title: ev.title,
        type: ev.event_type || 'other',
        date: ev.start_date,
        description: ev.description || '',
        raw: ev,
      });
    }

    for (const ass of assessments) {
      if (!ass.assessment_date) {
        continue;
      }
      list.push({
        uid: `ass-${ass.id}`,
        source: 'exam',
        title: `${ass.title} (${ass.exam_type})`,
        type: 'exam',
        date: ass.assessment_date,
        description: ass.subject_name ? `Subject: ${ass.subject_name}` : 'Scheduled assessment',
      });
    }

    for (const a of assignments) {
      if (!a.due_date || a.archived) {
        continue;
      }
      list.push({
        uid: `asgn-${a.id}`,
        source: 'assignment',
        title: `Due: ${a.title}`,
        type: 'deadline',
        date: a.due_date,
        description: a.subject_name ? `Subject: ${a.subject_name}` : 'Assignment deadline',
      });
    }

    return list.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  }, [events, assessments, assignments]);

  const itemsByDay = useMemo(() => {
    const map = new Map();
    for (const item of mergedItems) {
      const key = toDayKey(item.date);
      if (!key) {
        continue;
      }
      const bucket = map.get(key) || [];
      bucket.push(item);
      map.set(key, bucket);
    }
    return map;
  }, [mergedItems]);

  const calendarCells = useMemo(() => {
    const year = cursor.getFullYear();
    const month = cursor.getMonth();
    const firstDay = new Date(year, month, 1);
    const startOffset = firstDay.getDay();
    const gridStart = new Date(year, month, 1 - startOffset);
    const cells = [];
    const todayKey = toDayKey(new Date().toISOString());

    for (let i = 0; i < 42; i += 1) {
      const cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const key = toDayKey(cellDate.toISOString());
      cells.push({
        key,
        day: cellDate.getDate(),
        inMonth: cellDate.getMonth() === month,
        isToday: key === todayKey,
        items: itemsByDay.get(key) || [],
      });
    }
    return cells;
  }, [cursor, itemsByDay]);

  function openCreate() {
    setEditing(null);
    setFormState({
      title: '',
      event_type: 'other',
      start_date: new Date().toISOString().slice(0, 16),
      end_date: '',
      department_id: '',
      description: '',
    });
    setModalOpen(true);
  }

  function openEdit(item) {
    setEditing(item);
    setFormState({
      title: item.title || '',
      event_type: item.event_type || 'other',
      start_date: item.start_date ? new Date(item.start_date).toISOString().slice(0, 16) : '',
      end_date: item.end_date ? new Date(item.end_date).toISOString().slice(0, 16) : '',
      department_id: item.department_id ? String(item.department_id) : '',
      description: item.description || '',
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
        event_type: formState.event_type,
        start_date: new Date(formState.start_date).toISOString(),
        end_date: formState.end_date ? new Date(formState.end_date).toISOString() : null,
        department_id: formState.department_id ? Number(formState.department_id) : null,
        description: formState.description.trim(),
      };
      const url = editing ? `/api/events/${editing.id}` : '/api/events';
      await apiFetch(url, {
        method: editing ? 'PUT' : 'POST',
        body: payload,
        accessToken,
      });
      setModalOpen(false);
      setFeedback({ type: 'success', message: editing ? 'Event updated.' : 'Event created.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to save event.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(eventId) {
    try {
      await apiFetch(`/api/events/${eventId}`, {
        method: 'DELETE',
        accessToken,
      });
      setFeedback({ type: 'success', message: 'Event deleted.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to delete event.' });
    }
  }

  const monthLabel = cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  return (
    <div className="sis-page">
      <header className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Academic Calendar</h1>
          <p className="sis-page-head__subtitle">
            Academic events, exam schedules, and assignment deadlines in one chronological calendar.
          </p>
        </div>

        <div className="sis-page-head__actions">
          <div className="smd-toggle" role="group" aria-label="Calendar view">
            <button
              type="button"
              className={view === 'month' ? 'smd-toggle__btn smd-toggle__btn--active' : 'smd-toggle__btn'}
              onClick={() => setView('month')}
            >
              <CalendarIcon size={14} aria-hidden="true" />
              <span>Month</span>
            </button>
            <button
              type="button"
              className={view === 'list' ? 'smd-toggle__btn smd-toggle__btn--active' : 'smd-toggle__btn'}
              onClick={() => setView('list')}
            >
              <List size={14} aria-hidden="true" />
              <span>List</span>
            </button>
          </div>
          {isAdmin && (
            <button type="button" className="smd-btn smd-btn--primary smd-btn--sm" onClick={openCreate}>
              <Plus size={14} aria-hidden="true" />
              <span>Add Event</span>
            </button>
          )}
        </div>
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

      {loading ? (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Loading academic calendar…</p>
        </div>
      ) : error ? (
        <div className="smd-banner smd-banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadData()}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      ) : view === 'month' ? (
        <section className="sis-panel">
          <div className="sis-calendar-head">
            <h2 className="sis-panel__title">{monthLabel}</h2>
            <div className="sis-page-head__actions">
              <button
                type="button"
                className="smd-btn smd-btn--secondary smd-btn--sm"
                onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}
                aria-label="Previous month"
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="smd-btn smd-btn--secondary smd-btn--sm"
                onClick={() => {
                  const now = new Date();
                  setCursor(new Date(now.getFullYear(), now.getMonth(), 1));
                }}
              >
                Today
              </button>
              <button
                type="button"
                className="smd-btn smd-btn--secondary smd-btn--sm"
                onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}
                aria-label="Next month"
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="sis-calendar-grid">
            {WEEKDAYS.map((day) => (
              <div key={day} className="sis-calendar-weekday">{day}</div>
            ))}
            {calendarCells.map((cell) => (
              <div
                key={cell.key}
                className={[
                  'sis-calendar-cell',
                  !cell.inMonth ? 'sis-calendar-cell--muted' : '',
                  cell.isToday ? 'sis-calendar-cell--today' : '',
                ].filter(Boolean).join(' ')}
              >
                <span className="sis-calendar-day">{cell.day}</span>
                {cell.items.slice(0, 3).map((item) => (
                  <button
                    key={item.uid}
                    type="button"
                    className={`sis-calendar-event sis-calendar-event--${item.type}`}
                    title={`${item.title} (${item.type})`}
                    onClick={() => {
                      if (isAdmin && item.source === 'event') {
                        openEdit(item.raw);
                      } else {
                        setView('list');
                      }
                    }}
                  >
                    {item.title}
                  </button>
                ))}
                {cell.items.length > 3 && (
                  <span className="sis-table__muted">+{cell.items.length - 3} more</span>
                )}
              </div>
            ))}
          </div>
        </section>
      ) : mergedItems.length === 0 ? (
        <div className="sis-empty">
          <h2 className="sis-empty__title">No upcoming calendar entries</h2>
          <p className="sis-empty__copy">Academic events, exams, and deadlines will appear here.</p>
        </div>
      ) : (
        <div className="sis-table-wrap">
          <table className="sis-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Title</th>
                <th>Type</th>
                <th>Details</th>
                {isAdmin && <th className="sis-table__actions-col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {mergedItems.map((item) => (
                <tr key={item.uid}>
                  <td>{new Date(item.date).toLocaleDateString()}</td>
                  <td><strong>{item.title}</strong></td>
                  <td><span className={getBadgeClass(item.type)}>{item.type}</span></td>
                  <td className="sis-table__muted">{item.description || '—'}</td>
                  {isAdmin && (
                    <td className="sis-table__actions-col">
                      {item.source === 'event' ? (
                        <div className="sis-table__actions">
                          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => openEdit(item.raw)} aria-label={`Edit ${item.title}`}>
                            <Pencil size={13} aria-hidden="true" />
                          </button>
                          <button type="button" className="smd-btn smd-btn--danger-ghost smd-btn--sm" onClick={() => handleDelete(item.id)} aria-label={`Delete ${item.title}`}>
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </div>
                      ) : (
                        <span className="sis-table__muted">Synced</span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modalOpen && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setModalOpen(false)}>
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="ev-modal-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="ev-modal-title" className="smd-modal__title">
                {editing ? 'Edit Event' : 'Add Academic Event'}
              </h2>
              <button type="button" className="smd-icon-btn" onClick={() => setModalOpen(false)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form className="smd-modal__body" onSubmit={handleSave}>
              <div className="sis-form-grid">
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="ev-title" className="sis-label">Title</label>
                  <input id="ev-title" className="sis-input" required maxLength={160} value={formState.title} onChange={(e) => setFormState((prev) => ({ ...prev, title: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="ev-type" className="sis-label">Type</label>
                  <select id="ev-type" className="sis-select" value={formState.event_type} onChange={(e) => setFormState((prev) => ({ ...prev, event_type: e.target.value }))}>
                    {EVENT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="ev-dept" className="sis-label">Department (optional)</label>
                  <select id="ev-dept" className="sis-select" value={formState.department_id} onChange={(e) => setFormState((prev) => ({ ...prev, department_id: e.target.value }))}>
                    <option value="">All departments</option>
                    {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="ev-start" className="sis-label">Start Date &amp; Time</label>
                  <input id="ev-start" type="datetime-local" className="sis-input" required value={formState.start_date} onChange={(e) => setFormState((prev) => ({ ...prev, start_date: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="ev-end" className="sis-label">End Date &amp; Time (optional)</label>
                  <input id="ev-end" type="datetime-local" className="sis-input" value={formState.end_date} onChange={(e) => setFormState((prev) => ({ ...prev, end_date: e.target.value }))} />
                </div>
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="ev-desc" className="sis-label">Description</label>
                  <textarea id="ev-desc" className="sis-textarea" maxLength={1000} value={formState.description} onChange={(e) => setFormState((prev) => ({ ...prev, description: e.target.value }))} />
                </div>
              </div>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setModalOpen(false)}>Cancel</button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={saving}>
                  {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Event'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
