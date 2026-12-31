import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Plus, Printer, Receipt, RefreshCw, Wallet, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../services/sisApi';

const PAYMENT_MODES = [
  { value: 'bank_transfer', label: 'Bank Transfer (Demo)' },
  { value: 'upi_demo', label: 'UPI (Demo)' },
  { value: 'cash', label: 'Cash' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'scholarship', label: 'Scholarship' },
  { value: 'other', label: 'Other' },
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

function fmtMoney(val) {
  const num = Number(val ?? 0);
  return Number.isNaN(num) ? '0.00' : num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function computeRow(record) {
  const due = Number(record.amount_due ?? 0);
  const payments = Array.isArray(record.payments) ? record.payments : [];
  const paidFromList = payments.reduce((sum, p) => sum + Number(p.amount_paid ?? 0), 0);
  const paid =
    record.total_paid !== undefined
      ? Number(record.total_paid)
      : record.amount_paid !== undefined
        ? Number(record.amount_paid)
        : paidFromList;
  const balance =
    record.balance !== undefined ? Math.max(0, Number(record.balance)) : Math.max(0, due - paid);
  const overdue = balance > 0 && record.due_date && new Date(record.due_date).getTime() < Date.now();
  let status = record.status;
  if (!status) {
    if (balance === 0 && due > 0) {
      status = 'paid';
    } else if (overdue) {
      status = 'overdue';
    } else if (paid > 0) {
      status = 'partial';
    } else {
      status = 'pending';
    }
  }
  return { ...record, amount_due: due, amount_paid: paid, balance, status };
}

function statusBadge(status) {
  const normalized = String(status || 'pending').toLowerCase();
  if (normalized === 'paid') {
    return <span className="sis-badge sis-badge--success">Paid</span>;
  }
  if (normalized === 'partial') {
    return <span className="sis-badge sis-badge--info">Partial</span>;
  }
  if (normalized === 'overdue') {
    return <span className="sis-badge sis-badge--danger">Overdue</span>;
  }
  return <span className="sis-badge sis-badge--warning">Pending</span>;
}

export default function FeesPage() {
  const { isAdmin, accessToken } = useAuth();

  const [fees, setFees] = useState([]);
  const [students, setStudents] = useState([]);
  const [years, setYears] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [feeForm, setFeeForm] = useState({
    student_id: '',
    category: 'Tuition Fee',
    description: '',
    amount_due: '',
    due_date: '',
    academic_year_id: '',
  });
  const [savingFee, setSavingFee] = useState(false);

  const [payTarget, setPayTarget] = useState(null);
  const [payForm, setPayForm] = useState({
    amount_paid: '',
    payment_date: new Date().toISOString().slice(0, 10),
    payment_mode: 'bank_transfer',
    reference_code: '',
    notes: '',
  });
  const [savingPay, setSavingPay] = useState(false);
  const [receiptTarget, setReceiptTarget] = useState(null);

  const loadData = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const [fRes, sRes, yRes] = await Promise.all([
          apiFetch('/api/fees', { accessToken, signal }),
          apiFetch('/students', { accessToken, signal }).catch(() => []),
          apiFetch('/api/academic-years', { accessToken, signal }).catch(() => []),
        ]);
        if (signal?.aborted) {
          return;
        }
        const nextStudents = extractList(sRes, 'students');
        setFees(extractList(fRes, 'fees', 'fee_records'));
        setStudents(nextStudents);
        setYears(extractList(yRes, 'academicYears', 'academic_years', 'years'));
        setFeeForm((prev) => ({
          ...prev,
          student_id: prev.student_id || (nextStudents[0]?.id ? String(nextStudents[0].id) : ''),
        }));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err?.message || 'Unable to load fee records.');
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

  const studentMap = useMemo(() => new Map(students.map((s) => [Number(s.id), s])), [students]);
  const computedFees = useMemo(() => fees.map(computeRow), [fees]);

  const kpis = useMemo(() => {
    const totalDue = computedFees.reduce((s, r) => s + r.amount_due, 0);
    const totalPaid = computedFees.reduce((s, r) => s + r.amount_paid, 0);
    const totalBalance = computedFees.reduce((s, r) => s + r.balance, 0);
    const overdueCount = computedFees.filter((r) => r.status === 'overdue').length;
    return { totalDue, totalPaid, totalBalance, overdueCount };
  }, [computedFees]);

  async function handleCreateFee(event) {
    event.preventDefault();
    setSavingFee(true);
    setFeedback(null);
    try {
      await apiFetch('/api/fees', {
        method: 'POST',
        body: {
          student_id: Number(feeForm.student_id),
          category: feeForm.category.trim(),
          description: feeForm.description.trim(),
          amount_due: Number(feeForm.amount_due),
          due_date: feeForm.due_date,
          academic_year_id: feeForm.academic_year_id ? Number(feeForm.academic_year_id) : null,
        },
        accessToken,
      });
      setCreateOpen(false);
      setFeeForm((prev) => ({ ...prev, description: '', amount_due: '', due_date: '' }));
      setFeedback({ type: 'success', message: 'Demo fee record created.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to create fee record.' });
    } finally {
      setSavingFee(false);
    }
  }

  async function handleRecordPayment(event) {
    event.preventDefault();
    if (!payTarget) {
      return;
    }
    setSavingPay(true);
    setFeedback(null);
    try {
      await apiFetch(`/api/fees/${payTarget.id}/payments`, {
        method: 'POST',
        body: {
          amount_paid: Number(payForm.amount_paid),
          payment_date: payForm.payment_date,
          payment_mode: payForm.payment_mode,
          reference_code: payForm.reference_code.trim(),
          notes: payForm.notes.trim(),
        },
        accessToken,
      });
      setPayTarget(null);
      setFeedback({ type: 'success', message: 'Demo payment recorded.' });
      await loadData();
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to record demo payment.' });
    } finally {
      setSavingPay(false);
    }
  }

  function printReceipt(row) {
    setReceiptTarget(row);
    setTimeout(() => {
      window.print();
    }, 100);
  }

  return (
    <div className="sis-page">
      <div className="sis-print-only">
        <h2>Demonstration Fee Payment Acknowledgment</h2>
        <p>Synthetic demonstration fee records only — no real payments are processed.</p>
        {receiptTarget && (
          <p>
            Student: {receiptTarget.student_name || studentMap.get(Number(receiptTarget.student_id))?.name || `Student #${receiptTarget.student_id}`} | Category: {receiptTarget.category} | Due: {fmtMoney(receiptTarget.amount_due)} | Paid: {fmtMoney(receiptTarget.amount_paid)} | Balance: {fmtMoney(receiptTarget.balance)} | Status: {receiptTarget.status}
          </p>
        )}
      </div>

      <header className="sis-page-head sis-no-print">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Fee Management</h1>
          <p className="sis-page-head__subtitle">
            Track fee dues, balances, and demonstration payment acknowledgments.
          </p>
        </div>

        <div className="sis-page-head__actions">
          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadData()}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>Refresh</span>
          </button>
          {isAdmin && (
            <button type="button" className="smd-btn smd-btn--primary smd-btn--sm" onClick={() => setCreateOpen(true)} disabled={students.length === 0}>
              <Plus size={14} aria-hidden="true" />
              <span>Add Fee Record</span>
            </button>
          )}
        </div>
      </header>

      <div className="sis-disclaimer" role="note">
        <AlertTriangle size={16} aria-hidden="true" />
        <div>
          <strong>Synthetic demonstration fee records only — no real payments are processed.</strong>{' '}
          Never enter live card numbers, bank credentials, or real payment references.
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
            <span className="sis-kpi-card__label">Total Billed</span>
            <Wallet size={16} className="sis-kpi-card__icon" aria-hidden="true" />
          </div>
          <span className="sis-kpi-card__value">{fmtMoney(kpis.totalDue)}</span>
          <span className="sis-kpi-card__note">Demonstration units</span>
        </div>

        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">Total Recorded Paid</span>
          </div>
          <span className="sis-kpi-card__value">{fmtMoney(kpis.totalPaid)}</span>
          <span className="sis-kpi-card__note">Recorded demo payments</span>
        </div>

        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">Outstanding Balance</span>
          </div>
          <span className="sis-kpi-card__value">{fmtMoney(kpis.totalBalance)}</span>
          <span className="sis-kpi-card__note">Remaining across records</span>
        </div>

        <div className="sis-kpi-card">
          <div className="sis-kpi-card__top">
            <span className="sis-kpi-card__label">Overdue Records</span>
          </div>
          <span className="sis-kpi-card__value">{kpis.overdueCount}</span>
          <span className="sis-kpi-card__note">Past due date</span>
        </div>
      </div>

      {loading ? (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Loading fee records…</p>
        </div>
      ) : error ? (
        <div className="smd-banner smd-banner--error" role="alert">
          <span>{error}</span>
        </div>
      ) : computedFees.length === 0 ? (
        <div className="sis-empty">
          <Receipt size={24} aria-hidden="true" />
          <h2 className="sis-empty__title">No fee records yet</h2>
          <p className="sis-empty__copy">Create a synthetic demonstration fee record to track balances and acknowledgments.</p>
        </div>
      ) : (
        <div className="sis-table-wrap">
          <table className="sis-table">
            <thead>
              <tr>
                <th>Student</th>
                <th>Category</th>
                <th>Due Date</th>
                <th className="sis-table__num">Amount Due</th>
                <th className="sis-table__num">Paid</th>
                <th className="sis-table__num">Balance</th>
                <th>Status</th>
                <th className="sis-table__actions-col sis-no-print">Actions</th>
              </tr>
            </thead>
            <tbody>
              {computedFees.map((row) => (
                <tr key={row.id}>
                  <td><strong>{row.student_name || studentMap.get(Number(row.student_id))?.name || `Student #${row.student_id}`}</strong></td>
                  <td>
                    {row.category}
                    {row.description && <div className="sis-table__muted">{row.description}</div>}
                  </td>
                  <td>{row.due_date}</td>
                  <td className="sis-table__num">{fmtMoney(row.amount_due)}</td>
                  <td className="sis-table__num">{fmtMoney(row.amount_paid)}</td>
                  <td className="sis-table__num">{fmtMoney(row.balance)}</td>
                  <td>{statusBadge(row.status)}</td>
                  <td className="sis-table__actions-col sis-no-print">
                    <div className="sis-table__actions">
                      {isAdmin && row.balance > 0 && (
                        <button
                          type="button"
                          className="smd-btn smd-btn--primary smd-btn--sm"
                          onClick={() => {
                            setPayTarget(row);
                            setPayForm({
                              amount_paid: String(row.balance.toFixed(2)),
                              payment_date: new Date().toISOString().slice(0, 10),
                              payment_mode: 'bank_transfer',
                              reference_code: '',
                              notes: '',
                            });
                          }}
                        >
                          Record Demo Payment
                        </button>
                      )}
                      <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => printReceipt(row)}>
                        <Printer size={13} aria-hidden="true" />
                        <span>Receipt</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {createOpen && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setCreateOpen(false)}>
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="fee-create-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="fee-create-title" className="smd-modal__title">Add Demo Fee Record</h2>
              <button type="button" className="smd-icon-btn" onClick={() => setCreateOpen(false)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form className="smd-modal__body" onSubmit={handleCreateFee}>
              <div className="sis-form-grid">
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="fee-student" className="sis-label">Student</label>
                  <select id="fee-student" className="sis-select" required value={feeForm.student_id} onChange={(e) => setFeeForm((prev) => ({ ...prev, student_id: e.target.value }))}>
                    <option value="">Select student</option>
                    {students.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="fee-cat" className="sis-label">Category</label>
                  <input id="fee-cat" className="sis-input" required maxLength={80} value={feeForm.category} onChange={(e) => setFeeForm((prev) => ({ ...prev, category: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="fee-yr" className="sis-label">Academic Year</label>
                  <select id="fee-yr" className="sis-select" value={feeForm.academic_year_id} onChange={(e) => setFeeForm((prev) => ({ ...prev, academic_year_id: e.target.value }))}>
                    <option value="">Not specified</option>
                    {years.map((y) => <option key={y.id} value={y.id}>{y.label}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="fee-amount" className="sis-label">Amount Due</label>
                  <input id="fee-amount" type="number" min={0} step="0.01" className="sis-input" required value={feeForm.amount_due} onChange={(e) => setFeeForm((prev) => ({ ...prev, amount_due: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="fee-due" className="sis-label">Due Date</label>
                  <input id="fee-due" type="date" className="sis-input" required value={feeForm.due_date} onChange={(e) => setFeeForm((prev) => ({ ...prev, due_date: e.target.value }))} />
                </div>
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="fee-desc" className="sis-label">Description</label>
                  <input id="fee-desc" className="sis-input" maxLength={300} value={feeForm.description} onChange={(e) => setFeeForm((prev) => ({ ...prev, description: e.target.value }))} />
                </div>
              </div>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setCreateOpen(false)}>Cancel</button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={savingFee}>
                  {savingFee ? 'Saving…' : 'Create Fee'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {payTarget && (
        <div className="smd-modal-backdrop" role="presentation" onClick={() => setPayTarget(null)}>
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="fee-pay-title" onClick={(e) => e.stopPropagation()}>
            <div className="smd-modal__header">
              <h2 id="fee-pay-title" className="smd-modal__title">Record Demo Payment</h2>
              <button type="button" className="smd-icon-btn" onClick={() => setPayTarget(null)} aria-label="Close dialog">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form className="smd-modal__body" onSubmit={handleRecordPayment}>
              <div className="sis-disclaimer" role="note">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>Demonstration record only. Do not enter real financial account details.</span>
              </div>
              <div className="sis-form-grid">
                <div className="smd-field">
                  <label htmlFor="pay-amount" className="sis-label">Amount Paid</label>
                  <input id="pay-amount" type="number" min={0.01} step="0.01" max={payTarget.balance} className="sis-input" required value={payForm.amount_paid} onChange={(e) => setPayForm((prev) => ({ ...prev, amount_paid: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="pay-date" className="sis-label">Payment Date</label>
                  <input id="pay-date" type="date" className="sis-input" required value={payForm.payment_date} onChange={(e) => setPayForm((prev) => ({ ...prev, payment_date: e.target.value }))} />
                </div>
                <div className="smd-field">
                  <label htmlFor="pay-mode" className="sis-label">Mode</label>
                  <select id="pay-mode" className="sis-select" value={payForm.payment_mode} onChange={(e) => setPayForm((prev) => ({ ...prev, payment_mode: e.target.value }))}>
                    {PAYMENT_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </div>
                <div className="smd-field">
                  <label htmlFor="pay-ref" className="sis-label">Demo Reference</label>
                  <input id="pay-ref" className="sis-input" maxLength={80} placeholder="DEMO-REF-001" value={payForm.reference_code} onChange={(e) => setPayForm((prev) => ({ ...prev, reference_code: e.target.value }))} />
                </div>
                <div className="smd-field sis-form-span-2">
                  <label htmlFor="pay-notes" className="sis-label">Notes</label>
                  <input id="pay-notes" className="sis-input" maxLength={300} value={payForm.notes} onChange={(e) => setPayForm((prev) => ({ ...prev, notes: e.target.value }))} />
                </div>
              </div>
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={() => setPayTarget(null)}>Cancel</button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={savingPay}>
                  {savingPay ? 'Recording…' : 'Record Demo Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
