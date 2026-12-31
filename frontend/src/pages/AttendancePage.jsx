import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  Download,
  Info,
  Plus,
  RefreshCw,
  Save,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import { apiFetch, downloadCsv } from '../services/sisApi';

const STATUS_OPTIONS = [
  { value: 'present', label: 'Present' },
  { value: 'absent', label: 'Absent' },
  { value: 'late', label: 'Late' },
  { value: 'excused', label: 'Excused' },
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

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function daysAgoIso(days) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString().slice(0, 10);
}

export default function AttendancePage() {
  const { isStaff, accessToken } = useAuth();

  const [tab, setTab] = useState(isStaff ? 'mark' : 'summary');
  const [subjects, setSubjects] = useState([]);
  const [sections, setSections] = useState([]);
  const [students, setStudents] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [summary, setSummary] = useState(null);
  const [rule, setRule] = useState({
    percent: 75,
    lateCountsAsPresent: true,
    excusedExcluded: true,
  });

  const [dateFrom, setDateFrom] = useState(() => daysAgoIso(30));
  const [dateTo, setDateTo] = useState(() => todayIso());
  const [subjectFilter, setSubjectFilter] = useState('');

  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [recordsByStudent, setRecordsByStudent] = useState({});
  const [remarksByStudent, setRemarksByStudent] = useState({});
  const [savingMarks, setSavingMarks] = useState(false);

  const [sessionModalOpen, setSessionModalOpen] = useState(false);
  const [newSession, setNewSession] = useState({
    subject_id: '',
    section_id: '',
    session_date: todayIso(),
    start_time: '09:00',
    end_time: '10:00',
    topic: '',
  });
  const [creatingSession, setCreatingSession] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [exporting, setExporting] = useState(false);

  const loadBaseData = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams();
        if (dateFrom) {
          params.set('from', dateFrom);
        }
        if (dateTo) {
          params.set('to', dateTo);
        }
        if (subjectFilter) {
          params.set('subjectId', subjectFilter);
        }

        const [subRes, secRes, stuRes, sessRes, sumRes, setRes] = await Promise.all([
          apiFetch('/api/subjects', { accessToken, signal }),
          apiFetch('/api/sections', { accessToken, signal }).catch(() => []),
          apiFetch('/students', { accessToken, signal }).catch(() => []),
          apiFetch(`/api/attendance/sessions?${params.toString()}`, { accessToken, signal }).catch(() => []),
          apiFetch(`/api/attendance/summary?${params.toString()}`, { accessToken, signal }),
          apiFetch('/api/settings', { accessToken, signal }).catch(() => null),
        ]);

        if (signal?.aborted) {
          return;
        }

        const nextSubjects = extractList(subRes, 'subjects');
        const nextSections = extractList(secRes, 'sections', 'class_sections');
        const nextStudents = extractList(stuRes, 'students');
        const nextSessions = extractList(sessRes, 'sessions', 'attendance_sessions');

        setSubjects(nextSubjects);
        setSections(nextSections);
        setStudents(nextStudents);
        setSessions(nextSessions);
        setSummary(sumRes);

        const settingsObj = setRes?.settings || setRes || {};
        const thresholdCfg =
          settingsObj.low_attendance_threshold ||
          (Array.isArray(setRes)
            ? setRes.find((row) => row.key === 'low_attendance_threshold')?.value
            : null);

        if (thresholdCfg && typeof thresholdCfg === 'object') {
          setRule({
            percent: Number(thresholdCfg.percent ?? 75),
            lateCountsAsPresent: thresholdCfg.lateCountsAsPresent !== false,
            excusedExcluded: thresholdCfg.excusedExcluded !== false,
          });
        }

        if (nextSessions.length > 0) {
          setSelectedSessionId((prev) =>
            nextSessions.some((s) => String(s.id) === String(prev)) ? prev : String(nextSessions[0].id)
          );
        }

        setNewSession((prev) => ({
          ...prev,
          subject_id: prev.subject_id || (nextSubjects[0]?.id ? String(nextSubjects[0].id) : ''),
        }));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err?.message || 'Unable to load attendance data.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [accessToken, dateFrom, dateTo, subjectFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadBaseData(controller.signal);
    return () => controller.abort();
  }, [loadBaseData]);

  // Load saved records whenever the active session changes.
  useEffect(() => {
    if (!isStaff || !selectedSessionId) {
      return undefined;
    }
    const controller = new AbortController();
    apiFetch(`/api/attendance/sessions/${selectedSessionId}/records`, { accessToken, signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) {
          return;
        }
        const rows = extractList(res, 'records', 'attendance_records');
        const nextStatus = {};
        const nextRemarks = {};
        for (const row of rows) {
          nextStatus[row.student_id] = row.status;
          nextRemarks[row.student_id] = row.remarks || '';
        }
        setRecordsByStudent(nextStatus);
        setRemarksByStudent(nextRemarks);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setRecordsByStudent({});
          setRemarksByStudent({});
        }
      });
    return () => controller.abort();
  }, [accessToken, isStaff, selectedSessionId]);

  const subjectMap = useMemo(
    () => new Map(subjects.map((s) => [Number(s.id), s])),
    [subjects]
  );
  const sectionMap = useMemo(
    () => new Map(sections.map((s) => [Number(s.id), s])),
    [sections]
  );

  const selectedSession = sessions.find((s) => String(s.id) === String(selectedSessionId)) || null;

  const rosterStudents = useMemo(() => {
    if (!selectedSession?.section_id) {
      return students;
    }
    const scoped = students.filter(
      (s) => Number(s.section_id) === Number(selectedSession.section_id)
    );
    return scoped.length > 0 ? scoped : students;
  }, [selectedSession, students]);

  const subjectSummary = useMemo(
    () => extractList(summary, 'subjectWise', 'bySubject', 'subjectSummary', 'subjects'),
    [summary]
  );

  const studentSummary = useMemo(
    () => extractList(summary, 'studentWise', 'byStudent', 'studentSummary', 'students'),
    [summary]
  );

  const chartData = useMemo(
    () =>
      subjectSummary
        .filter((row) => row.percentage !== null && row.percentage !== undefined)
        .map((row) => ({
          name: row.subject_code || row.code || row.subject_name || `Sub ${row.subject_id}`,
          percentage: Number(Number(row.percentage).toFixed(1)),
        })),
    [subjectSummary]
  );

  const overallPercent =
    summary?.overallPercentage ??
    summary?.overall?.percentage ??
    summary?.overall_percentage ??
    null;

  const lowAttendanceCount = studentSummary.filter(
    (s) => s.percentage !== null && Number(s.percentage) < rule.percent
  ).length;

  async function handleCreateSession(event) {
    event.preventDefault();
    setCreatingSession(true);
    setFeedback(null);
    try {
      const created = await apiFetch('/api/attendance/sessions', {
        method: 'POST',
        body: {
          subject_id: Number(newSession.subject_id),
          section_id: newSession.section_id ? Number(newSession.section_id) : null,
          session_date: newSession.session_date,
          start_time: newSession.start_time || null,
          end_time: newSession.end_time || null,
          topic: newSession.topic.trim(),
        },
        accessToken,
      });
      const createdId = created?.session?.id ?? created?.id;
      setSessionModalOpen(false);
      setNewSession((prev) => ({ ...prev, topic: '' }));
      setFeedback({ type: 'success', message: 'Attendance session created.' });
      await loadBaseData();
      if (createdId) {
        setSelectedSessionId(String(createdId));
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to create attendance session.',
      });
    } finally {
      setCreatingSession(false);
    }
  }

  function handleMarkAll(status) {
    const next = {};
    for (const student of rosterStudents) {
      next[student.id] = status;
    }
    setRecordsByStudent(next);
  }

  async function handleSaveAttendance() {
    if (!selectedSessionId || rosterStudents.length === 0) {
      return;
    }
    setSavingMarks(true);
    setFeedback(null);
    try {
      const records = rosterStudents.map((student) => ({
        student_id: Number(student.id),
        status: recordsByStudent[student.id] || 'present',
        remarks: (remarksByStudent[student.id] || '').trim(),
      }));

      await apiFetch(`/api/attendance/sessions/${selectedSessionId}/records`, {
        method: 'PUT',
        body: { records },
        accessToken,
      });
      setFeedback({ type: 'success', message: `Saved attendance for ${records.length} students.` });
      await loadBaseData();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to save attendance records.',
      });
    } finally {
      setSavingMarks(false);
    }
  }

  async function handleExportCsv() {
    setExporting(true);
    try {
      const params = new URLSearchParams({ type: 'attendance' });
      if (dateFrom) {
        params.set('from', dateFrom);
      }
      if (dateTo) {
        params.set('to', dateTo);
      }
      if (subjectFilter) {
        params.set('subjectId', subjectFilter);
      }
      await downloadCsv(`/api/reports/export?${params.toString()}`, `attendance-${dateFrom}-to-${dateTo}.csv`, {
        accessToken,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to export attendance CSV.',
      });
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="sis-page">
      <header className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Attendance</h1>
          <p className="sis-page-head__subtitle">
            {isStaff
              ? 'Create class sessions, record daily bulk attendance, and track subject and student percentages.'
              : 'Review your attendance percentages and session history across subjects.'}
          </p>
        </div>

        <div className="sis-page-head__actions sis-no-print">
          <button
            type="button"
            className="smd-btn smd-btn--secondary smd-btn--sm"
            onClick={handleExportCsv}
            disabled={exporting}
          >
            <Download size={14} aria-hidden="true" />
            <span>{exporting ? 'Exporting…' : 'Export CSV'}</span>
          </button>
          {isStaff && (
            <button
              type="button"
              className="smd-btn smd-btn--primary smd-btn--sm"
              onClick={() => setSessionModalOpen(true)}
              disabled={subjects.length === 0}
            >
              <Plus size={14} aria-hidden="true" />
              <span>New Session</span>
            </button>
          )}
        </div>
      </header>

      <div className="sis-disclaimer sis-disclaimer--info" role="note">
        <Info size={16} aria-hidden="true" />
        <div>
          <strong>Calculation rule:</strong> Low-attendance threshold is{' '}
          <strong>{rule.percent}%</strong>. Late is{' '}
          <strong>{rule.lateCountsAsPresent ? 'counted as present' : 'counted as absent'}</strong>. Excused is{' '}
          <strong>{rule.excusedExcluded ? 'excluded from the denominator' : 'counted as present'}</strong>.
          You can adjust this under Settings (Admin only).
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

      <div className="sis-kpi-grid">
        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">Overall Attendance</span>
            <CalendarDays size={16} className="sis-kpi-card__icon" aria-hidden="true" />
          </div>
          <span className="sis-kpi-card__value">
            {overallPercent === null || overallPercent === undefined
              ? 'Unavailable'
              : `${Number(overallPercent).toFixed(1)}%`}
          </span>
          <span className="sis-kpi-card__note">Selected date range</span>
        </div>

        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">Sessions Recorded</span>
          </div>
          <span className="sis-kpi-card__value">{sessions.length}</span>
          <span className="sis-kpi-card__note">{dateFrom} to {dateTo}</span>
        </div>

        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">Subjects Tracked</span>
          </div>
          <span className="sis-kpi-card__value">{subjectSummary.length}</span>
          <span className="sis-kpi-card__note">With logged attendance</span>
        </div>

        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">Below {rule.percent}% Alert</span>
            <AlertTriangle size={16} className="sis-kpi-card__icon" aria-hidden="true" />
          </div>
          <span className="sis-kpi-card__value">{lowAttendanceCount}</span>
          <span className="sis-kpi-card__note">Students below threshold</span>
        </div>
      </div>

      <div className="sis-toolbar sis-no-print">
        <div className="sis-filters">
          <div className="sis-field-inline">
            <label htmlFor="att-from" className="sis-label">From</label>
            <input id="att-from" type="date" className="sis-input" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
          </div>
          <div className="sis-field-inline">
            <label htmlFor="att-to" className="sis-label">To</label>
            <input id="att-to" type="date" className="sis-input" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </div>
          <div className="sis-field-inline">
            <label htmlFor="att-sub" className="sis-label">Subject</label>
            <select id="att-sub" className="sis-select" value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)}>
              <option value="">All subjects</option>
              {subjects.map((sub) => (
                <option key={sub.id} value={sub.id}>{sub.code} - {sub.name}</option>
              ))}
            </select>
          </div>
        </div>

        <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadBaseData()}>
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      <div className="sis-tabs" role="tablist" aria-label="Attendance views">
        {isStaff && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'mark'}
            className={tab === 'mark' ? 'sis-tab sis-tab--active' : 'sis-tab'}
            onClick={() => setTab('mark')}
          >
            Mark Attendance
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'summary'}
          className={tab === 'summary' ? 'sis-tab sis-tab--active' : 'sis-tab'}
          onClick={() => setTab('summary')}
        >
          Subject &amp; Student Summary
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'history'}
          className={tab === 'history' ? 'sis-tab sis-tab--active' : 'sis-tab'}
          onClick={() => setTab('history')}
        >
          Session History
        </button>
      </div>

      {loading ? (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Loading attendance records…</p>
        </div>
      ) : error ? (
        <div className="smd-banner smd-banner--error" role="alert">
          <span>{error}</span>
        </div>
      ) : tab === 'mark' && isStaff ? (
        <section className="sis-panel">
          <div className="sis-toolbar">
            <div className="sis-field-inline sis-field-inline--grow">
              <label htmlFor="att-session-select" className="sis-label">Active Session</label>
              <select
                id="att-session-select"
                className="sis-select"
                value={selectedSessionId}
                onChange={(e) => setSelectedSessionId(e.target.value)}
              >
                <option value="">Select a session</option>
                {sessions.map((s) => {
                  const subName = s.subject_name || subjectMap.get(Number(s.subject_id))?.name || `Subject #${s.subject_id}`;
                  const secName = s.section_name || sectionMap.get(Number(s.section_id))?.name || 'All';
                  return (
                    <option key={s.id} value={s.id}>
                      {s.session_date} - {subName} ({secName})
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="sis-page-head__actions">
              <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => handleMarkAll('present')} disabled={!selectedSessionId}>
                All Present
              </button>
              <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => handleMarkAll('absent')} disabled={!selectedSessionId}>
                All Absent
              </button>
              <button type="button" className="smd-btn smd-btn--primary smd-btn--sm" onClick={handleSaveAttendance} disabled={!selectedSessionId || savingMarks}>
                <Save size={14} aria-hidden="true" />
                <span>{savingMarks ? 'Saving…' : 'Save Attendance'}</span>
              </button>
            </div>
          </div>

          {!selectedSessionId ? (
            <div className="sis-empty">
              <h2 className="sis-empty__title">No session selected</h2>
              <p className="sis-empty__copy">Create a new attendance session or choose one from the selector above.</p>
            </div>
          ) : rosterStudents.length === 0 ? (
            <div className="sis-empty">
              <h2 className="sis-empty__title">No students found</h2>
              <p className="sis-empty__copy">Add students to begin recording attendance for this session.</p>
            </div>
          ) : (
            <div className="sis-table-wrap">
              <table className="sis-table">
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>Status</th>
                    <th>Remarks</th>
                  </tr>
                </thead>
                <tbody>
                  {rosterStudents.map((student) => {
                    const currentStatus = recordsByStudent[student.id] || 'present';
                    return (
                      <tr key={student.id}>
                        <td>
                          <strong>{student.name}</strong>
                          <div className="sis-table__muted">{student.department || 'No department'}</div>
                        </td>
                        <td>
                          <div className="sis-radio-group" role="radiogroup" aria-label={`Attendance status for ${student.name}`}>
                            {STATUS_OPTIONS.map((opt) => {
                              const checked = currentStatus === opt.value;
                              return (
                                <label
                                  key={opt.value}
                                  className={checked ? `sis-radio-pill sis-radio-pill--${opt.value}` : 'sis-radio-pill'}
                                >
                                  <input
                                    type="radio"
                                    name={`att-${student.id}`}
                                    value={opt.value}
                                    checked={checked}
                                    onChange={() =>
                                      setRecordsByStudent((prev) => ({
                                        ...prev,
                                        [student.id]: opt.value,
                                      }))
                                    }
                                  />
                                  <span>{opt.label}</span>
                                </label>
                              );
                            })}
                          </div>
                        </td>
                        <td>
                          <input
                            type="text"
                            className="sis-input sis-input--compact"
                            placeholder="Optional note"
                            maxLength={250}
                            aria-label={`Remarks for ${student.name}`}
                            value={remarksByStudent[student.id] || ''}
                            onChange={(e) =>
                              setRemarksByStudent((prev) => ({
                                ...prev,
                                [student.id]: e.target.value,
                              }))
                            }
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : tab === 'summary' ? (
        <div className="sis-page">
          <section className="sis-chart-card">
            <div className="sis-chart-card__head">
              <div>
                <h2 className="sis-chart-card__title">Subject-wise Attendance Percentage</h2>
                <p className="sis-chart-card__subtitle">Dashed line shows the configured {rule.percent}% minimum threshold.</p>
              </div>
            </div>
            {chartData.length === 0 ? (
              <p className="sis-muted">No attendance records available in this date range.</p>
            ) : (
              <div className="sis-chart-wrap" style={{ height: 280 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 10, right: 16, left: 0, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-chart-grid)" />
                    <XAxis dataKey="name" stroke="var(--color-ink-secondary)" fontSize={12} />
                    <YAxis domain={[0, 100]} stroke="var(--color-ink-secondary)" fontSize={12} unit="%" />
                    <Tooltip />
                    <ReferenceLine y={rule.percent} stroke="var(--color-danger)" strokeDasharray="4 4" />
                    <Bar dataKey="percentage" name="Attendance %" fill="var(--color-chart-1)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>

          <div className="sis-grid-2">
            <section className="sis-panel">
              <h2 className="sis-panel__title">By Subject</h2>
              {subjectSummary.length === 0 ? (
                <p className="sis-muted">No subject summary data yet.</p>
              ) : (
                <div className="sis-table-wrap">
                  <table className="sis-table">
                    <thead>
                      <tr>
                        <th>Subject</th>
                        <th className="sis-table__num">Present</th>
                        <th className="sis-table__num">Total</th>
                        <th className="sis-table__num">Rate</th>
                      </tr>
                    </thead>
                    <tbody>
                      {subjectSummary.map((row, idx) => {
                        const pct = row.percentage === null || row.percentage === undefined ? null : Number(row.percentage);
                        const low = pct !== null && pct < rule.percent;
                        const attendedVal =
                          row.present_count ??
                          row.attended ??
                          (row.present ?? 0) + (rule.lateCountsAsPresent ? (row.late ?? 0) : 0);
                        const totalVal = row.countedTotal ?? row.counted_total ?? row.total ?? 0;
                        return (
                          <tr key={row.subject_id ?? idx}>
                            <td><strong>{row.subject_name || row.name || `Subject #${row.subject_id}`}</strong></td>
                            <td className="sis-table__num">{attendedVal}</td>
                            <td className="sis-table__num">{totalVal}</td>
                            <td className="sis-table__num">
                              {pct === null ? (
                                <span className="sis-badge sis-badge--neutral">N/A</span>
                              ) : (
                                <span className={low ? 'sis-badge sis-badge--danger' : 'sis-badge sis-badge--success'}>
                                  {pct.toFixed(1)}%
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="sis-panel">
              <h2 className="sis-panel__title">By Student</h2>
              {studentSummary.length === 0 ? (
                <p className="sis-muted">No student summary data yet.</p>
              ) : (
                <div className="sis-table-wrap">
                  <table className="sis-table">
                    <thead>
                      <tr>
                        <th>Student</th>
                        <th className="sis-table__num">Attended</th>
                        <th className="sis-table__num">Rate</th>
                        <th>Alert</th>
                      </tr>
                    </thead>
                    <tbody>
                      {studentSummary.map((row, idx) => {
                        const pct = row.percentage === null || row.percentage === undefined ? null : Number(row.percentage);
                        const low = pct !== null && pct < rule.percent;
                        const attendedVal =
                          row.present_count ??
                          row.attended ??
                          (row.present ?? 0) + (rule.lateCountsAsPresent ? (row.late ?? 0) : 0);
                        const totalVal = row.countedTotal ?? row.counted_total ?? row.total ?? 0;
                        return (
                          <tr key={row.student_id ?? idx}>
                            <td><strong>{row.student_name || row.name || `Student #${row.student_id}`}</strong></td>
                            <td className="sis-table__num">
                              {attendedVal} / {totalVal}
                            </td>
                            <td className="sis-table__num">{pct === null ? 'N/A' : `${pct.toFixed(1)}%`}</td>
                            <td>
                              {pct === null ? (
                                <span className="sis-badge sis-badge--neutral">No records</span>
                              ) : low ? (
                                <span className="sis-badge sis-badge--danger">Low attendance</span>
                              ) : (
                                <span className="sis-badge sis-badge--success">On track</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        </div>
      ) : (
        <section className="sis-panel">
          <h2 className="sis-panel__title">Session History</h2>
          {sessions.length === 0 ? (
            <p className="sis-muted">No attendance sessions recorded for this range.</p>
          ) : (
            <div className="sis-table-wrap">
              <table className="sis-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Subject</th>
                    <th>Section</th>
                    <th>Time</th>
                    <th>Topic</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s) => (
                    <tr key={s.id}>
                      <td>{s.session_date}</td>
                      <td>{s.subject_name || subjectMap.get(Number(s.subject_id))?.name || `Subject #${s.subject_id}`}</td>
                      <td>{s.section_name || sectionMap.get(Number(s.section_id))?.name || 'All sections'}</td>
                      <td>{s.start_time ? `${s.start_time.slice(0, 5)}${s.end_time ? ` - ${s.end_time.slice(0, 5)}` : ''}` : 'Not set'}</td>
                      <td>{s.topic || 'General session'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {sessionModalOpen && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setSessionModalOpen(false)}>
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="att-new-session-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="att-new-session-title" className="smd-modal__title">Create Attendance Session</h2>
              <button type="button" className="smd-icon-btn" onClick={() => setSessionModalOpen(false)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form className="smd-modal__body" onSubmit={handleCreateSession}>
              <div className="sis-form-grid">
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="sess-subject" className="sis-label">Subject</label>
                  <select
                    id="sess-subject"
                    className="sis-select"
                    required
                    value={newSession.subject_id}
                    onChange={(e) => setNewSession((prev) => ({ ...prev, subject_id: e.target.value }))}
                  >
                    <option value="">Select subject</option>
                    {subjects.map((sub) => (
                      <option key={sub.id} value={sub.id}>{sub.code} - {sub.name}</option>
                    ))}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="sess-section" className="sis-label">Section (optional)</label>
                  <select
                    id="sess-section"
                    className="sis-select"
                    value={newSession.section_id}
                    onChange={(e) => setNewSession((prev) => ({ ...prev, section_id: e.target.value }))}
                  >
                    <option value="">All sections</option>
                    {sections.map((sec) => <option key={sec.id} value={sec.id}>{sec.name}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="sess-date" className="sis-label">Date</label>
                  <input
                    id="sess-date"
                    type="date"
                    className="sis-input"
                    required
                    value={newSession.session_date}
                    onChange={(e) => setNewSession((prev) => ({ ...prev, session_date: e.target.value }))}
                  />
                </div>
                <div className="smd-field">
                  <label htmlFor="sess-start" className="sis-label">Start Time</label>
                  <input
                    id="sess-start"
                    type="time"
                    className="sis-input"
                    value={newSession.start_time}
                    onChange={(e) => setNewSession((prev) => ({ ...prev, start_time: e.target.value }))}
                  />
                </div>
                <div className="smd-field">
                  <label htmlFor="sess-end" className="sis-label">End Time</label>
                  <input
                    id="sess-end"
                    type="time"
                    className="sis-input"
                    value={newSession.end_time}
                    onChange={(e) => setNewSession((prev) => ({ ...prev, end_time: e.target.value }))}
                  />
                </div>
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="sess-topic" className="sis-label">Topic</label>
                  <input
                    id="sess-topic"
                    type="text"
                    maxLength={200}
                    className="sis-input"
                    placeholder="Lecture topic or unit"
                    value={newSession.topic}
                    onChange={(e) => setNewSession((prev) => ({ ...prev, topic: e.target.value }))}
                  />
                </div>
              </div>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setSessionModalOpen(false)}>Cancel</button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={creatingSession}>
                  {creatingSession ? 'Creating…' : 'Create Session'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
