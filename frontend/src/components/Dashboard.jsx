import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  Award,
  BarChart3,
  Building2,
  Calendar,
  ClipboardCheck,
  FileText,
  Info,
  Megaphone,
  MessageSquare,
  RefreshCw,
  UserCheck,
  UserCircle,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import {
  apiFetch,
  getAnalyticsInsights,
  getAnalyticsOverview,
  getAnnouncements,
  getAssignments,
  getEvents,
} from '../services/sisApi';

const CHART_COLORS = [
  'var(--color-chart-1)',
  'var(--color-chart-2)',
  'var(--color-chart-3)',
  'var(--color-chart-4)',
  'var(--color-chart-5)',
];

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

function firstFinite(values) {
  for (const value of values) {
    if (value === null || value === undefined || value === '') {
      continue;
    }
    const num = Number(value);
    if (Number.isFinite(num)) {
      return num;
    }
  }
  return null;
}

function normalizeDashboardPayload(analytics, fallback = {}) {
  const kpis = analytics?.kpis || analytics?.summary || {};
  const charts = analytics?.charts || analytics || {};

  const deptDistRaw = extractArray(charts, [
    'departmentDistribution',
    'department_distribution',
    'departments',
    'studentsByDepartment',
  ]);
  const departmentDistribution = deptDistRaw
    .map((item) => ({
      name: item.name || item.department || item.code || 'Unassigned',
      count: Number(item.count ?? item.students ?? item.value ?? 0),
    }))
    .filter((item) => Number.isFinite(item.count) && item.count > 0);

  const attDistRaw = charts.attendanceDistribution || charts.attendance_distribution || null;
  let attendanceDistribution = [];
  if (Array.isArray(attDistRaw)) {
    attendanceDistribution = attDistRaw
      .map((item) => ({
        name: item.name || item.status || 'Other',
        value: Number(item.value ?? item.count ?? 0),
      }))
      .filter((item) => Number.isFinite(item.value) && item.value > 0);
  } else if (attDistRaw && typeof attDistRaw === 'object') {
    attendanceDistribution = [
      { name: 'Present', value: Number(attDistRaw.present ?? 0) },
      { name: 'Late', value: Number(attDistRaw.late ?? 0) },
      { name: 'Excused', value: Number(attDistRaw.excused ?? 0) },
      { name: 'Absent', value: Number(attDistRaw.absent ?? 0) },
    ].filter((item) => Number.isFinite(item.value) && item.value > 0);
  }

  const subjectPerfRaw = extractArray(charts, [
    'subjectPerformance',
    'subject_performance',
    'subjects',
    'averageMarksBySubject',
  ]);
  const subjectPerformance = subjectPerfRaw
    .map((item) => ({
      name: item.code || item.subject || item.name || 'Subject',
      average: Number(
        item.averagePct ?? item.average ?? item.avgPercentage ?? item.avg_percentage ?? item.percentage ?? 0
      ),
    }))
    .filter((item) => Number.isFinite(item.average));

  const trendRaw = extractArray(charts, [
    'attendanceTrend',
    'attendance_trend',
    'trend',
  ]);
  const attendanceTrend = trendRaw
    .map((item) => ({
      label: item.label || item.date || item.period || '',
      percentage: Number(item.percentage ?? item.rate ?? item.value ?? 0),
    }))
    .filter((item) => item.label && Number.isFinite(item.percentage));

  const insights = extractArray(analytics, ['insights', 'smartInsights', 'alerts']).map(
    (item, idx) => {
      const entityLink =
        item.entityType === 'student' && item.entityId
          ? `/students/${item.entityId}`
          : item.entityType === 'subject'
            ? '/marks'
            : item.entityType === 'assignment'
              ? '/assignments'
              : item.entityType === 'event'
                ? '/calendar'
                : '';
      const metricValue =
        item.metric ??
        item.value ??
        (item.metrics?.percentage !== undefined
          ? `${item.metrics.percentage}%`
          : item.metrics?.averagePct !== undefined
            ? `${item.metrics.averagePct}%`
            : item.metrics?.missingCount !== undefined
              ? `${item.metrics.missingCount} missing`
              : item.metrics?.count !== undefined
                ? `${item.metrics.count}`
                : '');

      return {
        id: item.id ?? `insight-${idx}`,
        severity: item.severity || item.level || 'info',
        title: item.title || item.label || 'Insight',
        metric: metricValue,
        reason: item.reason || item.why || item.explanation || item.description || '',
        action: item.recommendation || item.recommendedAction || item.action || '',
        link: item.link_path || item.link || entityLink,
      };
    }
  );

  const recentAnnouncements =
    extractArray(analytics, ['recentAnnouncements', 'announcements']).length > 0
      ? extractArray(analytics, ['recentAnnouncements', 'announcements'])
      : fallback.announcements || [];

  const upcomingDeadlines =
    extractArray(analytics, ['upcomingDeadlines', 'deadlines']).length > 0
      ? extractArray(analytics, ['upcomingDeadlines', 'deadlines'])
      : fallback.deadlines || [];

  const activeStudents = firstFinite([
    kpis.activeStudents,
    kpis.active_students,
    kpis.totalStudents,
    fallback.activeStudents,
  ]);
  const departments = firstFinite([
    kpis.departments,
    kpis.departmentCount,
    kpis.totalDepartments,
    fallback.departments,
  ]);
  const faculty = firstFinite([
    kpis.faculty,
    kpis.facultyCount,
    kpis.totalFaculty,
    fallback.faculty,
  ]);
  const avgAttendance = firstFinite([
    kpis.avgAttendance,
    kpis.averageAttendance,
    kpis.avg_attendance,
    kpis.attendancePercentage,
  ]);
  const pendingAssignments = firstFinite([
    kpis.pendingAssignments,
    kpis.pending_assignments,
    fallback.pendingAssignments,
  ]);
  const upcomingExams = firstFinite([
    kpis.upcomingExams,
    kpis.upcoming_exams,
    fallback.upcomingExams,
  ]);

  return {
    kpis: {
      activeStudents,
      departments,
      faculty,
      avgAttendance,
      pendingAssignments,
      upcomingExams,
    },
    charts: {
      departmentDistribution,
      attendanceDistribution,
      subjectPerformance,
      attendanceTrend,
    },
    insights,
    recentAnnouncements: recentAnnouncements.slice(0, 5),
    upcomingDeadlines: upcomingDeadlines.slice(0, 6),
  };
}

