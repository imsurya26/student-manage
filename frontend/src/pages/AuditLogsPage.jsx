import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../services/sisApi';

const PAGE_SIZE = 20;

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

export default function AuditLogsPage() {
  const { isAdmin, accessToken } = useAuth();

  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [actionFilter, setActionFilter] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadLogs = useCallback(
    async (signal) => {
      if (!isAdmin) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({
          page: String(page),
          limit: String(PAGE_SIZE),
        });
        if (actionFilter.trim()) {
          params.set('action', actionFilter.trim());
        }
        if (entityFilter.trim()) {
          params.set('entityType', entityFilter.trim());
        }
        const res = await apiFetch(`/api/audit?${params.toString()}`, { accessToken, signal });
        if (signal?.aborted) {
          return;
        }
        const list = extractList(res, 'logs', 'audit_logs', 'auditLogs');
        setLogs(list);
        setTotal(Number(res?.total ?? res?.count ?? list.length));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err?.message || 'Unable to load audit logs.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [accessToken, isAdmin, page, actionFilter, entityFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadLogs(controller.signal);
    return () => controller.abort();
  }, [loadLogs]);

  if (!isAdmin) {
    return (
      <div className="sis-page">
        <div className="sis-empty" role="alert">
          <ShieldAlert size={28} aria-hidden="true" />
          <h1 className="sis-empty__title">Administrator access required</h1>
          <p className="sis-empty__copy">Audit trail logs are visible only to administrator accounts.</p>
        </div>
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="sis-page">
      <header className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Audit Logs</h1>
          <p className="sis-page-head__subtitle">
            Paginated trail of administrative changes across students, academics, fees, documents, and settings.
          </p>
        </div>

        <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadLogs()}>
          <RefreshCw size={14} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </header>

      <div className="sis-toolbar">
        <div className="sis-filters">
          <div className="sis-field-inline">
            <label htmlFor="audit-action" className="sis-label">Action</label>
            <input
              id="audit-action"
              className="sis-input"
              placeholder="e.g. create, update, delete"
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="sis-field-inline">
            <label htmlFor="audit-entity" className="sis-label">Entity</label>
            <input
              id="audit-entity"
              className="sis-input"
              placeholder="e.g. student, fee, setting"
              value={entityFilter}
              onChange={(e) => {
                setEntityFilter(e.target.value);
                setPage(1);
              }}
            />
          </div>
        </div>
      </div>

      {loading ? (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Loading audit entries…</p>
        </div>
      ) : error ? (
        <div className="smd-banner smd-banner--error" role="alert">
          <span>{error}</span>
        </div>
      ) : logs.length === 0 ? (
        <div className="sis-empty">
          <h2 className="sis-empty__title">No audit logs found</h2>
          <p className="sis-empty__copy">Administrative actions matching your filters will appear here.</p>
        </div>
      ) : (
        <>
          <div className="sis-table-wrap">
            <table className="sis-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Actor</th>
                  <th>Role</th>
                  <th>Action</th>
                  <th>Entity</th>
                  <th>Summary</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((entry) => (
                  <tr key={entry.id}>
                    <td className="sis-table__muted">
                      {entry.created_at ? new Date(entry.created_at).toLocaleString() : '—'}
                    </td>
                    <td>{entry.actor_email || entry.actor_id || 'System'}</td>
                    <td><span className="sis-badge sis-badge--neutral">{entry.actor_role || 'system'}</span></td>
                    <td><span className="sis-badge sis-badge--info">{entry.action}</span></td>
                    <td>
                      <span className="sis-code-chip">
                        {entry.entity_type}
                        {entry.entity_id ? `:${entry.entity_id}` : ''}
                      </span>
                    </td>
                    <td>{entry.summary || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="sis-pagination">
            <span>
              Page {page} of {totalPages} ({total} total entries)
            </span>
            <div className="sis-page-head__actions">
              <button
                type="button"
                className="smd-btn smd-btn--secondary smd-btn--sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft size={14} aria-hidden="true" />
                <span>Previous</span>
              </button>
              <button
                type="button"
                className="smd-btn smd-btn--secondary smd-btn--sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                <span>Next</span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
