import { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, ClipboardCheck, Pencil, Plus, RefreshCw, Send, X } from 'lucide-react';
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

function getStatusBadge(assignment) {
  const raw = assignment.my_submission?.status || assignment.submission_status;
  if (raw === 'graded') {
    return <span className="sis-badge sis-badge--success">Graded</span>;
  }
  if (raw === 'submitted') {
    return <span className="sis-badge sis-badge--info">Submitted</span>;
  }
  if (raw === 'late') {
    return <span className="sis-badge sis-badge--warning">Late</span>;
  }
  const due = assignment.due_date ? new Date(assignment.due_date).getTime() : null;
  if (due && due < Date.now()) {
    return <span className="sis-badge sis-badge--danger">Overdue</span>;
  }
  return <span className="sis-badge sis-badge--neutral">Pending</span>;
}

export default function AssignmentsPage() {
  const { isStaff, accessToken } = useAuth();

  const [assignments, setAssignments] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [sections, setSections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [formState, setFormState] = useState({
    subject_id: '',
    section_id: '',
    title: '',
    description: '',
    due_date: '',
    max_marks: '100',
  });
  const [saving, setSaving] = useState(false);

  const [submitTarget, setSubmitTarget] = useState(null);
  const [submissionNote, setSubmissionNote] = useState('');
  const [submittingNote, setSubmittingNote] = useState(false);

  const [gradeTarget, setGradeTarget] = useState(null);
  const [submissions, setSubmissions] = useState([]);
  const [gradeDrafts, setGradeDrafts] = useState({});
  const [gradingLoading, setGradingLoading] = useState(false);

  const loadData = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const [aRes, subRes, secRes] = await Promise.all([
          apiFetch('/api/assignments', { accessToken, signal }),
          apiFetch('/api/subjects', { accessToken, signal }),
          apiFetch('/api/sections', { accessToken, signal }).catch(() => []),
        ]);
        if (signal?.aborted) {
          return;
        }
        const nextSubjects = extractList(subRes, 'subjects');
        setAssignments(extractList(aRes, 'assignments'));
        setSubjects(nextSubjects);
        setSections(extractList(secRes, 'sections', 'class_sections'));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err?.message || 'Unable to load assignments.');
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

  const subjectMap = useMemo(() => new Map(subjects.map((s) => [Number(s.id), s])), [subjects]);
  const sectionMap = useMemo(() => new Map(sections.map((s) => [Number(s.id), s])), [sections]);

  function openCreate() {
    setEditing(null);
    setFormState({
      subject_id: subjects[0]?.id ? String(subjects[0].id) : '',
      section_id: '',
      title: '',
      description: '',
      due_date: '',
      max_marks: '100',
    });
    setModalOpen(true);
  }

  function openEdit(item) {
    setEditing(item);
    const localDue = item.due_date ? new Date(item.due_date).toISOString().slice(0, 16) : '';
    setFormState({
      subject_id: item.subject_id ? String(item.subject_id) : '',
      section_id: item.section_id ? String(item.section_id) : '',
      title: item.title || '',
      description: item.description || '',
      due_date: localDue,
      max_marks: String(item.max_marks ?? 100),
    });
    setModalOpen(true);
  }

  async function handleSaveAssignment(event) {
    event.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const payload = {
        subject_id: Number(formState.subject_id),
        section_id: formState.section_id ? Number(formState.section_id) : null,
        title: formState.title.trim(),
        description: formState.description.trim(),
        due_date: new Date(formState.due_date).toISOString(),
        max_marks: Number(formState.max_marks),
      };
      const url = editing ? `/api/assignments/${editing.id}` : '/api/assignments';
      await apiFetch(url, {
        method: editing ? 'PUT' : 'POST',
        body: payload,
        accessToken,
      });
      setModalOpen(false);
      setFeedback({ type: 'success', message: editing ? 'Assignment updated.' : 'Assignment created.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to save assignment.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleArchive(item) {
    try {
      await apiFetch(`/api/assignments/${item.id}`, {
        method: 'PUT',
        body: { archived: !item.archived },
        accessToken,
      });
      setFeedback({ type: 'success', message: item.archived ? 'Assignment restored.' : 'Assignment archived.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to archive assignment.' });
    }
  }

  async function handleStudentSubmit(event) {
    event.preventDefault();
    if (!submitTarget) {
      return;
    }
    setSubmittingNote(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/assignments/${submitTarget.id}/submit`, {
        method: 'POST',
        body: { submission_note: submissionNote.trim() },
        accessToken,
      });
      setSubmitTarget(null);
      setSubmissionNote('');
      setFeedback({ type: 'success', message: 'Submission note saved.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to submit assignment.' });
    } finally {
      setSubmittingNote(false);
    }
  }

  async function openGrading(assignment) {
    setGradeTarget(assignment);
    setGradingLoading(true);
    setSubmissions([]);
    setGradeDrafts({});
    try {
      const res = await apiFetch(`/api/assignments/${assignment.id}/submissions`, { accessToken });
      const rows = extractList(res, 'submissions', 'assignment_submissions');
      setSubmissions(rows);
      const drafts = {};
      for (const row of rows) {
        drafts[row.id] = {
          marks_obtained: row.marks_obtained ?? '',
          feedback: row.feedback || '',
        };
      }
      setGradeDrafts(drafts);
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to load submissions.' });
    } finally {
      setGradingLoading(false);
    }
  }

  async function handleGradeSubmission(submission) {
    const draft = gradeDrafts[submission.id] || {};
    const max = Number(gradeTarget?.max_marks ?? 100);
    const marksVal = draft.marks_obtained === '' ? null : Number(draft.marks_obtained);
    if (marksVal !== null && (Number.isNaN(marksVal) || marksVal < 0 || marksVal > max)) {
      setFeedback({ type: 'error', message: `Marks must be between 0 and ${max}.` });
      return;
    }
    try {
      await apiFetch(`/api/assignments/${gradeTarget.id}/submissions/${submission.id}/grade`, {
        method: 'PUT',
        body: {
          marks_obtained: marksVal,
          feedback: (draft.feedback || '').trim(),
          status: 'graded',
        },
        accessToken,
      });
      setFeedback({ type: 'success', message: 'Submission graded.' });
      await openGrading(gradeTarget);
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to grade submission.' });
    }
  }

  return (
    <div className="sis-page">
      <header className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Assignments</h1>
          <p className="sis-page-head__subtitle">
            {isStaff
              ? 'Publish coursework, review student submissions, and record grades with feedback.'
              : 'Track upcoming deadlines, submit work notes, and review feedback.'}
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
            <span>New Assignment</span>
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

      {loading ? (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Loading assignments…</p>
        </div>
      ) : error ? (
        <div className="smd-banner smd-banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadData()}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      ) : assignments.length === 0 ? (
        <div className="sis-empty">
          <h2 className="sis-empty__title">No assignments posted</h2>
          <p className="sis-empty__copy">New coursework and submission deadlines will appear here.</p>
        </div>
      ) : (
        <div className="sis-table-wrap">
          <table className="sis-table">
            <thead>
              <tr>
                <th>Assignment</th>
                <th>Subject</th>
                <th>Section</th>
                <th>Due Date</th>
                <th className="sis-table__num">Max Marks</th>
                <th>Status</th>
                <th className="sis-table__actions-col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {assignments.map((item) => (
                <tr key={item.id}>
                  <td>
                    <strong>{item.title}</strong>
                    {item.description && <div className="sis-table__muted">{item.description}</div>}
                  </td>
                  <td>{item.subject_name || subjectMap.get(Number(item.subject_id))?.name || `Subject #${item.subject_id}`}</td>
                  <td>{item.section_name || sectionMap.get(Number(item.section_id))?.name || 'All sections'}</td>
                  <td>{item.due_date ? new Date(item.due_date).toLocaleString() : 'No deadline'}</td>
                  <td className="sis-table__num">{item.max_marks}</td>
                  <td>{getStatusBadge(item)}</td>
                  <td className="sis-table__actions-col">
                    <div className="sis-table__actions">
                      {isStaff ? (
                        <>
                          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => openGrading(item)}>
                            <ClipboardCheck size={13} aria-hidden="true" />
                            <span>Grade</span>
                          </button>
                          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => openEdit(item)} aria-label={`Edit ${item.title}`}>
                            <Pencil size={13} aria-hidden="true" />
                            <span>Edit</span>
                          </button>
                          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => handleArchive(item)} aria-label={`Archive ${item.title}`}>
                            <Archive size={13} aria-hidden="true" />
                            <span>{item.archived ? 'Restore' : 'Archive'}</span>
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="smd-btn smd-btn--primary smd-btn--sm"
                          onClick={() => {
                            setSubmitTarget(item);
                            setSubmissionNote(item.my_submission?.submission_note || '');
                          }}
                        >
                          <Send size={13} aria-hidden="true" />
                          <span>{item.my_submission ? 'Update Note' : 'Submit'}</span>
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

      {modalOpen && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setModalOpen(false)}>
          <div className="smd-modal sis-modal-wide" role="dialog" aria-modal="true" aria-labelledby="asgn-modal-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="asgn-modal-title" className="smd-modal__title">
                {editing ? 'Edit Assignment' : 'Create Assignment'}
              </h2>
              <button type="button" className="smd-icon-btn" onClick={() => setModalOpen(false)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form className="smd-modal__body" onSubmit={handleSaveAssignment}>
              <div className="sis-form-grid">
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="asgn-title" className="sis-label">Title</label>
                  <input id="asgn-title" className="sis-input" required maxLength={160} value={formState.title} onChange={(e) => setFormState((prev) => ({ ...prev, title: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="asgn-sub" className="sis-label">Subject</label>
                  <select id="asgn-sub" className="sis-select" required value={formState.subject_id} onChange={(e) => setFormState((prev) => ({ ...prev, subject_id: e.target.value }))}>
                    <option value="">Select subject</option>
                    {subjects.map((s) => <option key={s.id} value={s.id}>{s.code} - {s.name}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="asgn-sec" className="sis-label">Section (optional)</label>
                  <select id="asgn-sec" className="sis-select" value={formState.section_id} onChange={(e) => setFormState((prev) => ({ ...prev, section_id: e.target.value }))}>
                    <option value="">All sections</option>
                    {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="asgn-due" className="sis-label">Due Date &amp; Time</label>
                  <input id="asgn-due" type="datetime-local" className="sis-input" required value={formState.due_date} onChange={(e) => setFormState((prev) => ({ ...prev, due_date: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="asgn-max" className="sis-label">Max Marks</label>
                  <input id="asgn-max" type="number" min={1} max={1000} step="0.5" className="sis-input" required value={formState.max_marks} onChange={(e) => setFormState((prev) => ({ ...prev, max_marks: e.target.value }))} />
                </div>
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="asgn-desc" className="sis-label">Instructions</label>
                  <textarea id="asgn-desc" className="sis-textarea" maxLength={2000} value={formState.description} onChange={(e) => setFormState((prev) => ({ ...prev, description: e.target.value }))} />
                </div>
              </div>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setModalOpen(false)}>Cancel</button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={saving}>
                  {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Assignment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {submitTarget && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setSubmitTarget(null)}>
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="sub-modal-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="sub-modal-title" className="smd-modal__title">Submit: {submitTarget.title}</h2>
              <button type="button" className="smd-icon-btn" onClick={() => setSubmitTarget(null)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form className="smd-modal__body" onSubmit={handleStudentSubmit}>
              <div className="smd-field">
                <label htmlFor="sub-note" className="sis-label">Submission Note</label>
                <textarea
                  id="sub-note"
                  className="sis-textarea"
                  required
                  maxLength={2000}
                  placeholder="Describe your submission, paste a link, or include notes for your instructor."
                  value={submissionNote}
                  onChange={(e) => setSubmissionNote(e.target.value)}
                />
              </div>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setSubmitTarget(null)}>Cancel</button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={submittingNote}>
                  {submittingNote ? 'Submitting…' : 'Save Submission'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {gradeTarget && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setGradeTarget(null)}>
          <div className="smd-modal sis-modal-wide" role="dialog" aria-modal="true" aria-labelledby="grade-modal-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="grade-modal-title" className="smd-modal__title">Submissions: {gradeTarget.title}</h2>
              <button type="button" className="smd-icon-btn" onClick={() => setGradeTarget(null)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="smd-modal__body">
              {gradingLoading ? (
                <p className="sis-muted">Loading submissions…</p>
              ) : submissions.length === 0 ? (
                <p className="sis-muted">No student submissions yet for this assignment.</p>
              ) : (
                <div className="sis-card-list">
                  {submissions.map((sub) => {
                    const draft = gradeDrafts[sub.id] || { marks_obtained: '', feedback: '' };
                    return (
                      <div key={sub.id} className="sis-panel">
                        <div className="sis-panel__head">
                          <div>
                            <strong>{sub.student_name || `Student #${sub.student_id}`}</strong>
                            <div className="sis-panel__subtitle">{sub.submission_note || 'No submission note.'}</div>
                          </div>
                          <span className="sis-badge sis-badge--info">{sub.status}</span>
                        </div>
                        <div className="sis-form-grid">
                          <div className="smd-field">
                            <label htmlFor={`gm-${sub.id}`} className="sis-label">Marks (0 - {gradeTarget.max_marks})</label>
                            <input
                              id={`gm-${sub.id}`}
                              type="number"
                              min={0}
                              max={Number(gradeTarget.max_marks)}
                              step="0.5"
                              className="sis-input"
                              value={draft.marks_obtained}
                              onChange={(e) =>
                                setGradeDrafts((prev) => ({
                                  ...prev,
                                  [sub.id]: { ...draft, marks_obtained: e.target.value },
                                }))
                              }
                            />
                          </div>
                          <div className="smd-field">
                            <label htmlFor={`gf-${sub.id}`} className="sis-label">Feedback</label>
                            <input
                              id={`gf-${sub.id}`}
                              type="text"
                              maxLength={1000}
                              className="sis-input"
                              value={draft.feedback}
                              onChange={(e) =>
                                setGradeDrafts((prev) => ({
                                  ...prev,
                                  [sub.id]: { ...draft, feedback: e.target.value },
                                }))
                              }
                            />
                          </div>
                        </div>
                        <div>
                          <button type="button" className="smd-btn smd-btn--primary smd-btn--sm" onClick={() => handleGradeSubmission(sub)}>
                            Save Grade
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
