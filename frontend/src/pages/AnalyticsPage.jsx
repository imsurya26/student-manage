import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  Download,
  RefreshCw,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAuth } from '../context/AuthContext';
import {
  buildQueryString,
  downloadCsv,
  getAnalyticsInsights,
  getAnalyticsOverview,
  getDepartments,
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

export default function AnalyticsPage() {
  const { isAdmin, isFaculty, isStaff, role } = useAuth();
  const effectiveIsStaff = Boolean(isStaff || isAdmin || isFaculty || role === 'faculty');

  const [departments, setDepartments] = useState([]);
  const [departmentId, setDepartmentId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [analytics, setAnalytics] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    getDepartments({}, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setDepartments(extractArray(res, ['departments', 'items']));
        }
      })
      .catch(() => {
        // Department filter stays empty if catalog is unavailable.
      });
    return () => controller.abort();
  }, []);

  const loadAnalytics = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const params = {
          department_id: departmentId,
          start_date: startDate,
          end_date: endDate,
        };
        const [overviewRes, insightsRes] = await Promise.allSettled([
          getAnalyticsOverview(params, { signal }),
          getAnalyticsInsights(params, { signal }),
        ]);
        if (signal?.aborted) {
          return;
        }
        if (overviewRes.status === 'rejected' && insightsRes.status === 'rejected') {
          throw overviewRes.reason;
        }
        const overview = overviewRes.status === 'fulfilled' ? overviewRes.value : {};
        const insightsList =
          insightsRes.status === 'fulfilled'
            ? extractArray(insightsRes.value, ['insights', 'items'])
            : overview?.insights || [];
        const disclaimer =
          insightsRes.status === 'fulfilled' ? insightsRes.value?.disclaimer || '' : '';
        setAnalytics({ ...overview, insights: insightsList, disclaimer });
      } catch (err) {
        if (signal?.aborted || err?.name === 'AbortError') {
          return;
        }
        setAnalytics(null);
        setError(err?.message || 'Unable to load analytics data.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [departmentId, startDate, endDate]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadAnalytics(controller.signal);
    return () => controller.abort();
  }, [loadAnalytics]);

  async function handleExport() {
    setExportError('');
    try {
      const qs = buildQueryString({
        type: 'attendance',
        department_id: departmentId,
        start_date: startDate,
        end_date: endDate,
      });
      await downloadCsv(`/api/reports/export${qs}`, 'academic-analytics-attendance.csv');
    } catch (err) {
      setExportError(err?.message || 'CSV export is unavailable for this view.');
    }
  }

  const kpis = analytics?.kpis || analytics?.summary || {};
  const charts = analytics?.charts || analytics || {};

  const departmentDistribution = extractArray(charts, [
    'departmentDistribution',
    'department_distribution',
    'studentsByDepartment',
  ]).map((d) => ({
    name: d.name || d.department || d.code || 'Unassigned',
    count: Number(d.count ?? d.students ?? d.value ?? 0),
  }));

  const rawAttDist = charts.attendanceDistribution || charts.attendance_distribution;
  const attendanceDistribution = Array.isArray(rawAttDist)
    ? rawAttDist.map((d) => ({
        name: d.name || d.status || 'Other',
        value: Number(d.value ?? d.count ?? 0),
      }))
    : rawAttDist && typeof rawAttDist === 'object'
      ? [
          { name: 'Present', value: Number(rawAttDist.present ?? 0) },
          { name: 'Late', value: Number(rawAttDist.late ?? 0) },
          { name: 'Excused', value: Number(rawAttDist.excused ?? 0) },
          { name: 'Absent', value: Number(rawAttDist.absent ?? 0) },
        ].filter((item) => item.value > 0)
      : [];

  const subjectPerformance = extractArray(charts, [
    'subjectPerformance',
    'subject_performance',
    'averageMarksBySubject',
  ]).map((s) => ({
    name: s.code || s.subject || s.name || 'Subject',
    average: Number(s.averagePct ?? s.average ?? s.avgPercentage ?? s.avg_percentage ?? s.percentage ?? 0),
  }));

  const attendanceTrend = extractArray(charts, [
    'attendanceTrend',
    'attendance_trend',
    'trend',
  ]).map((t) => ({
    label: t.label || t.date || t.period || '',
    percentage: Number(t.percentage ?? t.rate ?? t.value ?? 0),
  }));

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
                : '—');
      return {
        id: item.id ?? `row-${idx}`,
        title: item.title || item.label || 'Insight',
        category: item.category || item.type || 'Academic',
        severity: item.severity || item.level || 'info',
        metric: metricValue,
        reason: item.reason || item.why || item.explanation || item.description || '—',
        action: item.recommendation || item.recommendedAction || item.action || 'Review underlying records',
        link: item.link_path || item.link || entityLink,
      };
    }
  );

  const hasFilters = Boolean(departmentId || startDate || endDate);

  return (
    <section className="sis-page">
      <div className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Academic Analytics</h1>
          <p className="sis-page-head__subtitle">
            Filterable attendance, marks, and department metrics computed deterministically from
            stored SIS records.
          </p>
        </div>

        <div className="sis-page-head__actions sis-no-print">
          <button
            type="button"
            className="smd-btn smd-btn--secondary smd-btn--sm"
            onClick={() => loadAnalytics()}
            disabled={loading}
          >
            <RefreshCw size={15} aria-hidden="true" />
            <span>Refresh</span>
          </button>
          {effectiveIsStaff && (
            <button
              type="button"
              className="smd-btn smd-btn--secondary smd-btn--sm"
              onClick={handleExport}
            >
              <Download size={15} aria-hidden="true" />
              <span>Export CSV</span>
            </button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="sis-panel sis-no-print">
        <div className="sis-toolbar">
          <div className="sis-filters">
            <div className="sis-field-inline">
              <label htmlFor="analytics-dept" className="sis-label">
                Department
              </label>
              <select
                id="analytics-dept"
                className="sis-select"
                value={departmentId}
                onChange={(event) => setDepartmentId(event.target.value)}
              >
                <option value="">All departments</option>
                {departments.map((dept) => (
                  <option key={dept.id} value={String(dept.id)}>
                    {dept.code ? `${dept.name} (${dept.code})` : dept.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="sis-field-inline">
              <label htmlFor="analytics-start" className="sis-label">
                Start date
              </label>
              <input
                id="analytics-start"
                type="date"
                className="sis-input"
                value={startDate}
                onChange={(event) => setStartDate(event.target.value)}
              />
            </div>

            <div className="sis-field-inline">
              <label htmlFor="analytics-end" className="sis-label">
                End date
              </label>
              <input
                id="analytics-end"
                type="date"
                className="sis-input"
                value={endDate}
                onChange={(event) => setEndDate(event.target.value)}
              />
            </div>
          </div>

          {hasFilters && (
            <button
              type="button"
              className="smd-btn smd-btn--secondary smd-btn--sm"
              onClick={() => {
                setDepartmentId('');
                setStartDate('');
                setEndDate('');
              }}
            >
              Clear filters
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="smd-banner smd-banner--error" role="alert">
          <div className="smd-banner__content">
            <AlertCircle size={18} aria-hidden="true" />
            <span>{error}</span>
          </div>
        </div>
      )}

      {exportError && (
        <div className="smd-banner smd-banner--error" role="alert">
          <div className="smd-banner__content">
            <AlertCircle size={18} aria-hidden="true" />
            <span>{exportError}</span>
          </div>
        </div>
      )}

      {/* KPI Row */}
      <div className="sis-kpi-grid">
        <div className="sis-kpi-card">
          <span className="sis-kpi-card__label">Students in Scope</span>
          <span className="sis-kpi-card__value">
            {loading ? '…' : kpis.activeStudents ?? kpis.active_students ?? '—'}
          </span>
          <span className="sis-kpi-card__note">Matching selected filters</span>
        </div>
        <div className="sis-kpi-card">
          <span className="sis-kpi-card__label">Average Attendance</span>
          <span className="sis-kpi-card__value">
            {loading
              ? '…'
              : (kpis.avgAttendance ?? kpis.averageAttendance) !== undefined &&
                  (kpis.avgAttendance ?? kpis.averageAttendance) !== null
                ? `${kpis.avgAttendance ?? kpis.averageAttendance}%`
                : '—'}
          </span>
          <span className="sis-kpi-card__note">Based on counted sessions</span>
        </div>
        <div className="sis-kpi-card">
          <span className="sis-kpi-card__label">Average Marks</span>
          <span className="sis-kpi-card__value">
            {loading
              ? '…'
              : (kpis.averageScorePct ?? kpis.avgMarks ?? kpis.averageMarks) !== undefined &&
                  (kpis.averageScorePct ?? kpis.avgMarks ?? kpis.averageMarks) !== null
                ? `${kpis.averageScorePct ?? kpis.avgMarks ?? kpis.averageMarks}%`
                : '—'}
          </span>
          <span className="sis-kpi-card__note">Across recorded assessments</span>
        </div>
        <div className="sis-kpi-card">
          <span className="sis-kpi-card__label">Active Signals</span>
          <span className="sis-kpi-card__value">{loading ? '…' : insights.length}</span>
          <span className="sis-kpi-card__note">Deterministic threshold alerts</span>
        </div>
      </div>

      {/* Charts */}
      <div className="sis-chart-grid">
        <article className="sis-chart-card">
          <div className="sis-chart-card__head">
            <div>
              <h2 className="sis-chart-card__title">Students by Department</h2>
              <p className="sis-chart-card__subtitle">Distribution across academic units</p>
            </div>
          </div>
          {!departmentDistribution.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No department data</p>
              <p className="sis-empty__copy">No records match the current filter selection.</p>
            </div>
          ) : (
            <div className="sis-chart-wrap">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={departmentDistribution}>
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
              <h2 className="sis-chart-card__title">Attendance Status Breakdown</h2>
              <p className="sis-chart-card__subtitle">Proportion of recorded session statuses</p>
            </div>
          </div>
          {!attendanceDistribution.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No attendance records</p>
              <p className="sis-empty__copy">Record attendance sessions to view status ratios.</p>
            </div>
          ) : (
            <div className="sis-chart-wrap">
              <ResponsiveContainer width="100%" height={260}>
                <PieChart>
                  <Pie
                    data={attendanceDistribution}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={56}
                    outerRadius={88}
                    paddingAngle={2}
                    isAnimationActive={false}
                  >
                    {attendanceDistribution.map((entry, idx) => (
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
              <p className="sis-chart-card__subtitle">Average score percentage per subject</p>
            </div>
          </div>
          {!subjectPerformance.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No subject marks yet</p>
              <p className="sis-empty__copy">Scores appear once assessments are graded.</p>
            </div>
          ) : (
            <div className="sis-chart-wrap">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={subjectPerformance}>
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
              <p className="sis-chart-card__subtitle">Session-by-session attendance rate</p>
            </div>
          </div>
          {!attendanceTrend.length ? (
            <div className="sis-empty">
              <p className="sis-empty__title">No trend series yet</p>
              <p className="sis-empty__copy">Log sessions across dates to trace changes over time.</p>
            </div>
          ) : (
            <div className="sis-chart-wrap">
              <ResponsiveContainer width="100%" height={260}>
                <LineChart data={attendanceTrend}>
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
                  <Line
                    type="monotone"
                    dataKey="percentage"
                    name="Attendance %"
                    stroke="var(--color-chart-1)"
                    strokeWidth={2}
                    dot={{ r: 3 }}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </article>
      </div>

      {/* Human-Review Disclaimer */}
      <div className="sis-disclaimer" role="note">
        <AlertTriangle size={18} aria-hidden="true" />
        <span>
          <strong>Human-review disclaimer:</strong> All insights below are deterministic threshold
          alerts derived strictly from database records (attendance percentages, assessment averages,
          and due dates). They exist solely to highlight records that may warrant faculty or advisor
          follow-up — never for automated grading, ranking, or disciplinary decisions.
        </span>
      </div>

      {/* Insights Table */}
      <article className="sis-panel">
        <div className="sis-panel__head">
          <div>
            <h2 className="sis-panel__title">Insights Breakdown</h2>
            <p className="sis-panel__subtitle">
              Full explanation of every triggered threshold rule
            </p>
          </div>
        </div>

        {loading ? (
          <p className="sis-muted">Loading insights…</p>
        ) : !insights.length ? (
          <div className="sis-empty">
            <p className="sis-empty__title">No insights triggered</p>
            <p className="sis-empty__copy">
              No configured rules were exceeded for the selected department and date range.
            </p>
          </div>
        ) : (
          <div className="sis-table-wrap">
            <table className="sis-table">
              <thead>
                <tr>
                  <th scope="col">Insight</th>
                  <th scope="col">Category</th>
                  <th scope="col">Severity</th>
                  <th scope="col" className="sis-table__num">Metric</th>
                  <th scope="col">Why triggered</th>
                  <th scope="col">Recommended review</th>
                  <th scope="col" className="sis-table__actions-col">Link</th>
                </tr>
              </thead>
              <tbody>
                {insights.map((row) => (
                  <tr key={row.id}>
                    <td style={{ fontWeight: 600 }}>{row.title}</td>
                    <td>{row.category}</td>
                    <td>
                      <span className={getBadgeClass(row.severity)}>{row.severity}</span>
                    </td>
                    <td className="sis-table__num">{row.metric}</td>
                    <td>{row.reason}</td>
                    <td>{row.action}</td>
                    <td className="sis-table__actions-col">
                      {row.link ? (
                        <Link
                          to={row.link}
                          className="smd-btn smd-btn--secondary smd-btn--sm"
                          style={{ textDecoration: 'none' }}
                        >
                          View
                        </Link>
                      ) : (
                        <span className="sis-table__muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>
    </section>
  );
}
