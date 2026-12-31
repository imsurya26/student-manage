import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  Download,
  Pencil,
  Printer,
  RotateCcw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  apiFetch,
  archiveStudent,
  downloadCsv,
  getCourses,
  getDepartments,
  getSections,
  getStudentDetail,
  getStudentFullProfile,
  restoreStudent,
} from '../services/sisApi';
import { updateStudent } from '../services/studentApi';
import { getInitials } from '../utils/validation';
import StudentForm from '../components/StudentForm';

function extractArray(payload, keys = []) {
  if (Array.isArray(payload)) {
    return payload;
  }
  for (const key of keys) {
    if (Array.isArray(payload?.[key])) {
      return payload[key];
    }
  }
  return [];
}

function formatDate(value) {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) {
    return '—';
  }
  if (num < 1024) {
    return `${num} B`;
  }
  if (num < 1024 * 1024) {
    return `${(num / 1024).toFixed(1)} KB`;
  }
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
}

function statusBadgeClass(status) {
  const normalized = String(status || '').toLowerCase();
  if (normalized === 'active' || normalized === 'paid' || normalized === 'present' || normalized === 'graded' || normalized === 'submitted') {
    return 'sis-badge sis-badge--success';
  }
  if (normalized === 'archived' || normalized === 'absent' || normalized === 'overdue' || normalized === 'failed') {
    return 'sis-badge sis-badge--danger';
  }
  if (normalized === 'inactive' || normalized === 'late' || normalized === 'partial' || normalized === 'pending') {
    return 'sis-badge sis-badge--warning';
  }
  return 'sis-badge sis-badge--neutral';
}

