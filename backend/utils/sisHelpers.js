// Deterministic shared helpers for CSV export (formula-injection safe),
// attendance percentages, grade/GPA/CGPA math, and audit logging.

const { getSupabaseClient, isSupabaseConfigured } = require('../config/supabase');

const DEFAULT_ATTENDANCE_SETTINGS = Object.freeze({
  percent: 75,
  lateCountsAsPresent: true,
  excusedExcluded: true,
});

const DEFAULT_GRADING_SCALE = Object.freeze({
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
});

// Defends against CSV / Excel formula injection (=, +, -, @, \t, \r).
function escapeCsvCell(rawValue) {
  const str = rawValue === null || rawValue === undefined ? '' : String(rawValue);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function rowsToCsv(headers, rows) {
  const headerLine = headers.map((h) => escapeCsvCell(h.label || h.key)).join(',');
  const bodyLines = rows.map((row) =>
    headers.map((h) => escapeCsvCell(typeof h.value === 'function' ? h.value(row) : row[h.key])).join(',')
  );
  return [headerLine, ...bodyLines].join('\r\n');
}

// Deterministic attendance percentage calculation using explicit configurable rules.
function calculateAttendanceSummary(records, settings = DEFAULT_ATTENDANCE_SETTINGS) {
  const lateCountsAsPresent = settings?.lateCountsAsPresent !== false;
  const excusedExcluded = settings?.excusedExcluded !== false;
  const threshold = Number.isFinite(Number(settings?.percent)) ? Number(settings.percent) : 75;

  let present = 0;
  let absent = 0;
  let late = 0;
  let excused = 0;

  for (const r of records || []) {
    if (r.status === 'present') present += 1;
    else if (r.status === 'absent') absent += 1;
    else if (r.status === 'late') late += 1;
    else if (r.status === 'excused') excused += 1;
  }

  const total = present + absent + late + excused;
  const countedTotal = excusedExcluded ? present + absent + late : total;
  const attendedCount = lateCountsAsPresent ? present + late : present;
  const percentage =
    countedTotal > 0 ? Math.round((attendedCount / countedTotal) * 10000) / 100 : null;

  return {
    total,
    countedTotal,
    present,
    absent,
    late,
    excused,
    percentage,
    belowThreshold: percentage !== null && percentage < threshold,
    threshold,
    rules: { lateCountsAsPresent, excusedExcluded },
  };
}

// Deterministic grade lookup from configurable grading scale.
function computeGrade(percentage, scale = DEFAULT_GRADING_SCALE) {
  if (!Number.isFinite(percentage)) {
    return { grade: null, points: null, passed: null };
  }
  const bands = Array.isArray(scale?.bands) && scale.bands.length > 0
    ? [...scale.bands].sort((a, b) => b.min - a.min)
    : DEFAULT_GRADING_SCALE.bands;
  const passMin = Number.isFinite(Number(scale?.passMin)) ? Number(scale.passMin) : 40;
  const matched = bands.find((b) => percentage >= Number(b.min)) || bands[bands.length - 1];
  return {
    grade: matched.grade,
    points: Number(matched.points),
    passed: percentage >= passMin,
  };
}

// Credit-weighted GPA/CGPA from subject-level aggregated percentages.
// Returns null when no graded subjects with valid credits exist (never invents values).
function calculateGpa(subjectItems, scale = DEFAULT_GRADING_SCALE) {
  let weightedPoints = 0;
  let totalCredits = 0;
  let countedSubjects = 0;

  for (const item of subjectItems || []) {
    const pct = Number(item.percentage);
    const credits = Number(item.credits);
    if (!Number.isFinite(pct) || !Number.isFinite(credits) || credits <= 0) {
      continue;
    }
    const g = computeGrade(pct, scale);
    if (g.points !== null) {
      weightedPoints += g.points * credits;
      totalCredits += credits;
      countedSubjects += 1;
    }
  }

  if (totalCredits <= 0 || countedSubjects === 0) {
    return null;
  }
  return Math.round((weightedPoints / totalCredits) * 100) / 100;
}

// Safe decimal rounding for fee balances (avoids IEEE 754 float drift).
function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

// Records non-sensitive audit trail events (never stores passwords, tokens, or doc bodies).
async function logAuditEvent({ user, action, entityType, entityId = '', summary = '', changes = {} }) {
  try {
    if (!isSupabaseConfigured()) return;
    const supabase = getSupabaseClient();
    if (!supabase) return;
    await supabase.from('audit_logs').insert({
      actor_id: user?.id || null,
      actor_email: String(user?.email || '').slice(0, 150),
      actor_role: String(user?.role || '').slice(0, 30),
      action: String(action).slice(0, 80),
      entity_type: String(entityType).slice(0, 60),
      entity_id: String(entityId ?? '').slice(0, 100),
      summary: String(summary || '').slice(0, 500),
      changes: changes && typeof changes === 'object' ? changes : {},
    });
  } catch (err) {
    console.error(`Audit log write skipped (${action}): ${err?.code || err?.name || 'error'}`);
  }
}

function parsePositiveId(raw) {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw.trim())) {
    return null;
  }
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) ? n : null;
}

function createHttpError(status, message, errors) {
  const err = new Error(message);
  err.status = status;
  if (errors) err.errors = errors;
  return err;
}

module.exports = {
  DEFAULT_ATTENDANCE_SETTINGS,
  DEFAULT_GRADING_SCALE,
  escapeCsvCell,
  rowsToCsv,
  calculateAttendanceSummary,
  computeGrade,
  calculateGpa,
  roundMoney,
  logAuditEvent,
  parsePositiveId,
  createHttpError,
};
