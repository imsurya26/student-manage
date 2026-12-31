import { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../services/sisApi';

const DAYS = [
  { id: 1, label: 'Monday' },
  { id: 2, label: 'Tuesday' },
  { id: 3, label: 'Wednesday' },
  { id: 4, label: 'Thursday' },
  { id: 5, label: 'Friday' },
  { id: 6, label: 'Saturday' },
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

function fmtTime(val) {
  return typeof val === 'string' ? val.slice(0, 5) : '';
}

export default function TimetablePage() {
  const { isStaff, accessToken } = useAuth();

  const [entries, setEntries] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [sections, setSections] = useState([]);
  const [faculty, setFaculty] = useState([]);

  const [dayFilter, setDayFilter] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [showSaturday, setShowSaturday] = useState(true);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [formState, setFormState] = useState({
    section_id: '',
    subject_id: '',
    faculty_id: '',
    day_of_week: '1',
    start_time: '09:00',
    end_time: '10:00',
    room: '',
  });

  const loadData = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams();
        if (sectionFilter) {
          params.set('sectionId', sectionFilter);
        }
        const qs = params.toString() ? `?${params.toString()}` : '';
        const [tRes, subRes, secRes, fRes] = await Promise.all([
          apiFetch(`/api/timetable${qs}`, { accessToken, signal }),
          apiFetch('/api/subjects', { accessToken, signal }),
          apiFetch('/api/sections', { accessToken, signal }).catch(() => []),
          apiFetch('/api/faculty', { accessToken, signal }).catch(() => []),
        ]);
        if (signal?.aborted) {
          return;
        }
        setEntries(extractList(tRes, 'entries', 'timetable', 'timetable_entries'));
        setSubjects(extractList(subRes, 'subjects'));
        setSections(extractList(secRes, 'sections', 'class_sections'));
        setFaculty(extractList(fRes, 'faculty'));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err?.message || 'Unable to load timetable.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [accessToken, sectionFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const subjectMap = useMemo(() => new Map(subjects.map((s) => [Number(s.id), s])), [subjects]);
  const sectionMap = useMemo(() => new Map(sections.map((s) => [Number(s.id), s])), [sections]);
  const facultyMap = useMemo(() => new Map(faculty.map((f) => [Number(f.id), f])), [faculty]);

  const visibleDays = useMemo(() => {
    const base = showSaturday ? DAYS : DAYS.slice(0, 5);
    return dayFilter ? base.filter((d) => String(d.id) === String(dayFilter)) : base;
  }, [showSaturday, dayFilter]);

  function openCreate() {
    setEditing(null);
    setFormError('');
    setFormState({
      section_id: sectionFilter || (sections[0]?.id ? String(sections[0].id) : ''),
      subject_id: subjects[0]?.id ? String(subjects[0].id) : '',
      faculty_id: faculty[0]?.id ? String(faculty[0].id) : '',
      day_of_week: dayFilter || '1',
      start_time: '09:00',
      end_time: '10:00',
      room: '',
    });
    setModalOpen(true);
  }

  function openEdit(item) {
    setEditing(item);
    setFormError('');
    setFormState({
      section_id: item.section_id ? String(item.section_id) : '',
      subject_id: item.subject_id ? String(item.subject_id) : '',
      faculty_id: item.faculty_id ? String(item.faculty_id) : '',
      day_of_week: String(item.day_of_week || 1),
      start_time: fmtTime(item.start_time) || '09:00',
      end_time: fmtTime(item.end_time) || '10:00',
      room: item.room || '',
    });
    setModalOpen(true);
  }

  async function handleSave(event) {
    event.preventDefault();
    setFormError('');
    if (formState.end_time <= formState.start_time) {
      setFormError('End time must be after start time.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        section_id: formState.section_id ? Number(formState.section_id) : null,
        subject_id: Number(formState.subject_id),
        faculty_id: formState.faculty_id ? Number(formState.faculty_id) : null,
        day_of_week: Number(formState.day_of_week),
        start_time: formState.start_time,
        end_time: formState.end_time,
        room: formState.room.trim(),
      };
      const url = editing ? `/api/timetable/${editing.id}` : '/api/timetable';
      await apiFetch(url, {
        method: editing ? 'PUT' : 'POST',
        body: payload,
        accessToken,
      });
      setModalOpen(false);
      setFeedback({ type: 'success', message: editing ? 'Schedule slot updated.' : 'Schedule slot added.' });
      await loadData();
    } catch (err) {
      if (err?.status === 409) {
        setFormError(
          err.message ||
            'Schedule conflict: this slot overlaps with an existing room, section, or faculty class.'
        );
      } else {
        setFormError(err?.message || 'Unable to save timetable slot.');
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(item) {
    try {
      await apiFetch(`/api/timetable/${item.id}`, {
        method: 'DELETE',
        accessToken,
      });
      setFeedback({ type: 'success', message: 'Schedule slot deleted.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to delete timetable slot.' });
    }
  }

  return (
    <div className="sis-page">
      <header className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Weekly Timetable</h1>
          <p className="sis-page-head__subtitle">
            {isStaff
              ? 'Manage weekly classes with automatic overlap validation across rooms, sections, and faculty.'
              : 'View your weekly class schedule, classrooms, and assigned faculty.'}
          </p>
        </div>

        {isStaff && (
          <button
            type="button"
            className="smd-btn smd-btn--primary smd-btn--sm"
            onClick={openCreate}
            disabled={subjects.length === 0}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Add Slot</span>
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
            <label htmlFor="tt-day" className="sis-label">Day</label>
            <select id="tt-day" className="sis-select" value={dayFilter} onChange={(e) => setDayFilter(e.target.value)}>
              <option value="">All days</option>
              {DAYS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
            </select>
          </div>
          <div className="sis-field-inline">
            <label htmlFor="tt-sec" className="sis-label">Section</label>
            <select id="tt-sec" className="sis-select" value={sectionFilter} onChange={(e) => setSectionFilter(e.target.value)}>
              <option value="">All sections</option>
              {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <label className="sis-checkbox-row">
            <input type="checkbox" checked={showSaturday} onChange={(e) => setShowSaturday(e.target.checked)} />
            <span>Include Saturday</span>
          </label>
        </div>

        <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadData()}>
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {loading ? (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Loading weekly timetable…</p>
        </div>
      ) : error ? (
        <div className="smd-banner smd-banner--error" role="alert">
          <span>{error}</span>
        </div>
      ) : (
        <div
          className={
            !dayFilter && showSaturday
              ? 'sis-timetable-grid sis-timetable-grid--6'
              : 'sis-timetable-grid'
          }
          style={dayFilter ? { gridTemplateColumns: 'minmax(240px, 420px)' } : undefined}
        >
          {visibleDays.map((day) => {
            const slots = entries
              .filter((e) => Number(e.day_of_week) === day.id)
              .sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));
            return (
              <section key={day.id} className="sis-timetable-col" aria-label={day.label}>
                <h2 className="sis-timetable-col__head">{day.label}</h2>
                {slots.length === 0 ? (
                  <p className="sis-muted">No classes scheduled.</p>
                ) : (
                  slots.map((slot) => (
                    <article key={slot.id} className="sis-timetable-slot">
                      <span className="sis-timetable-slot__time">
                        <Clock size={12} aria-hidden="true" /> {fmtTime(slot.start_time)} - {fmtTime(slot.end_time)}
                      </span>
                      <span className="sis-timetable-slot__subject">
                        {slot.subject_name || subjectMap.get(Number(slot.subject_id))?.name || `Subject #${slot.subject_id}`}
                      </span>
                      <span className="sis-timetable-slot__meta">
                        Room: {slot.room || 'TBA'}
                      </span>
                      <span className="sis-timetable-slot__meta">
                        Faculty: {slot.faculty_name || facultyMap.get(Number(slot.faculty_id))?.name || 'Unassigned'}
                      </span>
                      {(slot.section_name || sectionMap.get(Number(slot.section_id))?.name) && (
                        <span className="sis-badge sis-badge--neutral">
                          {slot.section_name || sectionMap.get(Number(slot.section_id))?.name}
                        </span>
                      )}
                      {isStaff && (
                        <div className="sis-timetable-slot__actions">
                          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => openEdit(slot)} aria-label="Edit slot">
                            <Pencil size={12} aria-hidden="true" />
                          </button>
                          <button type="button" className="smd-btn smd-btn--danger-ghost smd-btn--sm" onClick={() => handleDelete(slot)} aria-label="Delete slot">
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </article>
                  ))
                )}
              </section>
            );
          })}
        </div>
      )}

      {modalOpen && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setModalOpen(false)}>
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="tt-modal-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="tt-modal-title" className="smd-modal__title">
                {editing ? 'Edit Timetable Slot' : 'Add Timetable Slot'}
              </h2>
              <button type="button" className="smd-icon-btn" onClick={() => setModalOpen(false)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form className="smd-modal__body" onSubmit={handleSave}>
              {formError && (
                <div className="smd-banner smd-banner--error" role="alert">
                  <span>{formError}</span>
                </div>
              )}
              <div className="sis-form-grid">
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="tt-form-sub" className="sis-label">Subject</label>
                  <select id="tt-form-sub" className="sis-select" required value={formState.subject_id} onChange={(e) => setFormState((prev) => ({ ...prev, subject_id: e.target.value }))}>
                    <option value="">Select subject</option>
                    {subjects.map((s) => <option key={s.id} value={s.id}>{s.code} - {s.name}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="tt-form-sec" className="sis-label">Section</label>
                  <select id="tt-form-sec" className="sis-select" value={formState.section_id} onChange={(e) => setFormState((prev) => ({ ...prev, section_id: e.target.value }))}>
                    <option value="">All / Shared</option>
                    {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="tt-form-fac" className="sis-label">Faculty</label>
                  <select id="tt-form-fac" className="sis-select" value={formState.faculty_id} onChange={(e) => setFormState((prev) => ({ ...prev, faculty_id: e.target.value }))}>
                    <option value="">Unassigned</option>
                    {faculty.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="tt-form-day" className="sis-label">Day</label>
                  <select id="tt-form-day" className="sis-select" value={formState.day_of_week} onChange={(e) => setFormState((prev) => ({ ...prev, day_of_week: e.target.value }))}>
                    {DAYS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="tt-form-room" className="sis-label">Room</label>
                  <input id="tt-form-room" className="sis-input" maxLength={40} placeholder="e.g. Lab 204" value={formState.room} onChange={(e) => setFormState((prev) => ({ ...prev, room: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="tt-form-start" className="sis-label">Start Time</label>
                  <input id="tt-form-start" type="time" className="sis-input" required value={formState.start_time} onChange={(e) => setFormState((prev) => ({ ...prev, start_time: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="tt-form-end" className="sis-label">End Time</label>
                  <input id="tt-form-end" type="time" className="sis-input" required value={formState.end_time} onChange={(e) => setFormState((prev) => ({ ...prev, end_time: e.target.value }))} />
                </div>
              </div>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setModalOpen(false)}>Cancel</button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={saving}>
                  {saving ? 'Saving…' : editing ? 'Save Slot' : 'Add Slot'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
