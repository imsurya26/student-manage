import { useCallback, useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Printer, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch, downloadCsv } from '../services/sisApi';

const REPORT_TYPES = [
  { id: 'students', label: 'Students' },
  { id: 'attendance', label: 'Attendance' },
  { id: 'marks', label: 'Marks' },
  { id: 'assignments', label: 'Assignments' },
  { id: 'departments', label: 'Departments' },
  { id: 'fees', label: 'Fees' },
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
  return Array.isArray(data?.rows) ? data.rows : Array.isArray(data?.items) ? data.items : Array.isArray(data?.data) ? data.data : [];
}

function formatCellValue(val) {
  if (val === null || val === undefined || val === '') {
    return '—';
  }
  if (typeof val === 'boolean') {
    return val ? 'Yes' : 'No';
  }
  if (typeof val === 'object') {
    return JSON.stringify(val);
  }
  return String(val);
}

export default function ReportsPage() {
  const { accessToken } = useAuth();

  const [reportType, setReportType] = useState('students');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [departments, setDepartments] = useState([]);

  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch('/api/departments', { accessToken, signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setDepartments(extractList(res, 'departments'));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [accessToken]);

  const loadReport = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({ type: reportType });
        if (dateFrom) {
          params.set('from', dateFrom);
        }
        if (dateTo) {
          params.set('to', dateTo);
        }
        if (departmentId) {
          params.set('departmentId', departmentId);
        }

        const res = await apiFetch(`/api/reports/summary?${params.toString()}`, {
          accessToken,
          signal,
        });
        if (signal?.aborted) {
          return;
        }
        setRows(extractList(res, 'rows', reportType, 'records'));
        setMeta(res?.summary || res?.meta || null);
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setRows([]);
        setMeta(null);
        setError(err?.message || 'Unable to load report preview.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [accessToken, reportType, dateFrom, dateTo, departmentId]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadReport(controller.signal);
    return () => controller.abort();
  }, [loadReport]);

  async function handleExportCsv() {
    setExporting(true);
    setError('');
    try {
      const params = new URLSearchParams({ type: reportType });
      if (dateFrom) {
        params.set('from', dateFrom);
      }
      if (dateTo) {
        params.set('to', dateTo);
      }
      if (departmentId) {
        params.set('departmentId', departmentId);
      }
      await downloadCsv(
        `/api/reports/export?${params.toString()}`,
        `${reportType}-report-${new Date().toISOString().slice(0, 10)}.csv`,
        { accessToken }
      );
    } catch (err) {
      setError(err?.message || 'Unable to download CSV report.');
    } finally {
      setExporting(false);
    }
  }

  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
  const activeLabel = REPORT_TYPES.find((r) => r.id === reportType)?.label || reportType;

  return (
    <div className="sis-page">
      <div className="sis-print-only">
        <h2>{activeLabel} Report</h2>
        <p>
          Generated: {new Date().toLocaleString()}
          {dateFrom ? ` | From: ${dateFrom}` : ''}
          {dateTo ? ` | To: ${dateTo}` : ''}
        </p>
      </div>

      <header className="sis-page-head sis-no-print">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Reports &amp; Exports</h1>
          <p className="sis-page-head__subtitle">
            Preview live records by category, filter by date or department, download CSV, or print cleanly.
          </p>
        </div>

        <div className="sis-page-head__actions">
          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => window.print()}>
            <Printer size={14} aria-hidden="true" />
            <span>Print Report</span>
          </button>
          <button
            type="button"
            className="smd-btn smd-btn--primary smd-btn--sm"
            onClick={handleExportCsv}
            disabled={exporting}
          >
            <Download size={14} aria-hidden="true" />
            <span>{exporting ? 'Exporting…' : 'Export CSV'}</span>
          </button>
        </div>
      </header>

      <div className="sis-toolbar sis-no-print">
        <div className="sis-filters">
          <div className="sis-field-inline">
            <label htmlFor="rep-type" className="sis-label">Report</label>
            <select id="rep-type" className="sis-select" value={reportType} onChange={(e) => setReportType(e.target.value)}>
              {REPORT_TYPES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </div>
          <div className="sis-field-inline">
            <label htmlFor="rep-dept" className="sis-label">Department</label>
            <select id="rep-dept" className="sis-select" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">All departments</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div className="sis-field-inline">
            <label htmlFor="rep-from" className="sis-label">From</label>
            <input id="rep-from" type="date" className="sis-input" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
          </div>
          <div className="sis-field-inline">
            <label htmlFor="rep-to" className="sis-label">To</label>
            <input id="rep-to" type="date" className="sis-input" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </div>
        </div>

        <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadReport()}>
          <RefreshCw size={14} aria-hidden="true" />
          <span>Run Preview</span>
        </button>
      </div>

      {error && (
        <div className="smd-banner smd-banner--error sis-no-print" role="alert">
          <span>{error}</span>
          <button type="button" className="smd-banner__close" onClick={() => setError('')} aria-label="Dismiss error">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      {meta && typeof meta === 'object' && (
        <div className="sis-kpi-grid">
          {Object.entries(meta).slice(0, 4).map(([k, v]) => (
            <div key={k} className="sis-kpi-card">
              <span className="sis-kpi-card__label">{k.replace(/_/g, ' ')}</span>
              <span className="sis-kpi-card__value">{formatCellValue(v)}</span>
            </div>
          ))}
        </div>
      )}

      {loading ? (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Generating report preview…</p>
        </div>
      ) : rows.length === 0 ? (
        <div className="sis-empty">
          <FileSpreadsheet size={24} aria-hidden="true" />
          <h2 className="sis-empty__title">No matching rows</h2>
          <p className="sis-empty__copy">Adjust the report type, date range, or department filter to view data.</p>
        </div>
      ) : (
        <section className="sis-panel">
          <div className="sis-panel__head">
            <h2 className="sis-panel__title">{activeLabel} Preview ({rows.length} rows)</h2>
          </div>
          <div className="sis-table-wrap">
            <table className="sis-table">
              <thead>
                <tr>
                  {columns.map((col) => (
                    <th key={col}>{col.replace(/_/g, ' ')}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, idx) => (
                  <tr key={row.id ?? idx}>
                    {columns.map((col) => (
                      <td key={col}>{formatCellValue(row[col])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