export default function StudentProfilePage() {
  const { id } = useParams();
  const { role, isAdmin, isFaculty, isStaff } = useAuth();
  const effectiveIsFaculty = Boolean(isFaculty || role === 'faculty');
  const effectiveIsStaff = Boolean(isStaff || isAdmin || effectiveIsFaculty);

  const [student, setStudent] = useState(null);
  const [printedDate] = useState(() => new Date().toLocaleDateString());
  const [attendance, setAttendance] = useState(null);
  const [marks, setMarks] = useState(null);
  const [assignments, setAssignments] = useState([]);
  const [fees, setFees] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [activity, setActivity] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [courses, setCourses] = useState([]);
  const [sections, setSections] = useState([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  const loadProfile = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');

      try {
        let targetId = id;
        if (id === 'me') {
          const ownList = await apiFetch('/students', { signal });
          const rows = extractArray(ownList, ['students', 'items', 'data']);
          if (!rows.length) {
            setStudent(null);
            setError('No student record is linked to your account yet.');
            setLoading(false);
            return;
          }
          targetId = rows[0].id;
        }

        // Prefer combined profile endpoint when available; otherwise hydrate per module.
        let bundle = null;
        try {
          bundle = await getStudentFullProfile(targetId, { signal });
        } catch (err) {
          if (err?.status === 403 || err?.status === 401) {
            throw err;
          }
          bundle = null;
        }

        if (signal?.aborted) {
          return;
        }

        if (bundle && bundle.student) {
          setStudent({
            ...bundle.student,
            department_name: bundle.department?.name || bundle.student.department || '',
            course_name: bundle.course?.name || '',
            section_name: bundle.section?.name || '',
          });
          setAttendance(bundle.attendance || null);
          setMarks({
            records: Array.isArray(bundle.marks) ? bundle.marks : extractArray(bundle.marks, ['records', 'marks', 'items']),
            gpa: bundle.gpa ?? null,
            cgpa: bundle.cgpa ?? null,
            scale: bundle.gradingScale || null,
          });
          setAssignments(extractArray(bundle.assignments, ['items', 'assignments']));
          setFees(effectiveIsFaculty ? null : bundle.fees || null);
          setDocuments(effectiveIsFaculty ? [] : extractArray(bundle.documents, ['documents', 'items']));
          setActivity(extractArray(bundle.activity || bundle.auditLogs, ['logs', 'items']));
          setLoading(false);
          return;
        }

        // Hydrate from individual endpoints safely using Promise.allSettled.
        const detailRes = await getStudentDetail(targetId, { signal });
        const record = detailRes?.student || detailRes;
        setStudent(record);

        const requests = [
          apiFetch(`/api/attendance?student_id=${encodeURIComponent(targetId)}`, { signal }),
          apiFetch(`/api/marks?student_id=${encodeURIComponent(targetId)}`, { signal }),
          apiFetch(`/api/assignments?student_id=${encodeURIComponent(targetId)}`, { signal }),
          !effectiveIsFaculty
            ? apiFetch(`/api/fees?student_id=${encodeURIComponent(targetId)}`, { signal })
            : Promise.resolve(null),
          !effectiveIsFaculty
            ? apiFetch(`/api/documents?student_id=${encodeURIComponent(targetId)}`, { signal })
            : Promise.resolve(null),
          isAdmin
            ? apiFetch(`/api/audit?entity_type=student&entity_id=${encodeURIComponent(targetId)}`, { signal })
            : Promise.resolve(null),
        ];

        const [attRes, marksRes, asgnRes, feeRes, docRes, auditRes] = await Promise.allSettled(requests);
        if (signal?.aborted) {
          return;
        }

        setAttendance(attRes.status === 'fulfilled' ? attRes.value : null);
        setMarks(marksRes.status === 'fulfilled' ? marksRes.value : null);
        setAssignments(
          asgnRes.status === 'fulfilled' ? extractArray(asgnRes.value, ['assignments', 'items']) : []
        );
        setFees(!effectiveIsFaculty && feeRes.status === 'fulfilled' ? feeRes.value : null);
        setDocuments(
          !effectiveIsFaculty && docRes.status === 'fulfilled'
            ? extractArray(docRes.value, ['documents', 'items'])
            : []
        );
        setActivity(
          isAdmin && auditRes.status === 'fulfilled'
            ? extractArray(auditRes.value, ['logs', 'auditLogs', 'items'])
            : []
        );
      } catch (err) {
        if (signal?.aborted || err?.name === 'AbortError') {
          return;
        }
        setError(err?.message || 'Unable to load student profile.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [id, effectiveIsFaculty, isAdmin]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadProfile(controller.signal);
    return () => controller.abort();
  }, [loadProfile, reloadToken]);

  useEffect(() => {
    if (!isAdmin) {
      return undefined;
    }
    const controller = new AbortController();
    Promise.allSettled([
      getDepartments({}, { signal: controller.signal }),
      getCourses({}, { signal: controller.signal }),
      getSections({}, { signal: controller.signal }),
    ]).then(([deptRes, courseRes, secRes]) => {
      if (controller.signal.aborted) {
        return;
      }
      if (deptRes.status === 'fulfilled') {
        setDepartments(extractArray(deptRes.value, ['departments', 'items']));
      }
      if (courseRes.status === 'fulfilled') {
        setCourses(extractArray(courseRes.value, ['courses', 'items']));
      }
      if (secRes.status === 'fulfilled') {
        setSections(extractArray(secRes.value, ['sections', 'items']));
      }
    });
    return () => controller.abort();
  }, [isAdmin]);

  async function handleArchiveToggle() {
    if (!isAdmin || !student) {
      return;
    }
    setBusy(true);
    setActionMsg('');
    try {
      if (student.status === 'archived') {
        await restoreStudent(student.id);
        setActionMsg('Student restored to active status.');
      } else {
        await archiveStudent(student.id);
        setActionMsg('Student archived.');
      }
      setReloadToken((prev) => prev + 1);
    } catch (err) {
      setError(err?.message || 'Could not update student status.');
    } finally {
      setBusy(false);
    }
  }

  async function handleEditSubmit(payload) {
    if (!isAdmin || !student) {
      return { ok: false, message: 'Administrator access required.' };
    }
    setBusy(true);
    try {
      await updateStudent(student.id, payload);
      setEditOpen(false);
      setActionMsg('Student record updated.');
      setReloadToken((prev) => prev + 1);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        message: err?.message || 'Unable to update student.',
        errors: err?.errors || {},
      };
    } finally {
      setBusy(false);
    }
  }

  async function handleDocumentDownload(doc) {
    try {
      if (doc.downloadUrl) {
        window.open(doc.downloadUrl, '_blank', 'noopener,noreferrer');
        return;
      }
      const res = await apiFetch(`/api/documents/${encodeURIComponent(doc.id)}/download`);
      if (res?.url) {
        window.open(res.url, '_blank', 'noopener,noreferrer');
      } else {
        await downloadCsv(`/api/documents/${encodeURIComponent(doc.id)}/download`, doc.filename || 'document');
      }
    } catch (err) {
      setError(err?.message || 'Could not download document.');
    }
  }

  if (loading) {
    return (
      <section className="sis-page">
        <div className="sis-empty" role="status">
          Loading student profile…
        </div>
      </section>
    );
  }

  if (error && !student) {
    return (
      <section className="sis-page">
        <div className="sis-empty" role="alert">
          <AlertCircle size={28} aria-hidden="true" />
          <p className="sis-empty__title">Profile unavailable</p>
          <p className="sis-empty__copy">{error}</p>
          <Link
            to={effectiveIsStaff ? '/students' : '/dashboard'}
            className="smd-btn smd-btn--secondary smd-btn--sm"
            style={{ textDecoration: 'none' }}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Back</span>
          </Link>
        </div>
      </section>
    );
  }

  const attendanceSummary = attendance?.overall || attendance?.summary || attendance || {};
  const attendanceRecords = extractArray(attendance, ['recent', 'records', 'history', 'items']);
  const attendanceRules =
    attendanceSummary?.rules || attendance?.settings || attendance?.rules || null;

  const marksSummary = marks?.summary || marks || {};
  const marksRecords = extractArray(marks, ['records', 'marks', 'items']);
  const gpaValue =
    marksSummary.gpa ?? marks?.gpa ?? marksSummary.cgpa ?? marks?.cgpa ?? null;
  const cgpaValue = marksSummary.cgpa ?? marks?.cgpa ?? null;
  const gradingScaleLabel = marksSummary.scaleLabel || marks?.scale?.label || '';

  const feeSummary = fees?.summary || fees || {};
  const feeRecords = extractArray(fees, ['records', 'fees', 'items']);

  const totalDue = feeSummary.totalDue ?? feeSummary.total_due ?? null;
  const totalPaid = feeSummary.totalPaid ?? feeSummary.total_paid ?? null;
  const totalBalance = feeSummary.balance ?? feeSummary.outstanding ?? null;

  return (
    <section className="sis-page">
      {/* Print-only header */}
      <div className="sis-print-only">
        <h2>Student Academic Profile Report</h2>
        <p>
          {student.name}
          {student.register_number ? ` — Register No: ${student.register_number}` : ''}
          {` — Printed ${printedDate}`}
        </p>
      </div>

      {/* Top Actions */}
      <div className="sis-page-head sis-no-print">
        <Link
          to={effectiveIsStaff ? '/students' : '/dashboard'}
          className="smd-btn smd-btn--secondary smd-btn--sm"
          style={{ textDecoration: 'none' }}
        >
          <ArrowLeft size={15} aria-hidden="true" />
          <span>{effectiveIsStaff ? 'Back to Students' : 'Back to Dashboard'}</span>
        </Link>

        <div className="sis-page-head__actions">
          <button
            type="button"
            className="smd-btn smd-btn--secondary smd-btn--sm"
            onClick={() => window.print()}
          >
            <Printer size={15} aria-hidden="true" />
            <span>Print report</span>
          </button>
          {isAdmin && (
            <>
              <button
                type="button"
                className="smd-btn smd-btn--secondary smd-btn--sm"
                onClick={() => setEditOpen(true)}
              >
                <Pencil size={15} aria-hidden="true" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                className="smd-btn smd-btn--secondary smd-btn--sm"
                disabled={busy}
                onClick={handleArchiveToggle}
              >
                {student.status === 'archived' ? (
                  <>
                    <RotateCcw size={15} aria-hidden="true" />
                    <span>Restore</span>
                  </>
                ) : (
                  <>
                    <Archive size={15} aria-hidden="true" />
                    <span>Archive</span>
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="smd-banner smd-banner--error sis-no-print" role="alert">
          <div className="smd-banner__content">
            <AlertCircle size={17} aria-hidden="true" />
            <span>{error}</span>
          </div>
        </div>
      )}

      {actionMsg && (
        <div className="smd-banner smd-banner--success sis-no-print" role="status">
          <span>{actionMsg}</span>
        </div>
      )}

      {/* Identity & Info Panel */}
      <article className="sis-panel">
        <div className="sis-panel__head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0 }}>
            <div
              className="smd-avatar"
              aria-hidden="true"
              style={{ width: '56px', height: '56px', fontSize: 'var(--text-lg)' }}
            >
              {getInitials(student.name)}
            </div>
            <div style={{ minWidth: 0 }}>
              <h1 className="sis-page-head__title">{student.name}</h1>
              <div className="sis-tag-row" style={{ marginTop: 'var(--space-1)' }}>
                {student.register_number && (
                  <span className="sis-code-chip">{student.register_number}</span>
                )}
                <span className={statusBadgeClass(student.status || 'active')}>
                  {student.status || 'active'}
                </span>
                {student.department && (
                  <span className="sis-badge sis-badge--accent">{student.department}</span>
                )}
              </div>
            </div>
          </div>
        </div>

        <dl className="sis-meta-list">
          <div className="sis-meta-item">
            <dt className="sis-meta-item__label">Email address</dt>
            <dd className="sis-meta-item__value">{student.email || '—'}</dd>
          </div>
          <div className="sis-meta-item">
            <dt className="sis-meta-item__label">Phone number</dt>
            <dd className="sis-meta-item__value">{student.phone || '—'}</dd>
          </div>
          <div className="sis-meta-item">
            <dt className="sis-meta-item__label">Username</dt>
            <dd className="sis-meta-item__value">
              {student.username ? `@${student.username}` : '—'}
            </dd>
          </div>
          <div className="sis-meta-item">
            <dt className="sis-meta-item__label">City</dt>
            <dd className="sis-meta-item__value">{student.city || '—'}</dd>
          </div>
          <div className="sis-meta-item">
            <dt className="sis-meta-item__label">Department</dt>
            <dd className="sis-meta-item__value">
              {student.department_name || student.department || '—'}
            </dd>
          </div>
          <div className="sis-meta-item">
            <dt className="sis-meta-item__label">Course</dt>
            <dd className="sis-meta-item__value">{student.course_name || '—'}</dd>
          </div>
          <div className="sis-meta-item">
            <dt className="sis-meta-item__label">Section</dt>
            <dd className="sis-meta-item__value">{student.section_name || '—'}</dd>
          </div>
          <div className="sis-meta-item">
            <dt className="sis-meta-item__label">Semester</dt>
            <dd className="sis-meta-item__value">
              {student.semester_number ? `Semester ${student.semester_number}` : '—'}
            </dd>
          </div>
          <div className="sis-meta-item">
            <dt className="sis-meta-item__label">Enrollment date</dt>
            <dd className="sis-meta-item__value">{formatDate(student.enrollment_date)}</dd>
          </div>
          <div className="sis-meta-item">
            <dt className="sis-meta-item__label">Record ID</dt>
            <dd className="sis-meta-item__value">{student.id}</dd>
          </div>
        </dl>
      </article>

      {/* Attendance Summary & Rules */}
      <article className="sis-panel">
        <div className="sis-panel__head">
          <div>
            <h2 className="sis-panel__title">Attendance Summary</h2>
            <p className="sis-panel__subtitle">
              Calculated from counted sessions using active attendance rules.
            </p>
          </div>
          {attendanceSummary.percentage !== null && attendanceSummary.percentage !== undefined && (
            <span
              className={
                attendanceSummary.belowThreshold
                  ? 'sis-badge sis-badge--danger'
                  : 'sis-badge sis-badge--success'
              }
            >
              {attendanceSummary.belowThreshold ? 'Below threshold' : 'On track'}
            </span>
          )}
        </div>

        <div className="sis-kpi-grid">
          <div className="sis-kpi-card">
            <span className="sis-kpi-card__label">Attendance %</span>
            <span className="sis-kpi-card__value">
              {attendanceSummary.percentage !== null && attendanceSummary.percentage !== undefined
                ? `${attendanceSummary.percentage}%`
                : '—'}
            </span>
          </div>
          <div className="sis-kpi-card">
            <span className="sis-kpi-card__label">Present</span>
            <span className="sis-kpi-card__value">{attendanceSummary.present ?? '—'}</span>
          </div>
          <div className="sis-kpi-card">
            <span className="sis-kpi-card__label">Late</span>
            <span className="sis-kpi-card__value">{attendanceSummary.late ?? '—'}</span>
          </div>
          <div className="sis-kpi-card">
            <span className="sis-kpi-card__label">Absent</span>
            <span className="sis-kpi-card__value">{attendanceSummary.absent ?? '—'}</span>
          </div>
        </div>

        <div className="sis-disclaimer sis-disclaimer--info">
          <span>
            <strong>Attendance rules:</strong>{' '}
            Minimum threshold: {attendanceSummary.threshold ?? 75}%.{' '}
            {attendanceRules
              ? `${attendanceRules.lateCountsAsPresent ? 'Late counts as present.' : 'Late counts as absent.'} ${
                  attendanceRules.excusedExcluded
                    ? 'Excused absences are excluded from the denominator.'
                    : 'Excused absences are included in the denominator.'
                }`
              : 'Configurable via Settings (default: Late counts as present, Excused excluded).'}
          </span>
        </div>

        {attendanceRecords.length > 0 && (
          <div className="sis-table-wrap">
            <table className="sis-table">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Subject</th>
                  <th scope="col">Status</th>
                  <th scope="col">Remarks</th>
                </tr>
              </thead>
              <tbody>
                {attendanceRecords.slice(0, 10).map((row, idx) => (
                  <tr key={row.id ?? idx}>
                    <td>{formatDate(row.session_date || row.date)}</td>
                    <td>{row.subject_name || row.subject_code || '—'}</td>
                    <td>
                      <span className={statusBadgeClass(row.status)}>{row.status}</span>
                    </td>
                    <td>{row.remarks || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>

      {/* Marks & Grades */}
      <article className="sis-panel">
        <div className="sis-panel__head">
          <div>
            <h2 className="sis-panel__title">Marks &amp; Grades</h2>
            <p className="sis-panel__subtitle">
              {gradingScaleLabel || 'Credit-weighted GPA/CGPA computed from recorded assessments.'}
            </p>
          </div>
          <div className="sis-tag-row">
            <span className="sis-badge sis-badge--accent">
              {gpaValue !== null && gpaValue !== undefined ? `GPA: ${gpaValue}` : 'GPA: —'}
            </span>
            <span className="sis-badge sis-badge--info">
              {cgpaValue !== null && cgpaValue !== undefined ? `CGPA: ${cgpaValue}` : 'CGPA: Not enough graded subjects'}
            </span>
          </div>
        </div>

        {!marksRecords.length ? (
          <div className="sis-empty">
            <p className="sis-empty__title">No marks recorded yet</p>
            <p className="sis-empty__copy">Graded assessments will appear here once entered.</p>
          </div>
        ) : (
          <div className="sis-table-wrap">
            <table className="sis-table">
              <thead>
                <tr>
                  <th scope="col">Subject</th>
                  <th scope="col">Assessment</th>
                  <th scope="col">Type</th>
                  <th scope="col" className="sis-table__num">Marks</th>
                  <th scope="col" className="sis-table__num">%</th>
                  <th scope="col">Grade</th>
                </tr>
              </thead>
              <tbody>
                {marksRecords.map((row, idx) => (
                  <tr key={row.id ?? idx}>
                    <td style={{ fontWeight: 600 }}>{row.subject_name || row.subject_code || '—'}</td>
                    <td>{row.assessment_title || row.title || '—'}</td>
                    <td>{row.exam_type || '—'}</td>
                    <td className="sis-table__num">
                      {row.obtained_marks ?? '—'} / {row.max_marks ?? '—'}
                    </td>
                    <td className="sis-table__num">
                      {row.percentage !== undefined && row.percentage !== null ? `${row.percentage}%` : '—'}
                    </td>
                    <td>
                      <span className={statusBadgeClass(row.passed === false ? 'failed' : 'graded')}>
                        {row.grade || '—'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>

      {/* Assignments */}
      <article className="sis-panel">
        <div className="sis-panel__head">
          <div>
            <h2 className="sis-panel__title">Assignments</h2>
            <p className="sis-panel__subtitle">Submission statuses and feedback</p>
          </div>
        </div>

        {!assignments.length ? (
          <div className="sis-empty">
            <p className="sis-empty__title">No assignments found</p>
            <p className="sis-empty__copy">Assigned coursework will display here.</p>
          </div>
        ) : (
          <div className="sis-table-wrap">
            <table className="sis-table">
              <thead>
                <tr>
                  <th scope="col">Title</th>
                  <th scope="col">Subject</th>
                  <th scope="col">Due date</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="sis-table__num">Marks</th>
                </tr>
              </thead>
              <tbody>
                {assignments.map((row, idx) => (
                  <tr key={row.id ?? idx}>
                    <td style={{ fontWeight: 600 }}>{row.title || '—'}</td>
                    <td>{row.subject_name || row.subject_code || '—'}</td>
                    <td>{formatDate(row.due_date)}</td>
                    <td>
                      <span className={statusBadgeClass(row.submission_status || row.status || 'pending')}>
                        {row.submission_status || row.status || 'pending'}
                      </span>
                    </td>
                    <td className="sis-table__num">
                      {row.submission?.marks_obtained !== undefined && row.submission?.marks_obtained !== null
                        ? `${row.submission.marks_obtained} / ${row.max_marks ?? '—'}`
                        : row.marks_obtained !== undefined && row.marks_obtained !== null
                          ? `${row.marks_obtained} / ${row.max_marks ?? '—'}`
                          : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>

      {/* Fees Summary — strictly hidden from faculty */}
      {!effectiveIsFaculty && (
        <article className="sis-panel">
          <div className="sis-panel__head">
            <div>
              <h2 className="sis-panel__title">Fees Summary</h2>
              <p className="sis-panel__subtitle">Administrative ledger records only (no live payment gateway)</p>
            </div>
          </div>

          <div className="sis-kpi-grid">
            <div className="sis-kpi-card">
              <span className="sis-kpi-card__label">Total Due</span>
              <span className="sis-kpi-card__value">{totalDue !== null ? totalDue : '—'}</span>
            </div>
            <div className="sis-kpi-card">
              <span className="sis-kpi-card__label">Total Paid</span>
              <span className="sis-kpi-card__value">{totalPaid !== null ? totalPaid : '—'}</span>
            </div>
            <div className="sis-kpi-card">
              <span className="sis-kpi-card__label">Balance</span>
              <span className="sis-kpi-card__value">{totalBalance !== null ? totalBalance : '—'}</span>
            </div>
          </div>

          {feeRecords.length > 0 && (
            <div className="sis-table-wrap">
              <table className="sis-table">
                <thead>
                  <tr>
                    <th scope="col">Category</th>
                    <th scope="col">Due date</th>
                    <th scope="col" className="sis-table__num">Due</th>
                    <th scope="col" className="sis-table__num">Paid</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {feeRecords.map((row, idx) => (
                    <tr key={row.id ?? idx}>
                      <td style={{ fontWeight: 600 }}>{row.category || '—'}</td>
                      <td>{formatDate(row.due_date)}</td>
                      <td className="sis-table__num">{row.amount_due ?? '—'}</td>
                      <td className="sis-table__num">{row.amount_paid ?? 0}</td>
                      <td>
                        <span className={statusBadgeClass(row.status || 'pending')}>
                          {row.status || 'pending'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>
      )}

      {/* Student Documents — hidden from faculty */}
      {!effectiveIsFaculty && (
        <article className="sis-panel">
          <div className="sis-panel__head">
            <div>
              <h2 className="sis-panel__title">Student Documents</h2>
              <p className="sis-panel__subtitle">Administrative files stored privately per student</p>
            </div>
          </div>

          {!documents.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No documents uploaded</p>
              <p className="sis-empty__copy">ID cards, certificates, or receipts will appear here.</p>
            </div>
          ) : (
            <div className="sis-table-wrap">
              <table className="sis-table">
                <thead>
                  <tr>
                    <th scope="col">Filename</th>
                    <th scope="col">Category</th>
                    <th scope="col" className="sis-table__num">Size</th>
                    <th scope="col">Uploaded</th>
                    <th scope="col" className="sis-table__actions-col sis-no-print">Download</th>
                  </tr>
                </thead>
                <tbody>
                  {documents.map((doc) => (
                    <tr key={doc.id}>
                      <td style={{ fontWeight: 600 }}>{doc.filename}</td>
                      <td>{doc.category || 'general'}</td>
                      <td className="sis-table__num">{formatBytes(doc.file_size)}</td>
                      <td>{formatDate(doc.created_at)}</td>
                      <td className="sis-table__actions-col sis-no-print">
                        <button
                          type="button"
                          className="smd-btn smd-btn--secondary smd-btn--sm"
                          onClick={() => handleDocumentDownload(doc)}
                        >
                          <Download size={14} aria-hidden="true" />
                          <span>Download</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>
      )}

      {/* Activity History */}
      <article className="sis-panel">
        <div className="sis-panel__head">
          <div>
            <h2 className="sis-panel__title">Activity History</h2>
            <p className="sis-panel__subtitle">Recent administrative changes logged for this student</p>
          </div>
        </div>

        {!activity.length ? (
          <div className="sis-empty">
            <p className="sis-empty__title">No activity entries</p>
            <p className="sis-empty__copy">
              {isAdmin
                ? 'Audit events recorded for this student will appear here.'
                : 'Detailed administrative activity logs are visible to administrators.'}
            </p>
          </div>
        ) : (
          <div className="sis-table-wrap">
            <table className="sis-table">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Action</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Summary</th>
                </tr>
              </thead>
              <tbody>
                {activity.map((entry, idx) => (
                  <tr key={entry.id ?? idx}>
                    <td>{formatDate(entry.created_at)}</td>
                    <td>
                      <span className="sis-badge sis-badge--neutral">{entry.action}</span>
                    </td>
                    <td>{entry.actor_email || entry.actor_role || '—'}</td>
                    <td>{entry.summary || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>

      {isAdmin && (
        <StudentForm
          isOpen={editOpen}
          mode="edit"
          initialStudent={student}
          existingStudents={[student]}
          departments={departments}
          courses={courses}
          sections={sections}
          onSubmitStudent={handleEditSubmit}
          onCancel={() => {
            if (!busy) {
              setEditOpen(false);
            }
          }}
          isSubmitting={busy}
        />
      )}
    </section>
  );
}