function formatDateShort(value) {
  if (!value) {
    return '';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function getInsightClass(severity) {
  if (severity === 'danger' || severity === 'critical' || severity === 'high') {
    return 'sis-insight-card sis-insight-card--danger';
  }
  if (severity === 'warning' || severity === 'medium') {
    return 'sis-insight-card sis-insight-card--warning';
  }
  if (severity === 'success' || severity === 'positive') {
    return 'sis-insight-card sis-insight-card--success';
  }
  return 'sis-insight-card';
}

function getBadgeClass(severity) {
  if (severity === 'danger' || severity === 'critical' || severity === 'high') {
    return 'sis-badge sis-badge--danger';
  }
  if (severity === 'warning' || severity === 'medium') {
    return 'sis-badge sis-badge--warning';
  }
  if (severity === 'success' || severity === 'positive') {
    return 'sis-badge sis-badge--success';
  }
  return 'sis-badge sis-badge--info';
}

export default function Dashboard() {
  const { profile, role, isAdmin, isFaculty, isStaff } = useAuth();
  const effectiveIsFaculty = Boolean(isFaculty || role === 'faculty');
  const effectiveIsStaff = Boolean(isStaff || isAdmin || effectiveIsFaculty);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadDashboard = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    setNotice('');

    try {
      const [analyticsRes, insightsRes, announcementsRes, assignmentsRes, eventsRes] = await Promise.allSettled([
        getAnalyticsOverview({}, { signal }),
        getAnalyticsInsights({}, { signal }),
        getAnnouncements({}, { signal }),
        getAssignments({}, { signal }),
        getEvents({}, { signal }),
      ]);

      if (signal?.aborted) {
        return;
      }

      const analytics = analyticsRes.status === 'fulfilled' ? analyticsRes.value : null;
      const liveInsights =
        insightsRes.status === 'fulfilled'
          ? extractArray(insightsRes.value, ['insights', 'items'])
          : [];
      const announcements =
        announcementsRes.status === 'fulfilled'
          ? extractArray(announcementsRes.value, ['announcements', 'items'])
          : [];
      const assignments =
        assignmentsRes.status === 'fulfilled'
          ? extractArray(assignmentsRes.value, ['assignments', 'items'])
          : [];
      const events =
        eventsRes.status === 'fulfilled'
          ? extractArray(eventsRes.value, ['events', 'items'])
          : [];

      const now = Date.now();
      const pendingAssignmentsList = assignments.filter((a) => {
        if (a.archived) {
          return false;
        }
        const due = a.due_date ? new Date(a.due_date).getTime() : NaN;
        return Number.isFinite(due) && due >= now;
      });

      const upcomingExamsList = events.filter((e) => {
        if (e.event_type !== 'exam') {
          return false;
        }
        const start = e.start_date ? new Date(e.start_date).getTime() : NaN;
        return Number.isFinite(start) && start >= now;
      });

      const deadlines = [
        ...pendingAssignmentsList.map((a) => ({
          id: `asgn-${a.id}`,
          title: a.title,
          type: 'Assignment',
          date: a.due_date,
          path: '/assignments',
        })),
        ...upcomingExamsList.map((e) => ({
          id: `exam-${e.id}`,
          title: e.title,
          type: 'Exam',
          date: e.start_date,
          path: '/calendar',
        })),
      ].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

      const fallback = {
        announcements,
        deadlines,
        pendingAssignments: assignmentsRes.status === 'fulfilled' ? pendingAssignmentsList.length : null,
        upcomingExams: eventsRes.status === 'fulfilled' ? upcomingExamsList.length : null,
      };

      // When /api/analytics is unavailable, read student list count without fabricating charts.
      if (!analytics) {
        const [studentsRes, deptsRes, facultyRes] = await Promise.allSettled([
          apiFetch('/students', { signal }),
          apiFetch('/api/departments', { signal }),
          apiFetch('/api/faculty', { signal }),
        ]);

        if (signal?.aborted) {
          return;
        }

        if (studentsRes.status === 'fulfilled') {
          const rows = extractArray(studentsRes.value, ['students', 'items', 'data']);
          fallback.activeStudents = rows.filter((r) => r?.status !== 'archived').length;
        }
        if (deptsRes.status === 'fulfilled') {
          fallback.departments = extractArray(deptsRes.value, ['departments', 'items']).filter(
            (d) => !d?.archived
          ).length;
        }
        if (facultyRes.status === 'fulfilled') {
          fallback.faculty = extractArray(facultyRes.value, ['faculty', 'items']).filter(
            (f) => !f?.archived
          ).length;
        }

        setNotice(
          'Live analytics endpoint is unavailable; displaying available database counts only.'
        );
      }

      const mergedAnalytics = analytics
        ? { ...analytics, insights: liveInsights.length > 0 ? liveInsights : analytics.insights || [] }
        : { insights: liveInsights };

      setData(normalizeDashboardPayload(mergedAnalytics, fallback));
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') {
        return;
      }
      setError(err?.message || 'Unable to load dashboard analytics.');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadDashboard(controller.signal);
    return () => controller.abort();
  }, [loadDashboard]);

  const greetingName = profile?.full_name?.trim() || profile?.email?.split('@')[0] || 'there';

  const kpiCards = [
    {
      label: effectiveIsStaff ? 'Active Students' : 'Linked Record',
      value: data?.kpis.activeStudents ?? '—',
      note: effectiveIsStaff ? 'Non-archived enrollments' : 'Active profile count',
      icon: Users,
    },
    {
      label: 'Departments',
      value: data?.kpis.departments ?? '—',
      note: 'Academic units',
      icon: Building2,
    },
    {
      label: 'Faculty',
      value: data?.kpis.faculty ?? '—',
      note: 'Active instructors',
      icon: UserCheck,
    },
    {
      label: 'Avg Attendance',
      value: data?.kpis.avgAttendance !== null && data?.kpis.avgAttendance !== undefined
        ? `${data.kpis.avgAttendance}%`
        : '—',
      note: 'Recorded sessions',
      icon: ClipboardCheck,
    },
    {
      label: 'Pending Assignments',
      value: data?.kpis.pendingAssignments ?? '—',
      note: 'Upcoming due dates',
      icon: FileText,
    },
    {
      label: 'Upcoming Exams',
      value: data?.kpis.upcomingExams ?? '—',
      note: 'Scheduled assessments',
      icon: Calendar,
    },
  ];

  return (
    <section id="dashboard" className="sis-page">
      <div className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Academic Dashboard</h1>
          <p className="sis-page-head__subtitle">
            {effectiveIsStaff
              ? `Welcome back, ${greetingName}. Real-time metrics computed directly from your SIS database.`
              : `Welcome back, ${greetingName}. Your academic overview, announcements, and deadlines.`}
          </p>
        </div>

        <div className="sis-page-head__actions sis-no-print">
          <button
            type="button"
            className="smd-btn smd-btn--secondary smd-btn--sm"
            onClick={() => loadDashboard()}
            disabled={loading}
          >
            <RefreshCw size={15} aria-hidden="true" />
            <span>Refresh</span>
          </button>
          <Link to="/analytics" className="smd-btn smd-btn--secondary smd-btn--sm" style={{ textDecoration: 'none' }}>
            <BarChart3 size={15} aria-hidden="true" />
            <span>Full analytics</span>
          </Link>
          {isAdmin && (
            <Link to="/students" className="smd-btn smd-btn--primary smd-btn--sm" style={{ textDecoration: 'none' }}>
              <UserPlus size={15} aria-hidden="true" />
              <span>Manage students</span>
            </Link>
          )}
          {!effectiveIsStaff && (
            <Link to="/students/me" className="smd-btn smd-btn--primary smd-btn--sm" style={{ textDecoration: 'none' }}>
              <UserCircle size={15} aria-hidden="true" />
              <span>My profile</span>
            </Link>
          )}
        </div>
      </div>

      {/* Quick Actions */}
      <div className="sis-tag-row sis-no-print" aria-label="Quick actions">
        {effectiveIsStaff && (
          <>
            <Link to="/attendance" className="smd-btn smd-btn--secondary smd-btn--sm" style={{ textDecoration: 'none' }}>
              <ClipboardCheck size={14} aria-hidden="true" />
              <span>Mark attendance</span>
            </Link>
            <Link to="/marks" className="smd-btn smd-btn--secondary smd-btn--sm" style={{ textDecoration: 'none' }}>
              <Award size={14} aria-hidden="true" />
              <span>Enter marks</span>
            </Link>
            <Link to="/announcements" className="smd-btn smd-btn--secondary smd-btn--sm" style={{ textDecoration: 'none' }}>
              <Megaphone size={14} aria-hidden="true" />
              <span>Announcements</span>
            </Link>
          </>
        )}
        <Link to="/chatbot" className="smd-btn smd-btn--secondary smd-btn--sm" style={{ textDecoration: 'none' }}>
          <MessageSquare size={14} aria-hidden="true" />
          <span>AI chatbot</span>
        </Link>
      </div>

      {error && (
        <div className="smd-banner smd-banner--error" role="alert">
          <div className="smd-banner__content">
            <AlertCircle size={18} aria-hidden="true" />
            <span>{error}</span>
          </div>
        </div>
      )}

      {notice && (
        <div className="sis-disclaimer sis-disclaimer--info" role="status">
          <Info size={17} aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {/* KPI Row */}
      <div
        className="sis-kpi-grid sis-kpi-grid--3"
        aria-label="Key academic indicators"
      >
        {kpiCards.map((card) => {
          const Icon = card.icon;
          return (
            <div key={card.label} className="sis-kpi-card">
              <div className="sis-kpi-card__top">
                <span className="sis-kpi-card__label">{card.label}</span>
                <Icon size={17} strokeWidth={1.85} className="sis-kpi-card__icon" aria-hidden="true" />
              </div>
              <span className="sis-kpi-card__value">{loading ? '…' : card.value}</span>
              <span className="sis-kpi-card__note">{card.note}</span>
            </div>
          );
        })}
      </div>

      {/* Charts */}
      <div className="sis-chart-grid">
        <article className="sis-chart-card">
          <div className="sis-chart-card__head">
            <div>
              <h2 className="sis-chart-card__title">Department Distribution</h2>
              <p className="sis-chart-card__subtitle">Enrolled students grouped by department</p>
            </div>
          </div>
          {loading ? (
            <div className="sis-empty">Loading chart data…</div>
          ) : !data?.charts.departmentDistribution.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No department records yet</p>
              <p className="sis-empty__copy">
                Add students with assigned departments to see distribution counts here.
              </p>
            </div>
          ) : (
            <div className="sis-chart-wrap">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={data.charts.departmentDistribution}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-chart-grid)" />
                  <XAxis dataKey="name" tick={{ fill: 'var(--color-ink-secondary)', fontSize: 12 }} />
                  <YAxis allowDecimals={false} tick={{ fill: 'var(--color-ink-secondary)', fontSize: 12 }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--color-surface)',
                      border: '1px solid var(--color-border)',
                      color: 'var(--color-ink)',
                    }}
                  />
                  <Bar dataKey="count" name="Students" fill="var(--color-chart-1)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </article>

        <article className="sis-chart-card">
          <div className="sis-chart-card__head">
            <div>
              <h2 className="sis-chart-card__title">Attendance Distribution</h2>
              <p className="sis-chart-card__subtitle">Breakdown of marked session statuses</p>
            </div>
          </div>
          {loading ? (
            <div className="sis-empty">Loading chart data…</div>
          ) : !data?.charts.attendanceDistribution.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No attendance sessions recorded</p>
              <p className="sis-empty__copy">
                Mark attendance for a subject to view Present, Late, Excused, and Absent proportions.
              </p>
            </div>
          ) : (
            <div className="sis-chart-wrap">
              <ResponsiveContainer width="100%" height={260}>
                <PieChart>
                  <Pie
                    data={data.charts.attendanceDistribution}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={56}
                    outerRadius={88}
                    paddingAngle={2}
                    isAnimationActive={false}
                  >
                    {data.charts.attendanceDistribution.map((entry, idx) => (
                      <Cell key={entry.name} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--color-surface)',
                      border: '1px solid var(--color-border)',
                      color: 'var(--color-ink)',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px', color: 'var(--color-ink-secondary)' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </article>

        <article className="sis-chart-card">
          <div className="sis-chart-card__head">
            <div>
              <h2 className="sis-chart-card__title">Subject Performance</h2>
              <p className="sis-chart-card__subtitle">Average assessment percentage by subject</p>
            </div>
          </div>
          {loading ? (
            <div className="sis-empty">Loading chart data…</div>
          ) : !data?.charts.subjectPerformance.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No graded assessments yet</p>
              <p className="sis-empty__copy">
                Enter marks under Marks &amp; Grades to visualize average performance per subject.
              </p>
            </div>
          ) : (
            <div className="sis-chart-wrap">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={data.charts.subjectPerformance}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-chart-grid)" />
                  <XAxis dataKey="name" tick={{ fill: 'var(--color-ink-secondary)', fontSize: 12 }} />
                  <YAxis domain={[0, 100]} unit="%" tick={{ fill: 'var(--color-ink-secondary)', fontSize: 12 }} />
                  <Tooltip
                    formatter={(value) => [`${value}%`, 'Average']}
                    contentStyle={{
                      backgroundColor: 'var(--color-surface)',
                      border: '1px solid var(--color-border)',
                      color: 'var(--color-ink)',
                    }}
                  />
                  <Bar dataKey="average" name="Average %" fill="var(--color-chart-2)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </article>

        <article className="sis-chart-card">
          <div className="sis-chart-card__head">
            <div>
              <h2 className="sis-chart-card__title">Attendance Trend</h2>
              <p className="sis-chart-card__subtitle">Attendance rate over recent recorded dates</p>
            </div>
          </div>
          {loading ? (
            <div className="sis-empty">Loading chart data…</div>
          ) : !data?.charts.attendanceTrend.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No attendance trend data yet</p>
              <p className="sis-empty__copy">
                Once multiple attendance sessions are saved, the percentage trend renders here.
              </p>
            </div>
          ) : (
            <div className="sis-chart-wrap">
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={data.charts.attendanceTrend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--color-chart-grid)" />
                  <XAxis dataKey="label" tick={{ fill: 'var(--color-ink-secondary)', fontSize: 12 }} />
                  <YAxis domain={[0, 100]} unit="%" tick={{ fill: 'var(--color-ink-secondary)', fontSize: 12 }} />
                  <Tooltip
                    formatter={(value) => [`${value}%`, 'Attendance']}
                    contentStyle={{
                      backgroundColor: 'var(--color-surface)',
                      border: '1px solid var(--color-border)',
                      color: 'var(--color-ink)',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="percentage"
                    name="Attendance %"
                    stroke="var(--color-chart-1)"
                    fill="var(--color-surface-accent)"
                    strokeWidth={2}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </article>
      </div>

      {/* Smart Academic Insights */}
      <article className="sis-panel">
        <div className="sis-panel__head">
          <div>
            <h2 className="sis-panel__title">Smart Academic Insights</h2>
            <p className="sis-panel__subtitle">
              Deterministic threshold alerts explaining why each signal was triggered.
            </p>
          </div>
          <Link to="/analytics" className="smd-btn smd-btn--secondary smd-btn--sm" style={{ textDecoration: 'none' }}>
            Inspect all insights
          </Link>
        </div>

        <div className="sis-disclaimer">
          <AlertTriangle size={17} aria-hidden="true" />
          <span>
            Human review required: these alerts are rule-based summaries from current database
            records and must never be used for automated grading or disciplinary decisions.
          </span>
        </div>

        {loading ? (
          <p className="sis-muted">Evaluating insights…</p>
        ) : !data?.insights.length ? (
          <div className="sis-empty">
            <p className="sis-empty__title">No active academic alerts</p>
            <p className="sis-empty__copy">
              Alerts appear here automatically when attendance dips below threshold, assessments
              underperform, or deadlines approach.
            </p>
          </div>
        ) : (
          <div className="sis-grid-2">
            {data.insights.map((insight) => (
              <div key={insight.id} className={getInsightClass(insight.severity)}>
                <div className="sis-panel__head">
                  <h3 className="sis-insight-card__title">{insight.title}</h3>
                  <span className={getBadgeClass(insight.severity)}>
                    {insight.metric ? `${insight.severity} (${insight.metric})` : insight.severity}
                  </span>
                </div>
                {insight.reason && (
                  <p className="sis-insight-card__body">
                    <strong>Why triggered:</strong> {insight.reason}
                  </p>
                )}
                {insight.action && (
                  <p className="sis-insight-card__body">
                    <strong>Suggested review:</strong> {insight.action}
                  </p>
                )}
                {insight.link && (
                  <div>
                    <Link to={insight.link} className="smd-btn smd-btn--secondary smd-btn--sm" style={{ textDecoration: 'none' }}>
                      Open records
                    </Link>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </article>

      {/* Recent Announcements & Upcoming Deadlines */}
      <div className="sis-grid-2">
        <article className="sis-panel">
          <div className="sis-panel__head">
            <div>
              <h2 className="sis-panel__title">Recent Announcements</h2>
              <p className="sis-panel__subtitle">Latest campus and department notices</p>
            </div>
            <Link to="/announcements" className="smd-btn smd-btn--secondary smd-btn--sm" style={{ textDecoration: 'none' }}>
              View all
            </Link>
          </div>

          {loading ? (
            <p className="sis-muted">Loading announcements…</p>
          ) : !data?.recentAnnouncements.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No announcements posted</p>
              <p className="sis-empty__copy">Published notices will appear here.</p>
            </div>
          ) : (
            <div className="sis-card-list">
              {data.recentAnnouncements.map((item) => (
                <div key={item.id} className="sis-insight-card">
                  <div className="sis-panel__head">
                    <span className="sis-insight-card__title">{item.title}</span>
                    {item.is_important && <span className="sis-badge sis-badge--danger">Important</span>}
                  </div>
                  {item.body && (
                    <p className="sis-insight-card__body">
                      {item.body.length > 130 ? `${item.body.slice(0, 130)}…` : item.body}
                    </p>
                  )}
                  <span className="sis-kpi-card__note">
                    {formatDateShort(item.created_at) || 'Recently posted'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </article>

        <article className="sis-panel">
          <div className="sis-panel__head">
            <div>
              <h2 className="sis-panel__title">Upcoming Deadlines</h2>
              <p className="sis-panel__subtitle">Scheduled assignments and exams</p>
            </div>
            <Link to="/calendar" className="smd-btn smd-btn--secondary smd-btn--sm" style={{ textDecoration: 'none' }}>
              Open calendar
            </Link>
          </div>

          {loading ? (
            <p className="sis-muted">Loading deadlines…</p>
          ) : !data?.upcomingDeadlines.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No upcoming deadlines</p>
              <p className="sis-empty__copy">
                Assignments and exams with future dates will show up here.
              </p>
            </div>
          ) : (
            <div className="sis-table-wrap">
              <table className="sis-table">
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    <th scope="col">Type</th>
                    <th scope="col" className="sis-table__num">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {data.upcomingDeadlines.map((entry) => {
                    const typeLabel = entry.type || (entry.kind === 'exam' ? 'Exam' : entry.kind === 'assignment' ? 'Assignment' : entry.kind || 'Deadline');
                    const linkPath = entry.path || (entry.kind === 'assignment' ? '/assignments' : '/calendar');
                    return (
                      <tr key={entry.id || `${entry.title}-${entry.date}`}>
                        <td>
                          <Link to={linkPath} style={{ color: 'var(--color-ink)', fontWeight: 600, textDecoration: 'none' }}>
                            {entry.title}
                          </Link>
                        </td>
                        <td>
                          <span className={typeLabel.toLowerCase() === 'exam' ? 'sis-badge sis-badge--danger' : 'sis-badge sis-badge--warning'}>
                            {typeLabel}
                          </span>
                        </td>
                        <td className="sis-table__num">{formatDateShort(entry.date) || 'TBD'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </article>
      </div>
    </section>
  );
}
