import { useCallback, useEffect, useMemo, useState } from 'react';
import { Award, Info, Plus, Printer, RefreshCw, Save, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../services/sisApi';

const DEFAULT_SCALE = {
  label: 'Generic 10-point credit-weighted scale (configurable)',
  passMin: 40,
  bands: [
    { grade: 'O', min: 90, points: 10 },
    { grade: 'A+', min: 80, points: 9 },
    { grade: 'A', min: 70, points: 8 },
    { grade: 'B+', min: 60, points: 7 },
    { grade: 'B', min: 50, points: 6 },
    { grade: 'C', min: 40, points: 5 },
    { grade: 'F', min: 0, points: 0 },
  ],
};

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

function getGradeFromPercent(pct, scale) {
  if (pct === null || pct === undefined || Number.isNaN(Number(pct))) {
    return { grade: 'N/A', points: null, passed: null };
  }
  const value = Number(pct);
  const bands = [...(scale?.bands || DEFAULT_SCALE.bands)].sort((a, b) => b.min - a.min);
  const match = bands.find((b) => value >= Number(b.min)) || bands[bands.length - 1];
  const passMin = Number(scale?.passMin ?? 40);
  return {
    grade: match?.grade || 'F',
    points: Number(match?.points ?? 0),
    passed: value >= passMin,
  };
}

export default function MarksPage() {
  const { isStaff, profile, accessToken } = useAuth();

  const [subjects, setSubjects] = useState([]);
  const [students, setStudents] = useState([]);
  const [assessments, setAssessments] = useState([]);
  const [marks, setMarks] = useState([]);
  const [scale, setScale] = useState(DEFAULT_SCALE);

  const [selectedAssessmentId, setSelectedAssessmentId] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [draftScores, setDraftScores] = useState({});
  const [draftRemarks, setDraftRemarks] = useState({});
  const [scoreErrors, setScoreErrors] = useState({});
  const [savingMarks, setSavingMarks] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [newAssessment, setNewAssessment] = useState({
    subject_id: '',
    title: '',
    exam_type: 'internal',
    max_marks: '100',
    weightage: '0',
    assessment_date: new Date().toISOString().slice(0, 10),
    semester_number: '1',
  });
  const [creating, setCreating] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const loadData = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const [subRes, stuRes, assRes, mRes, setRes] = await Promise.all([
          apiFetch('/api/subjects', { accessToken, signal }),
          apiFetch('/students', { accessToken, signal }).catch(() => []),
          apiFetch('/api/assessments', { accessToken, signal }).catch(() => []),
          apiFetch('/api/marks', { accessToken, signal }),
          apiFetch('/api/settings', { accessToken, signal }).catch(() => null),
        ]);

        if (signal?.aborted) {
          return;
        }

        const nextSubjects = extractList(subRes, 'subjects');
        const nextStudents = extractList(stuRes, 'students');
        const nextAssessments = extractList(assRes, 'assessments');
        const nextMarks = extractList(mRes, 'marks');

        setSubjects(nextSubjects);
        setStudents(nextStudents);
        setAssessments(nextAssessments);
        setMarks(nextMarks);

        const settingsObj = setRes?.settings || setRes || {};
        const scaleCfg =
          settingsObj.grading_scale ||
          (Array.isArray(setRes) ? setRes.find((row) => row.key === 'grading_scale')?.value : null);
        if (scaleCfg?.bands?.length) {
          setScale(scaleCfg);
        }

        if (nextAssessments.length > 0) {
          setSelectedAssessmentId((prev) =>
            nextAssessments.some((a) => String(a.id) === String(prev)) ? prev : String(nextAssessments[0].id)
          );
        }
        if (nextStudents.length > 0) {
          const firstGradedId = nextMarks.find((m) =>
            nextStudents.some((s) => String(s.id) === String(m.student_id))
          )?.student_id;
          setSelectedStudentId((prev) =>
            nextStudents.some((s) => String(s.id) === String(prev))
              ? prev
              : String(firstGradedId ?? nextStudents[0].id)
          );
        }
        setNewAssessment((prev) => ({
          ...prev,
          subject_id: prev.subject_id || (nextSubjects[0]?.id ? String(nextSubjects[0].id) : ''),
        }));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err?.message || 'Unable to load marks and assessments.');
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
  const assessmentMap = useMemo(
    () => new Map(assessments.map((a) => [Number(a.id), a])),
    [assessments]
  );

  const selectedAssessment =
    assessments.find((a) => String(a.id) === String(selectedAssessmentId)) || null;

  useEffect(() => {
    if (!selectedAssessmentId) {
      return;
    }
    const nextScores = {};
    const nextRemarks = {};
    for (const m of marks) {
      if (String(m.assessment_id) === String(selectedAssessmentId)) {
        nextScores[m.student_id] = String(m.obtained_marks ?? '');
        nextRemarks[m.student_id] = m.remarks || '';
      }
    }
    setDraftScores(nextScores);
    setDraftRemarks(nextRemarks);
    setScoreErrors({});
  }, [selectedAssessmentId, marks]);

  const transcriptRows = useMemo(() => {
    const relevant = selectedStudentId
      ? marks.filter((m) => String(m.student_id) === String(selectedStudentId))
      : marks;

    const bySubject = new Map();
    for (const row of relevant) {
      const ass = assessmentMap.get(Number(row.assessment_id));
      const subId = Number(row.subject_id || ass?.subject_id);
      if (!subId) {
        continue;
      }
      const maxMarks = Number(row.max_marks ?? ass?.max_marks ?? 0);
      const obtained = Number(row.obtained_marks ?? 0);
      const current = bySubject.get(subId) || {
        subjectId: subId,
        subject: subjectMap.get(subId),
        subjectName: row.subject_name || subjectMap.get(subId)?.name || `Subject #${subId}`,
        subjectCode: row.subject_code || subjectMap.get(subId)?.code || '',
        credits: Number(subjectMap.get(subId)?.credits ?? 3),
        semester: Number(ass?.semester_number ?? subjectMap.get(subId)?.semester_number ?? 1),
        obtainedTotal: 0,
        maxTotal: 0,
        count: 0,
      };
      current.obtainedTotal += obtained;
      current.maxTotal += maxMarks;
      current.count += 1;
      bySubject.set(subId, current);
    }

    return Array.from(bySubject.values()).map((entry) => {
      const percent = entry.maxTotal > 0 ? (entry.obtainedTotal / entry.maxTotal) * 100 : null;
      const gradeInfo = getGradeFromPercent(percent, scale);
      return { ...entry, percent, ...gradeInfo };
    });
  }, [marks, selectedStudentId, assessmentMap, subjectMap, scale]);

  const gpaStats = useMemo(() => {
    const graded = transcriptRows.filter((r) => r.points !== null && r.credits > 0);
    if (graded.length === 0) {
      return { gpa: null, cgpa: null };
    }
    const weighted = graded.reduce((acc, row) => acc + row.points * row.credits, 0);
    const totalCredits = graded.reduce((acc, row) => acc + row.credits, 0);
    const value = totalCredits > 0 ? weighted / totalCredits : null;
    return { gpa: value, cgpa: value };
  }, [transcriptRows]);

  function handleScoreChange(studentId, raw) {
    setDraftScores((prev) => ({ ...prev, [studentId]: raw }));
    if (raw === '') {
      setScoreErrors((prev) => {
        const next = { ...prev };
        delete next[studentId];
        return next;
      });
      return;
    }
    const max = Number(selectedAssessment?.max_marks ?? 100);
    const num = Number(raw);
    if (Number.isNaN(num) || num < 0 || num > max) {
      setScoreErrors((prev) => ({ ...prev, [studentId]: `Must be between 0 and ${max}` }));
    } else {
      setScoreErrors((prev) => {
        const next = { ...prev };
        delete next[studentId];
        return next;
      });
    }
  }

  async function handleSaveMarks() {
    if (!selectedAssessment) {
      return;
    }
    const max = Number(selectedAssessment.max_marks);
    const entries = [];
    const nextErrors = {};

    for (const student of students) {
      const raw = draftScores[student.id];
      if (raw === undefined || raw === '') {
        continue;
      }
      const num = Number(raw);
      if (Number.isNaN(num) || num < 0 || num > max) {
        nextErrors[student.id] = `Must be between 0 and ${max}`;
      } else {
        entries.push({
          student_id: Number(student.id),
          obtained_marks: num,
          remarks: (draftRemarks[student.id] || '').trim(),
        });
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setScoreErrors(nextErrors);
      setFeedback({ type: 'error', message: 'Fix out-of-range marks before saving.' });
      return;
    }

    if (entries.length === 0) {
      setFeedback({ type: 'error', message: 'Enter marks for at least one student.' });
      return;
    }

    setSavingMarks(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/assessments/${selectedAssessment.id}/marks`, {
        method: 'PUT',
        body: { marks: entries },
        accessToken,
      });
      setFeedback({ type: 'success', message: `Saved marks for ${entries.length} students.` });
      await loadData();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to save marks.',
      });
    } finally {
      setSavingMarks(false);
    }
  }

  async function handleCreateAssessment(event) {
    event.preventDefault();
    setCreating(true);
    setFeedback(null);
    try {
      const created = await apiFetch('/api/assessments', {
        method: 'POST',
        body: {
          subject_id: Number(newAssessment.subject_id),
          title: newAssessment.title.trim(),
          exam_type: newAssessment.exam_type,
          max_marks: Number(newAssessment.max_marks),
          weightage: Number(newAssessment.weightage || 0),
          assessment_date: newAssessment.assessment_date || null,
          semester_number: Number(newAssessment.semester_number || 1),
        },
        accessToken,
      });
      const id = created?.assessment?.id ?? created?.id;
      setModalOpen(false);
      setNewAssessment((prev) => ({ ...prev, title: '' }));
      setFeedback({ type: 'success', message: 'Assessment created.' });
      await loadData();
      if (id) {
        setSelectedAssessmentId(String(id));
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to create assessment.',
      });
    } finally {
      setCreating(false);
    }
  }

  const activeStudentName =
    students.find((s) => String(s.id) === String(selectedStudentId))?.name ||
    profile?.full_name ||
    'Student';

  return (
    <div className="sis-page">
      <div className="sis-print-only">
        <h2>Academic Marks Transcript</h2>
        <p>Student: {activeStudentName} | Scale: {scale.label} | Generated: {new Date().toLocaleDateString()}</p>
      </div>

      <header className="sis-page-head sis-no-print">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Marks &amp; Grades</h1>
          <p className="sis-page-head__subtitle">
            {isStaff
              ? 'Manage assessments, enter validated bulk marks, and print student transcripts.'
              : 'Review your subject percentages, grades, and academic transcript.'}
          </p>
        </div>

        <div className="sis-page-head__actions">
          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => window.print()}>
            <Printer size={14} aria-hidden="true" />
            <span>Print Transcript</span>
          </button>
          {isStaff && (
            <button
              type="button"
              className="smd-btn smd-btn--primary smd-btn--sm"
              onClick={() => setModalOpen(true)}
              disabled={subjects.length === 0}
            >
              <Plus size={14} aria-hidden="true" />
              <span>New Assessment</span>
            </button>
          )}
        </div>
      </header>

      <div className="sis-disclaimer sis-disclaimer--info" role="note">
        <Info size={16} aria-hidden="true" />
        <div>
          <strong>Grading scale disclaimer:</strong> Using{' '}
          <strong>{scale.label || DEFAULT_SCALE.label}</strong> (pass minimum {scale.passMin ?? 40}%).
          Grades are computed directly from recorded marks and configurable by an administrator under Settings.
        </div>
      </div>

      {feedback && (
        <div
          className={`smd-banner ${feedback.type === 'error' ? 'smd-banner--error' : 'smd-banner--success'} sis-no-print`}
          role={feedback.type === 'error' ? 'alert' : 'status'}
        >
          <span>{feedback.message}</span>
          <button type="button" className="smd-banner__close" onClick={() => setFeedback(null)} aria-label="Dismiss notification">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="sis-kpi-grid">
        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">GPA</span>
            <Award size={16} className="sis-kpi-card__icon" aria-hidden="true" />
          </div>
          <span className="sis-kpi-card__value">
            {gpaStats.gpa === null ? 'Unavailable' : gpaStats.gpa.toFixed(2)}
          </span>
          <span className="sis-kpi-card__note">Credit-weighted from graded subjects</span>
        </div>

        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">CGPA</span>
          </div>
          <span className="sis-kpi-card__value">
            {gpaStats.cgpa === null ? 'Unavailable' : gpaStats.cgpa.toFixed(2)}
          </span>
          <span className="sis-kpi-card__note">Cumulative across recorded marks</span>
        </div>

        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">Assessments</span>
          </div>
          <span className="sis-kpi-card__value">{assessments.length}</span>
          <span className="sis-kpi-card__note">Configured exams &amp; tests</span>
        </div>

        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">Graded Subjects</span>
          </div>
          <span className="sis-kpi-card__value">{transcriptRows.length}</span>
          <span className="sis-kpi-card__note">For selected student</span>
        </div>
      </div>

      {loading ? (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Loading assessments and marks…</p>
        </div>
      ) : error ? (
        <div className="smd-banner smd-banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadData()}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      ) : (
        <>
          {isStaff && (
            <section className="sis-panel sis-no-print" aria-labelledby="marks-entry-heading">
              <div className="sis-panel__head">
                <div>
                  <h2 id="marks-entry-heading" className="sis-panel__title">Bulk Marks Entry</h2>
                  <p className="sis-panel__subtitle">Validates 0 to max marks before submitting.</p>
                </div>
                <button
                  type="button"
                  className="smd-btn smd-btn--primary smd-btn--sm"
                  onClick={handleSaveMarks}
                  disabled={!selectedAssessment || savingMarks || Object.keys(scoreErrors).length > 0}
                >
                  <Save size={14} aria-hidden="true" />
                  <span>{savingMarks ? 'Saving…' : 'Save Marks'}</span>
                </button>
              </div>

              <div className="sis-filters">
                <div className="sis-field-inline sis-field-inline--grow">
                  <label htmlFor="marks-assessment" className="sis-label">Assessment</label>
                  <select
                    id="marks-assessment"
                    className="sis-select"
                    value={selectedAssessmentId}
                    onChange={(e) => setSelectedAssessmentId(e.target.value)}
                  >
                    <option value="">Select assessment</option>
                    {assessments.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title} ({a.subject_name || subjectMap.get(Number(a.subject_id))?.name || 'Subject'}) - Max {a.max_marks}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {!selectedAssessment ? (
                <p className="sis-muted">Create an assessment to begin entering student marks.</p>
              ) : (
                <div className="sis-table-wrap">
                  <table className="sis-table">
                    <thead>
                      <tr>
                        <th>Student</th>
                        <th>Marks (0 - {selectedAssessment.max_marks})</th>
                        <th>Remarks</th>
                      </tr>
                    </thead>
                    <tbody>
                      {students.map((student) => (
                        <tr key={student.id}>
                          <td><strong>{student.name}</strong></td>
                          <td>
                            <input
                              type="number"
                              min={0}
                              max={Number(selectedAssessment.max_marks)}
                              step="0.5"
                              className="sis-input sis-input--compact"
                              aria-label={`Marks for ${student.name}`}
                              value={draftScores[student.id] ?? ''}
                              onChange={(e) => handleScoreChange(student.id, e.target.value)}
                            />
                            {scoreErrors[student.id] && (
                              <div className="smd-field__error" role="alert">{scoreErrors[student.id]}</div>
                            )}
                          </td>
                          <td>
                            <input
                              type="text"
                              maxLength={250}
                              className="sis-input sis-input--compact"
                              placeholder="Optional feedback"
                              aria-label={`Remarks for ${student.name}`}
                              value={draftRemarks[student.id] || ''}
                              onChange={(e) =>
                                setDraftRemarks((prev) => ({
                                  ...prev,
                                  [student.id]: e.target.value,
                                }))
                              }
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          <section className="sis-panel" aria-labelledby="transcript-heading">
            <div className="sis-panel__head">
              <div>
                <h2 id="transcript-heading" className="sis-panel__title">Subject Grades &amp; Transcript</h2>
                <p className="sis-panel__subtitle">Computed percentages, letter grades, and pass/fail status.</p>
              </div>
              {isStaff && students.length > 0 && (
                <div className="sis-field-inline sis-no-print">
                  <label htmlFor="transcript-student" className="sis-label">Student</label>
                  <select
                    id="transcript-student"
                    className="sis-select"
                    value={selectedStudentId}
                    onChange={(e) => setSelectedStudentId(e.target.value)}
                  >
                    {students.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {transcriptRows.length === 0 ? (
              <div className="sis-empty">
                <h3 className="sis-empty__title">No marks recorded yet</h3>
                <p className="sis-empty__copy">GPA and CGPA show Unavailable until graded assessments exist.</p>
              </div>
            ) : (
              <div className="sis-table-wrap">
                <table className="sis-table">
                  <thead>
                    <tr>
                      <th>Subject</th>
                      <th className="sis-table__num">Sem</th>
                      <th className="sis-table__num">Credits</th>
                      <th className="sis-table__num">Obtained / Max</th>
                      <th className="sis-table__num">Percentage</th>
                      <th>Grade</th>
                      <th>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {transcriptRows.map((row) => (
                      <tr key={row.subjectId}>
                        <td>
                          <strong>{row.subjectName}</strong>
                          {row.subjectCode && <div className="sis-table__muted">{row.subjectCode}</div>}
                        </td>
                        <td className="sis-table__num">{row.semester}</td>
                        <td className="sis-table__num">{row.credits}</td>
                        <td className="sis-table__num">{row.obtainedTotal.toFixed(1)} / {row.maxTotal.toFixed(1)}</td>
                        <td className="sis-table__num">{row.percent === null ? 'N/A' : `${row.percent.toFixed(1)}%`}</td>
                        <td><span className="sis-badge sis-badge--accent">{row.grade}</span></td>
                        <td>
                          {row.passed === null ? (
                            <span className="sis-badge sis-badge--neutral">Pending</span>
                          ) : row.passed ? (
                            <span className="sis-badge sis-badge--success">Pass</span>
                          ) : (
                            <span className="sis-badge sis-badge--danger">Fail</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {modalOpen && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setModalOpen(false)}>
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="new-assessment-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="new-assessment-title" className="smd-modal__title">Create Assessment</h2>
              <button type="button" className="smd-icon-btn" onClick={() => setModalOpen(false)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form className="smd-modal__body" onSubmit={handleCreateAssessment}>
              <div className="sis-form-grid">
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="ass-title" className="sis-label">Title</label>
                  <input id="ass-title" className="sis-input" required maxLength={120} value={newAssessment.title} onChange={(e) => setNewAssessment((prev) => ({ ...prev, title: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="ass-sub" className="sis-label">Subject</label>
                  <select id="ass-sub" className="sis-select" required value={newAssessment.subject_id} onChange={(e) => setNewAssessment((prev) => ({ ...prev, subject_id: e.target.value }))}>
                    <option value="">Select subject</option>
                    {subjects.map((sub) => <option key={sub.id} value={sub.id}>{sub.code} - {sub.name}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="ass-type" className="sis-label">Exam Type</label>
                  <select id="ass-type" className="sis-select" value={newAssessment.exam_type} onChange={(e) => setNewAssessment((prev) => ({ ...prev, exam_type: e.target.value }))}>
                    <option value="internal">Internal</option>
                    <option value="assignment">Assignment</option>
                    <option value="midterm">Midterm</option>
                    <option value="semester">Semester</option>
                    <option value="practical">Practical</option>
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="ass-max" className="sis-label">Max Marks</label>
                  <input id="ass-max" type="number" min={1} max={1000} step="0.5" className="sis-input" required value={newAssessment.max_marks} onChange={(e) => setNewAssessment((prev) => ({ ...prev, max_marks: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="ass-weight" className="sis-label">Weightage (%)</label>
                  <input id="ass-weight" type="number" min={0} max={100} step="0.5" className="sis-input" value={newAssessment.weightage} onChange={(e) => setNewAssessment((prev) => ({ ...prev, weightage: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="ass-date" className="sis-label">Date</label>
                  <input id="ass-date" type="date" className="sis-input" value={newAssessment.assessment_date} onChange={(e) => setNewAssessment((prev) => ({ ...prev, assessment_date: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="ass-sem" className="sis-label">Semester Number</label>
                  <input id="ass-sem" type="number" min={1} max={12} className="sis-input" required value={newAssessment.semester_number} onChange={(e) => setNewAssessment((prev) => ({ ...prev, semester_number: e.target.value }))} />
                </div>
              </div>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setModalOpen(false)}>Cancel</button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={creating}>
                  {creating ? 'Creating…' : 'Create Assessment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
