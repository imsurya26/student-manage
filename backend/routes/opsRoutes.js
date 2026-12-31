const crypto = require('crypto');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { getSupabaseClient, isSupabaseConfigured } = require('../config/supabase');
const { requireAuth, requireRole } = require('../middleware/auth');
const { isUnavailableError } = require('../services/studentService');
const {
  rowsToCsv,
  calculateAttendanceSummary,
  computeGrade,
  roundMoney,
  logAuditEvent,
  parsePositiveId,
  createHttpError,
  DEFAULT_ATTENDANCE_SETTINGS,
  DEFAULT_GRADING_SCALE,
} = require('../utils/sisHelpers');

const router = express.Router();

// Every route mounted in opsRoutes requires a verified Supabase JWT and server-loaded role.
router.use(requireAuth);

const DOC_BUCKET = 'student-documents';
const MAX_DOC_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_DOC_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.docx', '.xlsx', '.txt']);
const SAFE_DOC_MIME_MAP = Object.freeze({
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain',
});
const ALLOWED_ANNOUNCEMENT_SCOPES = new Set(['global', 'department', 'section']);
const ALLOWED_PAYMENT_MODES = new Set([
  'cash',
  'bank_transfer',
  'upi_demo',
  'cheque',
  'scholarship',
  'other',
]);
const ALLOWED_FEE_STATUSES = new Set(['paid', 'partial', 'unpaid', 'overdue']);
const ALLOWED_REPORT_TYPES = new Set([
  'students',
  'attendance',
  'marks',
  'assignments',
  'departments',
  'fees',
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEMO_FEE_NOTICE =
  'Fee and payment records are administrative/demo records only. No real payment gateway or card data is processed.';

function ensureDb() {
  if (!isSupabaseConfigured()) {
    throw createHttpError(
      503,
      'Database is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY in backend/.env.'
    );
  }
  const client = getSupabaseClient();
  if (!client) {
    throw createHttpError(503, 'Database is temporarily unavailable. Please try again.');
  }
  return client;
}

// Converts PostgREST/PostgreSQL errors into safe HTTP errors without exposing SQL internals.
function mapOpsDbError(error, fallbackMessage, duplicateMessage = 'A conflicting record already exists.') {
  if (error?.code === '23505') {
    return createHttpError(409, duplicateMessage);
  }
  if (error?.code === '23503') {
    return createHttpError(400, 'Referenced record does not exist.');
  }
  if (error?.code === '23514' || error?.code === '22P02') {
    return createHttpError(400, 'Invalid input data.');
  }
  if (isUnavailableError(error)) {
    return createHttpError(503, 'Database is temporarily unavailable. Please try again.');
  }
  return createHttpError(500, fallbackMessage);
}

// Escapes SQL LIKE wildcards so literal %, _, and \ characters stay escaped in ilike queries.
function escapeLikePattern(value) {
  return String(value || '').replace(/[\\%_]/g, '\\$&');
}

function isValidUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value.trim());
}

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value.trim())) {
    return false;
  }
  const trimmed = value.trim();
  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === trimmed;
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIsoTimestamp(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

function normalizeText(value, { label = 'Field', min = 0, max = 500, required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) {
      throw createHttpError(400, `${label} is required.`);
    }
    return '';
  }
  if (typeof value !== 'string') {
    throw createHttpError(400, `${label} must be a string.`);
  }
  const trimmed = value.trim();
  if (required && !trimmed) {
    throw createHttpError(400, `${label} is required.`);
  }
  if (trimmed.length < min || trimmed.length > max) {
    throw createHttpError(400, `${label} must be between ${min} and ${max} characters.`);
  }
  return trimmed;
}

function parseOptionalPositiveId(raw, label) {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  const parsed =
    typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0
      ? raw
      : parsePositiveId(String(raw));
  if (parsed === null) {
    throw createHttpError(400, `${label} must be a positive integer.`);
  }
  return parsed;
}

function parseMoneyField(raw, label, { allowZero = false } = {}) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num > 100000000) {
    throw createHttpError(400, `${label} must be a valid finite amount.`);
  }
  if (allowZero ? num < 0 : num <= 0) {
    throw createHttpError(
      400,
      allowZero ? `${label} must be zero or greater.` : `${label} must be greater than zero.`
    );
  }
  return roundMoney(num);
}

function parseDateRange(query) {
  const startDate = typeof query.start_date === 'string' ? query.start_date.trim() : '';
  const endDate = typeof query.end_date === 'string' ? query.end_date.trim() : '';

  if (startDate && !isValidIsoDate(startDate)) {
    throw createHttpError(400, 'start_date must use YYYY-MM-DD format.');
  }
  if (endDate && !isValidIsoDate(endDate)) {
    throw createHttpError(400, 'end_date must use YYYY-MM-DD format.');
  }
  if (startDate && endDate && startDate > endDate) {
    throw createHttpError(400, 'start_date cannot be later than end_date.');
  }

  return { startDate: startDate || null, endDate: endDate || null };
}

function isStaffRole(role) {
  return role === 'admin' || role === 'faculty';
}

function isStudentOwnedByUser(student, user) {
  if (!student || !user) return false;
  if (student.user_id && user.id && student.user_id === user.id) return true;
  const studentEmail = typeof student.email === 'string' ? student.email.trim().toLowerCase() : '';
  const userEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  return Boolean(studentEmail && userEmail && studentEmail === userEmail);
}

// Separate parameterized queries avoid .or(...) string interpolation (PostgREST injection safe).
async function getOwnedStudents(supabase, user) {
  const selectCols =
    'id, name, email, department, register_number, department_id, course_id, section_id, academic_year_id, semester_number, enrollment_date, status, user_id, created_at';
  const queries = [];

  if (user?.id) {
    queries.push(supabase.from('students').select(selectCols).eq('user_id', user.id));
  }
  const normalizedEmail = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (normalizedEmail) {
    queries.push(
      supabase.from('students').select(selectCols).ilike('email', escapeLikePattern(normalizedEmail))
    );
  }
  if (queries.length === 0) return [];

  const results = await Promise.all(queries);
  const byId = new Map();
  for (const { data, error } of results) {
    if (error) {
      throw mapOpsDbError(error, 'Failed to resolve student record ownership.');
    }
    for (const row of data || []) {
      if (isStudentOwnedByUser(row, user)) {
        byId.set(row.id, row);
      }
    }
  }
  return Array.from(byId.values()).sort((a, b) => a.id - b.id);
}

async function getAttendanceSettings(supabase) {
  const { data, error } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', 'low_attendance_threshold')
    .maybeSingle();

  if (error || !data?.value || typeof data.value !== 'object') {
    return { ...DEFAULT_ATTENDANCE_SETTINGS };
  }
  const val = data.value;
  return {
    percent: Number.isFinite(Number(val.percent)) ? Number(val.percent) : DEFAULT_ATTENDANCE_SETTINGS.percent,
    lateCountsAsPresent:
      typeof val.lateCountsAsPresent === 'boolean'
        ? val.lateCountsAsPresent
        : DEFAULT_ATTENDANCE_SETTINGS.lateCountsAsPresent,
    excusedExcluded:
      typeof val.excusedExcluded === 'boolean'
        ? val.excusedExcluded
        : DEFAULT_ATTENDANCE_SETTINGS.excusedExcluded,
  };
}

async function getGradingScale(supabase) {
  const { data, error } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', 'grading_scale')
    .maybeSingle();

  if (error || !data?.value || typeof data.value !== 'object') {
    return { ...DEFAULT_GRADING_SCALE };
  }
  return {
    label:
      typeof data.value.label === 'string' && data.value.label.trim()
        ? data.value.label.trim()
        : DEFAULT_GRADING_SCALE.label,
    passMin: Number.isFinite(Number(data.value.passMin))
      ? Number(data.value.passMin)
      : DEFAULT_GRADING_SCALE.passMin,
    bands:
      Array.isArray(data.value.bands) && data.value.bands.length > 0
        ? data.value.bands
        : DEFAULT_GRADING_SCALE.bands,
  };
}

function sanitizeDocFilename(rawName) {
  const input = typeof rawName === 'string' ? rawName : 'document';
  let withoutControl = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      withoutControl += input[i];
    }
  }
  const base = path.posix.basename(withoutControl.replace(/\\/g, '/')).trim();
  const ext = path.extname(base).toLowerCase();
  const stem = base.slice(0, base.length - ext.length).trim() || 'document';
  const safeStem = stem
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120) || 'document';
  return {
    displayName: `${stem.slice(0, 180)}${ext}` || `document${ext}`,
    storageName: `${safeStem}${ext}`,
    ext,
  };
}

// Memory-storage Multer instance for administrative student documents (10 MB cap).
const docMulter = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_DOC_BYTES,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const cleaned = sanitizeDocFilename(file.originalname);
    if (!cleaned.ext || !ALLOWED_DOC_EXTS.has(cleaned.ext)) {
      const err = createHttpError(
        415,
        `File type "${cleaned.ext || 'unknown'}" is not allowed. Allowed types: ${Array.from(ALLOWED_DOC_EXTS).join(', ')}.`
      );
      return cb(err);
    }
    file.sanitizedMeta = cleaned;
    return cb(null, true);
  },
}).single('file');

function handleDocUpload(req, res, next) {
  docMulter(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ message: 'File exceeds the 10 MB maximum size.' });
      }
      if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
        return res.status(400).json({ message: 'Upload a single file under the "file" field.' });
      }
      return res.status(400).json({ message: 'Invalid file upload request.' });
    }
    return next(err);
  });
}

function enrichFeeRecord(feeRow, paymentsForFee, todayStr, studentInfo = null) {
  const amountDue = roundMoney(feeRow.amount_due);
  const totalPaid = roundMoney(
    paymentsForFee.reduce((sum, p) => sum + Number(p.amount_paid || 0), 0)
  );
  const balance = roundMoney(Math.max(0, amountDue - totalPaid));
  let status = 'unpaid';
  if (balance <= 0) {
    status = 'paid';
  } else if (feeRow.due_date && feeRow.due_date < todayStr) {
    status = 'overdue';
  } else if (totalPaid > 0) {
    status = 'partial';
  }

  return {
    id: feeRow.id,
    student_id: feeRow.student_id,
    student: studentInfo,
    category: feeRow.category,
    description: feeRow.description || '',
    amount_due: amountDue,
    total_paid: totalPaid,
    balance,
    status,
    due_date: feeRow.due_date,
    academic_year_id: feeRow.academic_year_id,
    payment_count: paymentsForFee.length,
    created_at: feeRow.created_at,
    updated_at: feeRow.updated_at,
  };
}

function summarizeFees(enrichedFees) {
  let totalDue = 0;
  let totalCollected = 0;
  let totalOutstanding = 0;
  let overdueAmount = 0;
  let paidCount = 0;
  let partialCount = 0;
  let unpaidCount = 0;
  let overdueCount = 0;

  for (const fee of enrichedFees) {
    totalDue += fee.amount_due;
    totalCollected += fee.total_paid;
    totalOutstanding += fee.balance;
    if (fee.status === 'paid') paidCount += 1;
    else if (fee.status === 'partial') partialCount += 1;
    else if (fee.status === 'overdue') {
      overdueCount += 1;
      overdueAmount += fee.balance;
    } else {
      unpaidCount += 1;
    }
  }

  return {
    recordCount: enrichedFees.length,
    totalDue: roundMoney(totalDue),
    totalCollected: roundMoney(totalCollected),
    totalOutstanding: roundMoney(totalOutstanding),
    overdueCount,
    overdueAmount: roundMoney(overdueAmount),
    paidCount,
    partialCount,
    unpaidCount,
    demoRecordOnly: true,
    note: DEMO_FEE_NOTICE,
  };
}

async function fetchDepartmentMap(supabase) {
  const { data, error } = await supabase
    .from('departments')
    .select('id, code, name, head_name, archived')
    .order('name', { ascending: true });
  if (error) throw mapOpsDbError(error, 'Failed to fetch departments.');
  const map = new Map();
  for (const row of data || []) map.set(row.id, row);
  return { rows: data || [], map };
}

async function fetchSubjectMap(supabase) {
  const { data, error } = await supabase
    .from('subjects')
    .select('id, code, name, department_id, course_id, semester_number, credits, archived')
    .order('code', { ascending: true });
  if (error) throw mapOpsDbError(error, 'Failed to fetch subjects.');
  const map = new Map();
  for (const row of data || []) map.set(row.id, row);
  return { rows: data || [], map };
}

function getDepartmentLabel(student, deptMap) {
  if (student?.department_id && deptMap.has(student.department_id)) {
    return deptMap.get(student.department_id).name;
  }
  const raw = typeof student?.department === 'string' ? student.department.trim() : '';
  return raw || 'Unassigned';
}

// ---------------------------------------------------------------------------
// 1. ANNOUNCEMENTS
// ---------------------------------------------------------------------------

// GET /api/announcements -> list announcements with optional scope, department_id, include_archived filters.
router.get('/announcements', async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const scope = typeof req.query.scope === 'string' ? req.query.scope.trim() : '';
    const includeArchived = req.query.include_archived === 'true';
    const departmentId = parseOptionalPositiveId(req.query.department_id, 'department_id');

    if (scope && !ALLOWED_ANNOUNCEMENT_SCOPES.has(scope)) {
      throw createHttpError(400, 'scope must be global, department, or section.');
    }

    let query = supabase
      .from('announcements')
      .select(
        'id, title, body, scope, department_id, section_id, is_important, archived, author_id, created_at, updated_at'
      )
      .order('is_important', { ascending: false })
      .order('created_at', { ascending: false });

    if (!includeArchived) query = query.eq('archived', false);
    if (scope) query = query.eq('scope', scope);
    if (departmentId !== null) query = query.eq('department_id', departmentId);

    const [{ data, error }, deptResult] = await Promise.all([query, fetchDepartmentMap(supabase)]);
    if (error) throw mapOpsDbError(error, 'Failed to fetch announcements.');

    const announcements = (data || []).map((row) => ({
      ...row,
      department_name: row.department_id ? deptResult.map.get(row.department_id)?.name || null : null,
    }));
    return res.status(200).json({ announcements });
  } catch (err) {
    return next(err);
  }
});

// POST /api/announcements -> staff creates an announcement (201 Created).
router.post('/announcements', requireRole('admin', 'faculty'), async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const title = normalizeText(body.title, { label: 'title', min: 2, max: 160, required: true });
    const messageBody = normalizeText(body.body, { label: 'body', min: 1, max: 3000, required: true });
    const scope =
      typeof body.scope === 'string' && body.scope.trim() ? body.scope.trim() : 'global';

    if (!ALLOWED_ANNOUNCEMENT_SCOPES.has(scope)) {
      throw createHttpError(400, 'scope must be global, department, or section.');
    }

    const departmentId = parseOptionalPositiveId(body.department_id, 'department_id');
    const sectionId = parseOptionalPositiveId(body.section_id, 'section_id');
    if (scope === 'department' && departmentId === null) {
      throw createHttpError(400, 'department_id is required when scope is department.');
    }
    if (scope === 'section' && sectionId === null) {
      throw createHttpError(400, 'section_id is required when scope is section.');
    }

    const payload = {
      title,
      body: messageBody,
      scope,
      department_id: scope === 'global' ? null : departmentId,
      section_id: scope === 'section' ? sectionId : null,
      is_important: body.is_important === true,
      author_id: req.user.id,
    };

    const { data, error } = await supabase
      .from('announcements')
      .insert(payload)
      .select(
        'id, title, body, scope, department_id, section_id, is_important, archived, author_id, created_at, updated_at'
      )
      .single();
    if (error) throw mapOpsDbError(error, 'Failed to create announcement.');

    await logAuditEvent({
      user: req.user,
      action: 'announcement.create',
      entityType: 'announcement',
      entityId: data.id,
      summary: `Created announcement "${data.title}" (${data.scope})`,
    });

    return res.status(201).json({ announcement: data });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/announcements/:id -> staff updates whitelisted announcement fields.
router.put('/announcements/:id', requireRole('admin', 'faculty'), async (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (id === null) throw createHttpError(400, 'Invalid announcement ID.');

    const supabase = ensureDb();
    const { data: existing, error: fetchErr } = await supabase
      .from('announcements')
      .select('id, scope, department_id, section_id')
      .eq('id', id)
      .maybeSingle();
    if (fetchErr) throw mapOpsDbError(fetchErr, 'Failed to load announcement.');
    if (!existing) throw createHttpError(404, 'Announcement not found.');

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const updates = {};

    if (body.title !== undefined) {
      updates.title = normalizeText(body.title, { label: 'title', min: 2, max: 160, required: true });
    }
    if (body.body !== undefined) {
      updates.body = normalizeText(body.body, { label: 'body', min: 1, max: 3000, required: true });
    }
    if (body.is_important !== undefined) {
      if (typeof body.is_important !== 'boolean') {
        throw createHttpError(400, 'is_important must be a boolean.');
      }
      updates.is_important = body.is_important;
    }

    const nextScope =
      body.scope !== undefined
        ? typeof body.scope === 'string'
          ? body.scope.trim()
          : ''
        : existing.scope;
    if (!ALLOWED_ANNOUNCEMENT_SCOPES.has(nextScope)) {
      throw createHttpError(400, 'scope must be global, department, or section.');
    }

    const nextDeptId =
      body.department_id !== undefined
        ? parseOptionalPositiveId(body.department_id, 'department_id')
        : existing.department_id;
    const nextSectionId =
      body.section_id !== undefined
        ? parseOptionalPositiveId(body.section_id, 'section_id')
        : existing.section_id;

    if (nextScope === 'department' && nextDeptId === null) {
      throw createHttpError(400, 'department_id is required when scope is department.');
    }
    if (nextScope === 'section' && nextSectionId === null) {
      throw createHttpError(400, 'section_id is required when scope is section.');
    }

    updates.scope = nextScope;
    updates.department_id = nextScope === 'global' ? null : nextDeptId;
    updates.section_id = nextScope === 'section' ? nextSectionId : null;

    const { data, error } = await supabase
      .from('announcements')
      .update(updates)
      .eq('id', id)
      .select(
        'id, title, body, scope, department_id, section_id, is_important, archived, author_id, created_at, updated_at'
      )
      .single();
    if (error) throw mapOpsDbError(error, 'Failed to update announcement.');

    await logAuditEvent({
      user: req.user,
      action: 'announcement.update',
      entityType: 'announcement',
      entityId: data.id,
      summary: `Updated announcement "${data.title}"`,
    });

    return res.status(200).json({ announcement: data });
  } catch (err) {
    return next(err);
  }
});

// POST /api/announcements/:id/archive -> soft-archives (or unarchives) an announcement.
router.post('/announcements/:id/archive', requireRole('admin', 'faculty'), async (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (id === null) throw createHttpError(400, 'Invalid announcement ID.');

    const archived = req.body?.archived !== undefined ? req.body.archived === true : true;
    const supabase = ensureDb();
    const { data, error } = await supabase
      .from('announcements')
      .update({ archived })
      .eq('id', id)
      .select('id, title, archived, updated_at')
      .maybeSingle();
    if (error) throw mapOpsDbError(error, 'Failed to archive announcement.');
    if (!data) throw createHttpError(404, 'Announcement not found.');

    await logAuditEvent({
      user: req.user,
      action: archived ? 'announcement.archive' : 'announcement.restore',
      entityType: 'announcement',
      entityId: data.id,
      summary: `${archived ? 'Archived' : 'Restored'} announcement "${data.title}"`,
    });

    return res.status(200).json({ announcement: data });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------------
// 2. NOTIFICATIONS (own user only + idempotent dedupe_key sync)
// ---------------------------------------------------------------------------

async function syncUserNotifications(supabase, user) {
  const nowIso = new Date().toISOString();
  const plus7Iso = addDaysIsoTimestamp(7);
  const plus14Iso = addDaysIsoTimestamp(14);
  const monthKey = todayIsoDate().slice(0, 7);
  const toInsert = [];

  const [asgnRes, examRes] = await Promise.all([
    supabase
      .from('assignments')
      .select('id, title, due_date, section_id')
      .eq('archived', false)
      .gte('due_date', nowIso)
      .lte('due_date', plus7Iso)
      .order('due_date', { ascending: true })
      .limit(20),
    supabase
      .from('academic_events')
      .select('id, title, start_date')
      .eq('event_type', 'exam')
      .gte('start_date', nowIso)
      .lte('start_date', plus14Iso)
      .order('start_date', { ascending: true })
      .limit(20),
  ]);

  let ownedStudents = [];
  if (user.role === 'student') {
    ownedStudents = await getOwnedStudents(supabase, user);
  }
  const ownedSectionIds = new Set(ownedStudents.map((s) => s.section_id).filter(Boolean));

  if (!asgnRes.error) {
    for (const a of asgnRes.data || []) {
      if (
        user.role === 'student' &&
        a.section_id &&
        ownedSectionIds.size > 0 &&
        !ownedSectionIds.has(a.section_id)
      ) {
        continue;
      }
      const dueStr = String(a.due_date).slice(0, 10);
      toInsert.push({
        user_id: user.id,
        kind: 'assignment',
        title: `Upcoming assignment: ${String(a.title).slice(0, 130)}`,
        message: `Due on ${dueStr}. Review requirements and submit before the deadline.`,
        link_path: '/assignments',
        dedupe_key: `user:${user.id}:assignment:${a.id}`,
      });
    }
  }

  if (!examRes.error) {
    for (const e of examRes.data || []) {
      const startStr = String(e.start_date).slice(0, 10);
      toInsert.push({
        user_id: user.id,
        kind: 'exam',
        title: `Upcoming exam: ${String(e.title).slice(0, 135)}`,
        message: `Scheduled for ${startStr}.`,
        link_path: '/calendar',
        dedupe_key: `user:${user.id}:exam:${e.id}`,
      });
    }
  }

  if (user.role === 'student' && ownedStudents.length > 0) {
    const settings = await getAttendanceSettings(supabase);
    const ownedIds = ownedStudents.map((s) => s.id);
    const { data: attRows, error: attErr } = await supabase
      .from('attendance_records')
      .select('student_id, status')
      .in('student_id', ownedIds);

    if (!attErr && Array.isArray(attRows)) {
      const byStudent = new Map();
      for (const r of attRows) {
        if (!byStudent.has(r.student_id)) byStudent.set(r.student_id, []);
        byStudent.get(r.student_id).push(r);
      }
      for (const student of ownedStudents) {
        const summary = calculateAttendanceSummary(byStudent.get(student.id) || [], settings);
        if (summary.belowThreshold) {
          toInsert.push({
            user_id: user.id,
            kind: 'attendance',
            title: 'Attendance below threshold',
            message: `Your attendance is ${summary.percentage}% (${summary.countedTotal} counted sessions), below the ${summary.threshold}% threshold.`,
            link_path: '/attendance',
            dedupe_key: `user:${user.id}:low_att:${student.id}:${monthKey}`,
          });
        }
      }
    }
  }

  if (toInsert.length > 0) {
    // ignoreDuplicates preserves existing is_read flags on repeated polling.
    await supabase
      .from('notifications')
      .upsert(toInsert, { onConflict: 'dedupe_key', ignoreDuplicates: true });
  }
}

// GET /api/notifications -> syncs idempotent alerts and returns current user's notifications.
router.get('/notifications', async (req, res, next) => {
  try {
    const supabase = ensureDb();
    try {
      await syncUserNotifications(supabase, req.user);
    } catch (syncErr) {
      console.error(`Notification sync skipped: ${syncErr?.code || syncErr?.name || 'error'}`);
    }

    const { data, error } = await supabase
      .from('notifications')
      .select('id, kind, title, message, link_path, is_read, created_at')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw mapOpsDbError(error, 'Failed to fetch notifications.');

    const notifications = data || [];
    const unreadCount = notifications.filter((n) => !n.is_read).length;
    return res.status(200).json({ notifications, unreadCount });
  } catch (err) {
    return next(err);
  }
});

// Static route registered before :id route for clarity and unambiguous matching.
// POST /api/notifications/read-all -> marks all unread notifications for the current user as read.
router.post('/notifications/read-all', async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const { data, error } = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('user_id', req.user.id)
      .eq('is_read', false)
      .select('id');
    if (error) throw mapOpsDbError(error, 'Failed to mark notifications as read.');

    return res.status(200).json({
      message: 'All notifications marked as read.',
      updatedCount: Array.isArray(data) ? data.length : 0,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/notifications/:id/read -> marks a single owned notification as read.
router.post('/notifications/:id/read', async (req, res, next) => {
  try {
    if (!isValidUuid(req.params.id)) {
      throw createHttpError(400, 'Invalid notification ID.');
    }
    const supabase = ensureDb();
    const { data, error } = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('id', req.params.id.trim())
      .eq('user_id', req.user.id)
      .select('id, kind, title, message, link_path, is_read, created_at')
      .maybeSingle();
    if (error) throw mapOpsDbError(error, 'Failed to update notification.');
    if (!data) throw createHttpError(404, 'Notification not found.');

    return res.status(200).json({ notification: data });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------------
// 3. FEES & DEMO PAYMENTS (admin manages; student reads own; faculty -> 403)
// ---------------------------------------------------------------------------

async function loadScopedFeeBundle(supabase, user, { studentFilter = null } = {}) {
  let allowedIds = null;
  if (user.role === 'student') {
    const owned = await getOwnedStudents(supabase, user);
    allowedIds = owned.map((s) => s.id);
    if (studentFilter !== null && !allowedIds.includes(studentFilter)) {
      throw createHttpError(403, 'You can only view your own fee records.');
    }
    if (allowedIds.length === 0) {
      return { fees: [], summary: summarizeFees([]) };
    }
  }

  let feeQuery = supabase
    .from('fee_records')
    .select('id, student_id, category, description, amount_due, due_date, academic_year_id, created_at, updated_at')
    .order('due_date', { ascending: true })
    .order('id', { ascending: true });

  if (studentFilter !== null) {
    feeQuery = feeQuery.eq('student_id', studentFilter);
  } else if (allowedIds !== null) {
    feeQuery = feeQuery.in('student_id', allowedIds);
  }

  const { data: feeRows, error: feeErr } = await feeQuery;
  if (feeErr) throw mapOpsDbError(feeErr, 'Failed to fetch fee records.');

  const fees = feeRows || [];
  if (fees.length === 0) {
    return { fees: [], summary: summarizeFees([]) };
  }

  const feeIds = fees.map((f) => f.id);
  const studentIds = Array.from(new Set(fees.map((f) => f.student_id)));

  const [payRes, stuRes] = await Promise.all([
    supabase
      .from('payment_records')
      .select('id, fee_record_id, amount_paid, payment_date, payment_mode, reference_code, notes, created_at')
      .in('fee_record_id', feeIds)
      .order('payment_date', { ascending: false }),
    supabase
      .from('students')
      .select('id, name, register_number, department, department_id')
      .in('id', studentIds),
  ]);
  if (payRes.error) throw mapOpsDbError(payRes.error, 'Failed to fetch payment records.');
  if (stuRes.error) throw mapOpsDbError(stuRes.error, 'Failed to fetch student metadata.');

  const paymentsByFee = new Map();
  for (const p of payRes.data || []) {
    if (!paymentsByFee.has(p.fee_record_id)) paymentsByFee.set(p.fee_record_id, []);
    paymentsByFee.get(p.fee_record_id).push(p);
  }
  const studentMap = new Map();
  for (const s of stuRes.data || []) studentMap.set(s.id, s);

  const todayStr = todayIsoDate();
  const enriched = fees.map((f) =>
    enrichFeeRecord(f, paymentsByFee.get(f.id) || [], todayStr, studentMap.get(f.student_id) || null)
  );
  return { fees: enriched, summary: summarizeFees(enriched) };
}

// GET /api/fees/summary -> aggregate fee totals (admin: school-wide; student: own; faculty: 403).
router.get('/fees/summary', requireRole('admin', 'student'), async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const { summary } = await loadScopedFeeBundle(supabase, req.user);
    return res.status(200).json({ summary });
  } catch (err) {
    return next(err);
  }
});

// GET /api/fees -> lists fee records with computed total_paid, balance, and status.
router.get('/fees', requireRole('admin', 'student'), async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const studentFilter = parseOptionalPositiveId(req.query.student_id, 'student_id');
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const categoryFilter = typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : '';

    if (statusFilter && !ALLOWED_FEE_STATUSES.has(statusFilter)) {
      throw createHttpError(400, 'status must be paid, partial, unpaid, or overdue.');
    }

    const { fees, summary } = await loadScopedFeeBundle(supabase, req.user, { studentFilter });
    const filtered = fees.filter((f) => {
      if (statusFilter && f.status !== statusFilter) return false;
      if (categoryFilter && !f.category.toLowerCase().includes(categoryFilter)) return false;
      return true;
    });

    return res.status(200).json({
      fees: filtered,
      summary,
      demoRecordOnly: true,
      note: DEMO_FEE_NOTICE,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/fees -> admin creates a fee obligation record.
router.post('/fees', requireRole('admin'), async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const studentId = parseOptionalPositiveId(body.student_id, 'student_id');
    if (studentId === null) throw createHttpError(400, 'student_id is required.');

    const { data: student, error: stuErr } = await supabase
      .from('students')
      .select('id, name, register_number, department')
      .eq('id', studentId)
      .maybeSingle();
    if (stuErr) throw mapOpsDbError(stuErr, 'Failed to verify student.');
    if (!student) throw createHttpError(404, 'Student not found.');

    const category = normalizeText(body.category, { label: 'category', min: 2, max: 80, required: true });
    const description = normalizeText(body.description, { label: 'description', max: 300 });
    const amountDue = parseMoneyField(body.amount_due, 'amount_due', { allowZero: true });
    const dueDate = typeof body.due_date === 'string' ? body.due_date.trim() : '';
    if (!isValidIsoDate(dueDate)) throw createHttpError(400, 'due_date must use YYYY-MM-DD format.');
    const academicYearId = parseOptionalPositiveId(body.academic_year_id, 'academic_year_id');

    const { data, error } = await supabase
      .from('fee_records')
      .insert({
        student_id: studentId,
        category,
        description,
        amount_due: amountDue,
        due_date: dueDate,
        academic_year_id: academicYearId,
      })
      .select('id, student_id, category, description, amount_due, due_date, academic_year_id, created_at, updated_at')
      .single();
    if (error) throw mapOpsDbError(error, 'Failed to create fee record.');

    await logAuditEvent({
      user: req.user,
      action: 'fee.create',
      entityType: 'fee_record',
      entityId: data.id,
      summary: `Created fee "${data.category}" (${data.amount_due}) for student #${studentId}`,
    });

    return res.status(201).json({
      fee: enrichFeeRecord(data, [], todayIsoDate(), student),
      demoRecordOnly: true,
    });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/fees/:id -> admin updates a fee record.
router.put('/fees/:id', requireRole('admin'), async (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (id === null) throw createHttpError(400, 'Invalid fee record ID.');

    const supabase = ensureDb();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const updates = {};

    if (body.student_id !== undefined) {
      const studentId = parseOptionalPositiveId(body.student_id, 'student_id');
      if (studentId === null) throw createHttpError(400, 'student_id must be a positive integer.');
      const { data: stu } = await supabase.from('students').select('id').eq('id', studentId).maybeSingle();
      if (!stu) throw createHttpError(404, 'Student not found.');
      updates.student_id = studentId;
    }
    if (body.category !== undefined) {
      updates.category = normalizeText(body.category, { label: 'category', min: 2, max: 80, required: true });
    }
    if (body.description !== undefined) {
      updates.description = normalizeText(body.description, { label: 'description', max: 300 });
    }
    if (body.amount_due !== undefined) {
      updates.amount_due = parseMoneyField(body.amount_due, 'amount_due', { allowZero: true });
    }
    if (body.due_date !== undefined) {
      const dueDate = typeof body.due_date === 'string' ? body.due_date.trim() : '';
      if (!isValidIsoDate(dueDate)) throw createHttpError(400, 'due_date must use YYYY-MM-DD format.');
      updates.due_date = dueDate;
    }
    if (body.academic_year_id !== undefined) {
      updates.academic_year_id = parseOptionalPositiveId(body.academic_year_id, 'academic_year_id');
    }

    if (Object.keys(updates).length === 0) {
      throw createHttpError(400, 'Provide at least one updatable fee field.');
    }

    const { data, error } = await supabase
      .from('fee_records')
      .update(updates)
      .eq('id', id)
      .select('id, student_id, category, description, amount_due, due_date, academic_year_id, created_at, updated_at')
      .maybeSingle();
    if (error) throw mapOpsDbError(error, 'Failed to update fee record.');
    if (!data) throw createHttpError(404, 'Fee record not found.');

    const { data: payments } = await supabase
      .from('payment_records')
      .select('amount_paid')
      .eq('fee_record_id', id);

    await logAuditEvent({
      user: req.user,
      action: 'fee.update',
      entityType: 'fee_record',
      entityId: id,
      summary: `Updated fee record #${id} (${data.category})`,
    });

    return res.status(200).json({
      fee: enrichFeeRecord(data, payments || [], todayIsoDate()),
      demoRecordOnly: true,
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/fees/:id -> admin removes a fee record (cascades payment records).
router.delete('/fees/:id', requireRole('admin'), async (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (id === null) throw createHttpError(400, 'Invalid fee record ID.');

    const supabase = ensureDb();
    const { data, error } = await supabase
      .from('fee_records')
      .delete()
      .eq('id', id)
      .select('id, category, student_id')
      .maybeSingle();
    if (error) throw mapOpsDbError(error, 'Failed to delete fee record.');
    if (!data) throw createHttpError(404, 'Fee record not found.');

    await logAuditEvent({
      user: req.user,
      action: 'fee.delete',
      entityType: 'fee_record',
      entityId: id,
      summary: `Deleted fee record #${id} (${data.category}) for student #${data.student_id}`,
    });

    return res.status(200).json({ message: 'Fee record deleted.', id: data.id });
  } catch (err) {
    return next(err);
  }
});

// GET /api/fees/:id/payments -> lists payment records for a fee (admin or own student; faculty: 403).
router.get('/fees/:id/payments', requireRole('admin', 'student'), async (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (id === null) throw createHttpError(400, 'Invalid fee record ID.');

    const supabase = ensureDb();
    const { data: fee, error: feeErr } = await supabase
      .from('fee_records')
      .select('id, student_id, category, description, amount_due, due_date, academic_year_id, created_at, updated_at')
      .eq('id', id)
      .maybeSingle();
    if (feeErr) throw mapOpsDbError(feeErr, 'Failed to fetch fee record.');
    if (!fee) throw createHttpError(404, 'Fee record not found.');

    if (req.user.role === 'student') {
      const owned = await getOwnedStudents(supabase, req.user);
      if (!owned.some((s) => s.id === fee.student_id)) {
        throw createHttpError(403, 'You do not have permission to view payments for this fee.');
      }
    }

    const { data: payments, error: payErr } = await supabase
      .from('payment_records')
      .select(
        'id, fee_record_id, amount_paid, payment_date, payment_mode, reference_code, notes, recorded_by, created_at'
      )
      .eq('fee_record_id', id)
      .order('payment_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (payErr) throw mapOpsDbError(payErr, 'Failed to fetch payment records.');

    return res.status(200).json({
      fee: enrichFeeRecord(fee, payments || [], todayIsoDate()),
      payments: payments || [],
      demoRecordOnly: true,
      note: DEMO_FEE_NOTICE,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/fees/:id/payments -> admin records a demo payment entry (amount_paid > 0).
router.post('/fees/:id/payments', requireRole('admin'), async (req, res, next) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (id === null) throw createHttpError(400, 'Invalid fee record ID.');

    const supabase = ensureDb();
    const { data: fee, error: feeErr } = await supabase
      .from('fee_records')
      .select('id, student_id, category, description, amount_due, due_date, academic_year_id, created_at, updated_at')
      .eq('id', id)
      .maybeSingle();
    if (feeErr) throw mapOpsDbError(feeErr, 'Failed to load fee record.');
    if (!fee) throw createHttpError(404, 'Fee record not found.');

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const amountPaid = parseMoneyField(body.amount_paid, 'amount_paid', { allowZero: false });
    const paymentDate =
      typeof body.payment_date === 'string' && body.payment_date.trim()
        ? body.payment_date.trim()
        : todayIsoDate();
    if (!isValidIsoDate(paymentDate)) {
      throw createHttpError(400, 'payment_date must use YYYY-MM-DD format.');
    }

    const paymentMode =
      typeof body.payment_mode === 'string' && body.payment_mode.trim()
        ? body.payment_mode.trim()
        : 'bank_transfer';
    if (!ALLOWED_PAYMENT_MODES.has(paymentMode)) {
      throw createHttpError(
        400,
        `payment_mode must be one of: ${Array.from(ALLOWED_PAYMENT_MODES).join(', ')}.`
      );
    }

    const referenceCode = normalizeText(body.reference_code, { label: 'reference_code', max: 80 });
    const notes = normalizeText(body.notes, { label: 'notes', max: 300 });

    const { data: payment, error: insErr } = await supabase
      .from('payment_records')
      .insert({
        fee_record_id: id,
        amount_paid: amountPaid,
        payment_date: paymentDate,
        payment_mode: paymentMode,
        reference_code: referenceCode,
        notes,
        recorded_by: req.user.id,
      })
      .select(
        'id, fee_record_id, amount_paid, payment_date, payment_mode, reference_code, notes, recorded_by, created_at'
      )
      .single();
    if (insErr) throw mapOpsDbError(insErr, 'Failed to record demo payment.');

    const { data: allPayments } = await supabase
      .from('payment_records')
      .select('amount_paid')
      .eq('fee_record_id', id);

    await logAuditEvent({
      user: req.user,
      action: 'payment.record',
      entityType: 'payment_record',
      entityId: payment.id,
      summary: `Recorded demo payment of ${amountPaid} (${paymentMode}) for fee #${id}`,
    });

    return res.status(201).json({
      payment,
      fee: enrichFeeRecord(fee, allPayments || [], todayIsoDate()),
      demoRecordOnly: true,
      message:
        'Demo payment record saved. No real payment gateway or monetary transaction was processed.',
    });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------------
// 4. STUDENT ADMINISTRATIVE DOCUMENTS (private bucket: student-documents)
// ---------------------------------------------------------------------------

// GET /api/documents -> admin reads all; student reads own; faculty receives 403.
router.get('/documents', requireRole('admin', 'student'), async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const studentFilter = parseOptionalPositiveId(req.query.student_id, 'student_id');
    const categoryFilter = typeof req.query.category === 'string' ? req.query.category.trim() : '';

    let ownedIds = null;
    if (req.user.role === 'student') {
      const owned = await getOwnedStudents(supabase, req.user);
      ownedIds = owned.map((s) => s.id);
      if (studentFilter !== null && !ownedIds.includes(studentFilter)) {
        throw createHttpError(403, 'You can only view your own administrative documents.');
      }
      if (ownedIds.length === 0) {
        return res.status(200).json({ documents: [] });
      }
    }

    let query = supabase
      .from('student_documents')
      .select('id, student_id, category, filename, mime_type, file_size, uploaded_by, created_at')
      .order('created_at', { ascending: false });

    if (studentFilter !== null) query = query.eq('student_id', studentFilter);
    else if (ownedIds !== null) query = query.in('student_id', ownedIds);
    if (categoryFilter) query = query.eq('category', categoryFilter);

    const { data, error } = await query;
    if (error) throw mapOpsDbError(error, 'Failed to fetch student documents.');

    const docs = data || [];
    const studentIds = Array.from(new Set(docs.map((d) => d.student_id)));
    const studentMap = new Map();
    if (studentIds.length > 0) {
      const { data: stuRows } = await supabase
        .from('students')
        .select('id, name, register_number')
        .in('id', studentIds);
      for (const s of stuRows || []) studentMap.set(s.id, s);
    }

    const documents = docs.map((d) => ({
      ...d,
      student: studentMap.get(d.student_id) || null,
    }));
    return res.status(200).json({ documents });
  } catch (err) {
    return next(err);
  }
});

// POST /api/documents -> admin uploads a student file to the private Supabase Storage bucket.
router.post('/documents', requireRole('admin'), handleDocUpload, async (req, res, next) => {
  try {
    if (!req.file) {
      throw createHttpError(400, 'Please attach a file under the "file" field.');
    }

    const supabase = ensureDb();
    const studentId = parseOptionalPositiveId(req.body?.student_id, 'student_id');
    if (studentId === null) throw createHttpError(400, 'student_id is required.');

    const { data: student, error: stuErr } = await supabase
      .from('students')
      .select('id, name, register_number')
      .eq('id', studentId)
      .maybeSingle();
    if (stuErr) throw mapOpsDbError(stuErr, 'Failed to verify student.');
    if (!student) throw createHttpError(404, 'Student not found.');

    const category =
      typeof req.body?.category === 'string' && req.body.category.trim()
        ? normalizeText(req.body.category, { label: 'category', min: 2, max: 60, required: true })
        : 'general';

    const meta = req.file.sanitizedMeta || sanitizeDocFilename(req.file.originalname);
    const mimeType = SAFE_DOC_MIME_MAP[meta.ext] || 'application/octet-stream';
    const storagePath = `${studentId}/${crypto.randomUUID()}_${meta.storageName}`;

    const { error: uploadErr } = await supabase.storage
      .from(DOC_BUCKET)
      .upload(storagePath, req.file.buffer, {
        contentType: mimeType,
        upsert: false,
      });

    if (uploadErr) {
      console.error(`Student document storage upload error: ${uploadErr.statusCode || uploadErr.name || 'error'}`);
      throw createHttpError(500, 'Failed to upload file to private document storage.');
    }

    const { data: docRow, error: insertErr } = await supabase
      .from('student_documents')
      .insert({
        student_id: studentId,
        category,
        filename: meta.displayName,
        mime_type: mimeType,
        file_size: req.file.size,
        storage_path: storagePath,
        uploaded_by: req.user.id,
      })
      .select('id, student_id, category, filename, mime_type, file_size, uploaded_by, created_at')
      .single();

    if (insertErr) {
      // Remove orphaned Storage object if DB metadata insertion fails.
      await supabase.storage.from(DOC_BUCKET).remove([storagePath]).catch(() => {});
      throw mapOpsDbError(insertErr, 'Failed to save document metadata.');
    }

    await logAuditEvent({
      user: req.user,
      action: 'student_document.upload',
      entityType: 'student_document',
      entityId: docRow.id,
      summary: `Uploaded "${docRow.filename}" (${category}) for student #${studentId}`,
    });

    return res.status(201).json({
      document: { ...docRow, student },
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/documents/:id/download -> generates a short-lived (120s) signed URL for private download.
router.get('/documents/:id/download', requireRole('admin', 'student'), async (req, res, next) => {
  try {
    if (!isValidUuid(req.params.id)) {
      throw createHttpError(400, 'Invalid document ID.');
    }

    const supabase = ensureDb();
    const { data: doc, error } = await supabase
      .from('student_documents')
      .select('id, student_id, filename, mime_type, storage_path')
      .eq('id', req.params.id.trim())
      .maybeSingle();
    if (error) throw mapOpsDbError(error, 'Failed to load document.');
    if (!doc) throw createHttpError(404, 'Document not found.');

    if (req.user.role === 'student') {
      const owned = await getOwnedStudents(supabase, req.user);
      if (!owned.some((s) => s.id === doc.student_id)) {
        throw createHttpError(403, 'You do not have permission to download this document.');
      }
    }

    const { data: signed, error: signErr } = await supabase.storage
      .from(DOC_BUCKET)
      .createSignedUrl(doc.storage_path, 120, { download: doc.filename });
    if (signErr || !signed?.signedUrl) {
      throw createHttpError(500, 'Failed to generate temporary download URL.');
    }

    return res.status(200).json({
      url: signed.signedUrl,
      expiresIn: 120,
      filename: doc.filename,
      mime_type: doc.mime_type,
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/documents/:id -> admin removes Storage object and DB metadata row.
router.delete('/documents/:id', requireRole('admin'), async (req, res, next) => {
  try {
    if (!isValidUuid(req.params.id)) {
      throw createHttpError(400, 'Invalid document ID.');
    }

    const supabase = ensureDb();
    const { data: doc, error } = await supabase
      .from('student_documents')
      .select('id, student_id, filename, storage_path')
      .eq('id', req.params.id.trim())
      .maybeSingle();
    if (error) throw mapOpsDbError(error, 'Failed to load document.');
    if (!doc) throw createHttpError(404, 'Document not found.');

    const { error: storageErr } = await supabase.storage.from(DOC_BUCKET).remove([doc.storage_path]);
    if (storageErr) {
      const status = Number(storageErr.statusCode || 0);
      if (status !== 404) {
        console.error(`Document storage delete failed: ${status || storageErr.name || 'error'}`);
        throw createHttpError(500, 'Failed to remove file from document storage.');
      }
    }

    const { error: delErr } = await supabase.from('student_documents').delete().eq('id', doc.id);
    if (delErr) throw mapOpsDbError(delErr, 'Failed to delete document record.');

    await logAuditEvent({
      user: req.user,
      action: 'student_document.delete',
      entityType: 'student_document',
      entityId: doc.id,
      summary: `Deleted "${doc.filename}" for student #${doc.student_id}`,
    });

    return res.status(200).json({ message: 'Document deleted.', id: doc.id });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------------
// 5. ANALYTICS & DETERMINISTIC SMART ACADEMIC INSIGHTS
// ---------------------------------------------------------------------------

// GET /api/analytics/overview -> real KPIs & chart series scoped by role and optional filters.
router.get('/analytics/overview', async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const departmentId = parseOptionalPositiveId(req.query.department_id, 'department_id');
    const { startDate, endDate } = parseDateRange(req.query);
    const staff = isStaffRole(req.user.role);
    const isAdmin = req.user.role === 'admin';
    const nowIso = new Date().toISOString();

    const [
      attSettings,
      gradingScale,
      deptResult,
      subjResult,
      facultyRes,
      studentsRes,
      sessionsRes,
      assessmentsRes,
      assignmentsRes,
      eventsRes,
      annRes,
      auditRes,
    ] = await Promise.all([
      getAttendanceSettings(supabase),
      getGradingScale(supabase),
      fetchDepartmentMap(supabase),
      fetchSubjectMap(supabase),
      supabase.from('faculty').select('id', { count: 'exact', head: true }).eq('archived', false),
      staff
        ? supabase
            .from('students')
            .select('id, name, department, department_id, section_id, status, enrollment_date, created_at')
        : getOwnedStudents(supabase, req.user).then((data) => ({ data, error: null })),
      (() => {
        let q = supabase.from('attendance_sessions').select('id, subject_id, session_date');
        if (startDate) q = q.gte('session_date', startDate);
        if (endDate) q = q.lte('session_date', endDate);
        return q.order('session_date', { ascending: true });
      })(),
      supabase.from('assessments').select('id, subject_id, title, max_marks, assessment_date'),
      supabase
        .from('assignments')
        .select('id, subject_id, section_id, title, due_date, archived')
        .eq('archived', false),
      supabase
        .from('academic_events')
        .select('id, title, event_type, start_date, end_date, department_id')
        .gte('start_date', nowIso)
        .order('start_date', { ascending: true })
        .limit(30),
      supabase
        .from('announcements')
        .select('id, title, body, scope, is_important, created_at')
        .eq('archived', false)
        .order('is_important', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(5),
      isAdmin
        ? supabase
            .from('audit_logs')
            .select('id, actor_email, actor_role, action, entity_type, summary, created_at')
            .order('created_at', { ascending: false })
            .limit(10)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (studentsRes.error) throw mapOpsDbError(studentsRes.error, 'Failed to fetch student analytics.');
    if (sessionsRes.error) throw mapOpsDbError(sessionsRes.error, 'Failed to fetch attendance sessions.');
    if (assessmentsRes.error) throw mapOpsDbError(assessmentsRes.error, 'Failed to fetch assessments.');
    if (assignmentsRes.error) throw mapOpsDbError(assignmentsRes.error, 'Failed to fetch assignments.');
    if (eventsRes.error) throw mapOpsDbError(eventsRes.error, 'Failed to fetch academic events.');

    const allScopedStudents = studentsRes.data || [];
    const scopedStudents = allScopedStudents.filter((s) => {
      if (departmentId !== null && s.department_id !== departmentId) return false;
      return true;
    });
    const activeScopedStudents = scopedStudents.filter(
      (s) => s.status !== 'archived' && s.status !== 'inactive'
    );
    const studentIdSet = new Set(scopedStudents.map((s) => s.id));
    const studentIds = Array.from(studentIdSet);

    const subjectDeptMatch = (subjectId) => {
      if (departmentId === null) return true;
      return subjResult.map.get(subjectId)?.department_id === departmentId;
    };

    const relevantSessions = (sessionsRes.data || []).filter((s) => subjectDeptMatch(s.subject_id));
    const sessionMap = new Map(relevantSessions.map((s) => [s.id, s]));
    const sessionIds = relevantSessions.map((s) => s.id);

    const relevantAssessments = (assessmentsRes.data || []).filter((a) => {
      if (!subjectDeptMatch(a.subject_id)) return false;
      if (startDate && a.assessment_date && a.assessment_date < startDate) return false;
      if (endDate && a.assessment_date && a.assessment_date > endDate) return false;
      return true;
    });
    const assessmentMap = new Map(relevantAssessments.map((a) => [a.id, a]));

    const relevantAssignments = (assignmentsRes.data || []).filter((a) =>
      subjectDeptMatch(a.subject_id)
    );
    const assignmentIds = relevantAssignments.map((a) => a.id);

    const [attRecRes, marksRes, subsRes] = await Promise.all([
      sessionIds.length > 0 && studentIds.length > 0
        ? supabase
            .from('attendance_records')
            .select('session_id, student_id, status')
            .in('session_id', sessionIds)
            .in('student_id', studentIds)
        : Promise.resolve({ data: [], error: null }),
      relevantAssessments.length > 0 && studentIds.length > 0
        ? supabase
            .from('marks')
            .select('assessment_id, student_id, obtained_marks')
            .in(
              'assessment_id',
              relevantAssessments.map((a) => a.id)
            )
            .in('student_id', studentIds)
        : Promise.resolve({ data: [], error: null }),
      assignmentIds.length > 0 && studentIds.length > 0
        ? supabase
            .from('assignment_submissions')
            .select('assignment_id, student_id, status')
            .in('assignment_id', assignmentIds)
            .in('student_id', studentIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (attRecRes.error) throw mapOpsDbError(attRecRes.error, 'Failed to fetch attendance records.');
    if (marksRes.error) throw mapOpsDbError(marksRes.error, 'Failed to fetch marks.');
    if (subsRes.error) throw mapOpsDbError(subsRes.error, 'Failed to fetch submissions.');

    const attRecords = attRecRes.data || [];
    const attSummary = calculateAttendanceSummary(attRecords, attSettings);

    // Attendance trend grouped by session_date (last 60 dates)
    const trendByDate = new Map();
    for (const r of attRecords) {
      const sess = sessionMap.get(r.session_id);
      if (!sess?.session_date) continue;
      if (!trendByDate.has(sess.session_date)) trendByDate.set(sess.session_date, []);
      trendByDate.get(sess.session_date).push(r);
    }
    const attendanceTrend = Array.from(trendByDate.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-60)
      .map(([date, recs]) => {
        const s = calculateAttendanceSummary(recs, attSettings);
        return {
          date,
          present: s.present,
          absent: s.absent,
          late: s.late,
          excused: s.excused,
          total: s.total,
          percentage: s.percentage,
        };
      });

    // Marks -> averageScorePct + subjectPerformance
    const markPcts = [];
    const subjectAgg = new Map();
    for (const m of marksRes.data || []) {
      const assess = assessmentMap.get(m.assessment_id);
      if (!assess || Number(assess.max_marks) <= 0) continue;
      const pct = (Number(m.obtained_marks) / Number(assess.max_marks)) * 100;
      if (!Number.isFinite(pct)) continue;
      markPcts.push(pct);

      const subj = subjResult.map.get(assess.subject_id);
      if (!subjectAgg.has(assess.subject_id)) {
        subjectAgg.set(assess.subject_id, {
          subjectId: assess.subject_id,
          code: subj?.code || `#${assess.subject_id}`,
          name: subj?.name || 'Unknown Subject',
          credits: Number(subj?.credits || 0),
          sumPct: 0,
          count: 0,
          passCount: 0,
        });
      }
      const entry = subjectAgg.get(assess.subject_id);
      entry.sumPct += pct;
      entry.count += 1;
      if (pct >= gradingScale.passMin) entry.passCount += 1;
    }

    const averageScorePct =
      markPcts.length > 0
        ? Math.round((markPcts.reduce((a, b) => a + b, 0) / markPcts.length) * 100) / 100
        : null;

    const subjectPerformance = Array.from(subjectAgg.values())
      .map((s) => {
        const avg = Math.round((s.sumPct / s.count) * 100) / 100;
        const gradeInfo = computeGrade(avg, gradingScale);
        return {
          subjectId: s.subjectId,
          code: s.code,
          name: s.name,
          credits: s.credits,
          averagePct: avg,
          gradedCount: s.count,
          passRate: Math.round((s.passCount / s.count) * 10000) / 100,
          grade: gradeInfo.grade,
        };
      })
      .sort((a, b) => b.averagePct - a.averagePct);

    // Assignments & Completion Rate (no fabricated rates when zero data exists)
    const subs = subsRes.data || [];
    const completedSubs = subs.filter(
      (s) => s.status === 'submitted' || s.status === 'late' || s.status === 'graded'
    );
    let pendingAssignments = 0;
    let assignmentCompletionRate = null;

    if (staff) {
      pendingAssignments = relevantAssignments.filter((a) => a.due_date >= nowIso).length;
      if (subs.length > 0) {
        assignmentCompletionRate = Math.round((completedSubs.length / subs.length) * 10000) / 100;
      }
    } else {
      const doneIds = new Set(completedSubs.map((s) => s.assignment_id));
      const ownedSectionIds = new Set(activeScopedStudents.map((s) => s.section_id).filter(Boolean));
      const myAssignments = relevantAssignments.filter(
        (a) => !a.section_id || ownedSectionIds.size === 0 || ownedSectionIds.has(a.section_id)
      );
      pendingAssignments = myAssignments.filter((a) => !doneIds.has(a.id)).length;
      if (myAssignments.length > 0) {
        assignmentCompletionRate =
          Math.round((myAssignments.filter((a) => doneIds.has(a.id)).length / myAssignments.length) * 10000) / 100;
      }
    }

    // Department distribution
    const deptCounts = new Map();
    for (const s of activeScopedStudents) {
      const label = getDepartmentLabel(s, deptResult.map);
      deptCounts.set(label, (deptCounts.get(label) || 0) + 1);
    }
    const departmentDistribution = Array.from(deptCounts.entries())
      .map(([department, count]) => ({ department, count }))
      .sort((a, b) => b.count - a.count || a.department.localeCompare(b.department));

    // Enrollment trend by YYYY-MM
    const enrollCounts = new Map();
    for (const s of scopedStudents) {
      const rawDate = s.enrollment_date || s.created_at;
      const month = typeof rawDate === 'string' && rawDate.length >= 7 ? rawDate.slice(0, 7) : null;
      if (!month) continue;
      enrollCounts.set(month, (enrollCounts.get(month) || 0) + 1);
    }
    const enrollmentTrend = Array.from(enrollCounts.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([month, count]) => ({ month, count }));

    const upcomingEvents = (eventsRes.data || []).filter(
      (e) => departmentId === null || !e.department_id || e.department_id === departmentId
    );
    const upcomingExams = upcomingEvents.filter((e) => e.event_type === 'exam').length;

    const upcomingDeadlines = [
      ...relevantAssignments
        .filter((a) => a.due_date >= nowIso)
        .map((a) => ({
          id: `assignment-${a.id}`,
          kind: 'assignment',
          title: a.title,
          date: a.due_date,
          subjectCode: subjResult.map.get(a.subject_id)?.code || null,
        })),
      ...upcomingEvents.map((e) => ({
        id: `event-${e.id}`,
        kind: e.event_type,
        title: e.title,
        date: e.start_date,
        subjectCode: null,
      })),
    ]
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .slice(0, 8);

    const activeDeptCount = deptResult.rows.filter((d) => !d.archived).length;

    return res.status(200).json({
      scope: staff ? 'institutional' : 'own',
      filters: { department_id: departmentId, start_date: startDate, end_date: endDate },
      attendanceSettings: attSettings,
      gradingScaleLabel: gradingScale.label,
      kpis: {
        activeStudents: activeScopedStudents.length,
        totalDepartments: activeDeptCount,
        totalFaculty: staff ? Number(facultyRes.count || 0) : null,
        averageAttendance: attSummary.percentage,
        pendingAssignments,
        upcomingExams,
        averageScorePct,
        assignmentCompletionRate,
      },
      departmentDistribution,
      attendanceDistribution: {
        present: attSummary.present,
        absent: attSummary.absent,
        late: attSummary.late,
        excused: attSummary.excused,
      },
      attendanceTrend,
      subjectPerformance,
      enrollmentTrend,
      recentAnnouncements: annRes.data || [],
      recentActivity: isAdmin ? auditRes.data || [] : [],
      upcomingDeadlines,
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/analytics/insights -> deterministic rule-based insights requiring human review.
router.get('/analytics/insights', async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const staff = isStaffRole(req.user.role);
    const nowIso = new Date().toISOString();
    const plus7Iso = addDaysIsoTimestamp(7);
    const plus14Iso = addDaysIsoTimestamp(14);
    const todayStr = todayIsoDate();

    const [attSettings, subjResult, studentsRes, assignmentsRes, eventsRes, assessmentsRes] =
      await Promise.all([
        getAttendanceSettings(supabase),
        fetchSubjectMap(supabase),
        staff
          ? supabase
              .from('students')
              .select('id, name, register_number, section_id, status')
              .neq('status', 'archived')
          : getOwnedStudents(supabase, req.user).then((data) => ({ data, error: null })),
        supabase
          .from('assignments')
          .select('id, subject_id, section_id, title, due_date')
          .eq('archived', false),
        supabase
          .from('academic_events')
          .select('id, title, event_type, start_date')
          .eq('event_type', 'exam')
          .gte('start_date', nowIso)
          .lte('start_date', plus14Iso)
          .order('start_date', { ascending: true }),
        supabase
          .from('assessments')
          .select('id, subject_id, title, max_marks, assessment_date'),
      ]);

    if (studentsRes.error) throw mapOpsDbError(studentsRes.error, 'Failed to fetch students for insights.');
    if (assignmentsRes.error) throw mapOpsDbError(assignmentsRes.error, 'Failed to fetch assignments.');
    if (eventsRes.error) throw mapOpsDbError(eventsRes.error, 'Failed to fetch exams.');
    if (assessmentsRes.error) throw mapOpsDbError(assessmentsRes.error, 'Failed to fetch assessments.');

    const students = (studentsRes.data || []).filter((s) => s.status !== 'inactive' && s.status !== 'archived');
    const studentIds = students.map((s) => s.id);
    const studentMap = new Map(students.map((s) => [s.id, s]));
    const assessments = assessmentsRes.data || [];
    const assessmentMap = new Map(assessments.map((a) => [a.id, a]));
    const assignments = assignmentsRes.data || [];

    const [attRes, marksRes, subsRes] = await Promise.all([
      studentIds.length > 0
        ? supabase.from('attendance_records').select('student_id, status').in('student_id', studentIds)
        : Promise.resolve({ data: [], error: null }),
      studentIds.length > 0 && assessments.length > 0
        ? supabase
            .from('marks')
            .select('assessment_id, student_id, obtained_marks')
            .in('student_id', studentIds)
        : Promise.resolve({ data: [], error: null }),
      studentIds.length > 0 && assignments.length > 0
        ? supabase
            .from('assignment_submissions')
            .select('assignment_id, student_id, status')
            .in('student_id', studentIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    const insights = [];
    const ruleDesc = `late counts as ${attSettings.lateCountsAsPresent ? 'present' : 'absent'}, excused ${attSettings.excusedExcluded ? 'excluded' : 'included'}`;

    // Rule 1: Students below attendance threshold
    const attByStudent = new Map();
    for (const r of attRes.data || []) {
      if (!attByStudent.has(r.student_id)) attByStudent.set(r.student_id, []);
      attByStudent.get(r.student_id).push(r);
    }
    for (const student of students) {
      const summary = calculateAttendanceSummary(attByStudent.get(student.id) || [], attSettings);
      if (summary.belowThreshold) {
        insights.push({
          id: `low-attendance-${student.id}`,
          category: 'attendance',
          severity: summary.percentage < attSettings.percent - 15 ? 'high' : 'medium',
          title: `${student.name}: Attendance below ${attSettings.percent}%`,
          reason: `Computed attendance is ${summary.percentage}% across ${summary.countedTotal} counted session(s) (${summary.absent} absent, ${summary.late} late, ${summary.present} present; rule: ${ruleDesc}).`,
          recommendation: 'Confirm session logs and follow up directly with the student to review attendance support.',
          entityType: 'student',
          entityId: student.id,
          metrics: {
            percentage: summary.percentage,
            threshold: summary.threshold,
            countedTotal: summary.countedTotal,
          },
          requiresHumanReview: true,
        });
      }
    }

    // Rule 2: Pending or overdue assignments
    const completedPairs = new Set();
    for (const sub of subsRes.data || []) {
      if (sub.status === 'submitted' || sub.status === 'late' || sub.status === 'graded') {
        completedPairs.add(`${sub.assignment_id}:${sub.student_id}`);
      }
    }
    for (const student of students) {
      const overdue = [];
      const pendingSoon = [];
      for (const a of assignments) {
        if (a.section_id && student.section_id && a.section_id !== student.section_id) continue;
        if (completedPairs.has(`${a.id}:${student.id}`)) continue;
        if (a.due_date < nowIso) overdue.push(a.title);
        else if (a.due_date <= plus7Iso) pendingSoon.push(a.title);
      }
      if (overdue.length > 0) {
        insights.push({
          id: `overdue-assignments-${student.id}`,
          category: 'assignments',
          severity: 'medium',
          title: `${student.name}: ${overdue.length} overdue assignment(s)`,
          reason: `No submitted/graded entry was recorded past the due date for: ${overdue.slice(0, 3).join(', ')}${overdue.length > 3 ? '...' : ''}.`,
          recommendation: 'Verify whether offline submission occurred before updating status or contacting the student.',
          entityType: 'student',
          entityId: student.id,
          metrics: { overdueCount: overdue.length, pendingSoonCount: pendingSoon.length },
          requiresHumanReview: true,
        });
      }
    }

    // Rule 3: Subjects averaging below 60%
    const subjMarks = new Map();
    const markedAssessments = new Set();
    const marksByAssessmentStudent = new Set();
    for (const m of marksRes.data || []) {
      markedAssessments.add(m.assessment_id);
      marksByAssessmentStudent.add(`${m.assessment_id}:${m.student_id}`);
      const assess = assessmentMap.get(m.assessment_id);
      if (!assess || Number(assess.max_marks) <= 0) continue;
      const pct = (Number(m.obtained_marks) / Number(assess.max_marks)) * 100;
      if (!subjMarks.has(assess.subject_id)) subjMarks.set(assess.subject_id, []);
      subjMarks.get(assess.subject_id).push(pct);
    }

    for (const [subjectId, pcts] of subjMarks.entries()) {
      const avg = Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 100) / 100;
      if (avg < 60) {
        const subj = subjResult.map.get(subjectId);
        insights.push({
          id: `low-subject-avg-${subjectId}`,
          category: 'performance',
          severity: avg < 45 ? 'high' : 'medium',
          title: `${subj?.code || `Subject #${subjectId}`}: Average score below 60%`,
          reason: `Mean recorded assessment score is ${avg}% across ${pcts.length} mark entry/entries.`,
          recommendation: 'Review assessment difficulty, mark entry accuracy, and consider targeted revision sessions.',
          entityType: 'subject',
          entityId: subjectId,
          metrics: { averagePct: avg, gradedCount: pcts.length },
          requiresHumanReview: true,
        });
      }
    }

    // Rule 4: Students missing assessment marks (for already-graded or past assessments)
    const activeAssessments = assessments.filter(
      (a) => markedAssessments.has(a.id) || (a.assessment_date && a.assessment_date < todayStr)
    );
    for (const student of students) {
      const missing = activeAssessments.filter(
        (a) => !marksByAssessmentStudent.has(`${a.id}:${student.id}`)
      );
      if (missing.length > 0) {
        insights.push({
          id: `missing-marks-${student.id}`,
          category: 'marks',
          severity: 'low',
          title: `${student.name}: ${missing.length} missing assessment mark(s)`,
          reason: `No mark record found for active/past assessment(s): ${missing.slice(0, 3).map((m) => m.title).join(', ')}${missing.length > 3 ? '...' : ''}.`,
          recommendation: 'Confirm whether marks are pending grading, exempted, or absent.',
          entityType: 'student',
          entityId: student.id,
          metrics: { missingCount: missing.length },
          requiresHumanReview: true,
        });
      }
    }

    // Rule 5: Upcoming deadlines (assignments <= 7 days, exams <= 14 days)
    const upcomingSoonAssignments = assignments.filter(
      (a) => a.due_date >= nowIso && a.due_date <= plus7Iso
    );
    if (upcomingSoonAssignments.length > 0) {
      insights.push({
        id: 'upcoming-assignments-7d',
        category: 'deadlines',
        severity: 'info',
        title: `${upcomingSoonAssignments.length} assignment deadline(s) in the next 7 days`,
        reason: `Due soon: ${upcomingSoonAssignments.slice(0, 3).map((a) => `${a.title} (${String(a.due_date).slice(0, 10)})`).join(', ')}.`,
        recommendation: 'Track submission readiness and send reminders where helpful.',
        entityType: 'assignment',
        entityId: null,
        metrics: { count: upcomingSoonAssignments.length },
        requiresHumanReview: true,
      });
    }

    if ((eventsRes.data || []).length > 0) {
      insights.push({
        id: 'upcoming-exams-14d',
        category: 'deadlines',
        severity: 'info',
        title: `${eventsRes.data.length} exam event(s) scheduled in the next 14 days`,
        reason: `Upcoming: ${eventsRes.data.slice(0, 3).map((e) => `${e.title} (${String(e.start_date).slice(0, 10)})`).join(', ')}.`,
        recommendation: 'Ensure syllabus coverage and timetable schedules are published.',
        entityType: 'event',
        entityId: null,
        metrics: { count: eventsRes.data.length },
        requiresHumanReview: true,
      });
    }

    const severityOrder = { high: 0, medium: 1, low: 2, info: 3 };
    insights.sort((a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9));

    return res.status(200).json({
      scope: staff ? 'institutional' : 'own',
      generatedAt: nowIso,
      attendanceThreshold: attSettings.percent,
      disclaimer:
        'Deterministic rule-based academic observations generated from current database records. Human advisor review is required before taking any academic action.',
      insights,
    });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------------
// 6. REPORTS & FORMULA-SAFE CSV EXPORTS
// ---------------------------------------------------------------------------

async function buildReportData(supabase, { type, user, filters }) {
  const { departmentId, studentId, startDate, endDate } = filters;
  const staff = isStaffRole(user.role);

  if (type === 'fees' && user.role === 'faculty') {
    throw createHttpError(403, 'Faculty accounts cannot access fee reports.');
  }
  if (type === 'departments' && user.role === 'student') {
    throw createHttpError(403, 'School-wide department reports are restricted to staff.');
  }

  let ownedIds = null;
  if (!staff) {
    const owned = await getOwnedStudents(supabase, user);
    ownedIds = owned.map((s) => s.id);
    if (studentId !== null && !ownedIds.includes(studentId)) {
      throw createHttpError(403, 'You can only export your own student report.');
    }
  }

  const [deptResult, subjResult, attSettings, gradingScale] = await Promise.all([
    fetchDepartmentMap(supabase),
    fetchSubjectMap(supabase),
    getAttendanceSettings(supabase),
    getGradingScale(supabase),
  ]);

  const generatedAt = new Date().toISOString();

  if (type === 'students') {
    let q = supabase
      .from('students')
      .select(
        'id, register_number, name, email, phone, username, city, department, department_id, semester_number, enrollment_date, status'
      )
      .order('id', { ascending: true });
    if (departmentId !== null) q = q.eq('department_id', departmentId);
    if (studentId !== null) q = q.eq('id', studentId);
    else if (ownedIds !== null) {
      if (ownedIds.length === 0) return { type, title: 'Students Report', columns: [], rows: [], totals: { count: 0 }, generatedAt };
      q = q.in('id', ownedIds);
    }

    const { data, error } = await q;
    if (error) throw mapOpsDbError(error, 'Failed to generate students report.');

    const rows = (data || []).map((s) => ({
      id: s.id,
      register_number: s.register_number || '',
      name: s.name,
      email: s.email,
      department: getDepartmentLabel(s, deptResult.map),
      semester_number: s.semester_number ?? '',
      city: s.city || '',
      status: s.status || 'active',
      enrollment_date: s.enrollment_date || '',
    }));

    return {
      type,
      title: 'Students Report',
      columns: [
        { key: 'id', label: 'Student ID' },
        { key: 'register_number', label: 'Register No' },
        { key: 'name', label: 'Name' },
        { key: 'email', label: 'Email' },
        { key: 'department', label: 'Department' },
        { key: 'semester_number', label: 'Semester' },
        { key: 'city', label: 'City' },
        { key: 'status', label: 'Status' },
        { key: 'enrollment_date', label: 'Enrollment Date' },
      ],
      rows,
      totals: {
        count: rows.length,
        activeCount: rows.filter((r) => r.status === 'active').length,
      },
      generatedAt,
    };
  }

  if (type === 'departments') {
    const { data: students, error } = await supabase
      .from('students')
      .select('id, department, department_id, status');
    if (error) throw mapOpsDbError(error, 'Failed to generate departments report.');

    const counts = new Map();
    for (const d of deptResult.rows) {
      counts.set(d.id, { code: d.code, name: d.name, head_name: d.head_name || '', active: 0, total: 0 });
    }
    let unassigned = 0;
    for (const s of students || []) {
      if (s.department_id && counts.has(s.department_id)) {
        const entry = counts.get(s.department_id);
        entry.total += 1;
        if (s.status !== 'archived' && s.status !== 'inactive') entry.active += 1;
      } else {
        unassigned += 1;
      }
    }

    const rows = Array.from(counts.values()).map((c) => ({
      code: c.code,
      name: c.name,
      head_name: c.head_name,
      active_students: c.active,
      total_students: c.total,
    }));
    if (unassigned > 0) {
      rows.push({
        code: 'UNASSIGNED',
        name: 'Unassigned (legacy)',
        head_name: '',
        active_students: unassigned,
        total_students: unassigned,
      });
    }

    return {
      type,
      title: 'Departments Report',
      columns: [
        { key: 'code', label: 'Code' },
        { key: 'name', label: 'Department' },
        { key: 'head_name', label: 'Head' },
        { key: 'active_students', label: 'Active Students' },
        { key: 'total_students', label: 'Total Students' },
      ],
      rows,
      totals: {
        departments: deptResult.rows.length,
        totalStudents: (students || []).length,
        unassignedCount: unassigned,
      },
      generatedAt,
    };
  }

  if (type === 'attendance') {
    let sessQuery = supabase
      .from('attendance_sessions')
      .select('id, subject_id, session_date, start_time, topic')
      .order('session_date', { ascending: false });
    if (startDate) sessQuery = sessQuery.gte('session_date', startDate);
    if (endDate) sessQuery = sessQuery.lte('session_date', endDate);
    const { data: sessions, error: sessErr } = await sessQuery;
    if (sessErr) throw mapOpsDbError(sessErr, 'Failed to fetch attendance sessions.');

    const filteredSessions = (sessions || []).filter((s) => {
      if (departmentId === null) return true;
      return subjResult.map.get(s.subject_id)?.department_id === departmentId;
    });
    const sessionMap = new Map(filteredSessions.map((s) => [s.id, s]));
    const sessionIds = filteredSessions.map((s) => s.id);

    if (sessionIds.length === 0 || (ownedIds !== null && ownedIds.length === 0)) {
      return {
        type,
        title: 'Attendance Report',
        columns: [
          { key: 'session_date', label: 'Date' },
          { key: 'subject_code', label: 'Subject Code' },
          { key: 'subject_name', label: 'Subject' },
          { key: 'student_name', label: 'Student' },
          { key: 'status', label: 'Status' },
          { key: 'remarks', label: 'Remarks' },
        ],
        rows: [],
        totals: { records: 0, percentage: null, threshold: attSettings.percent },
        generatedAt,
      };
    }

    let recQuery = supabase
      .from('attendance_records')
      .select('id, session_id, student_id, status, remarks')
      .in('session_id', sessionIds);
    if (studentId !== null) recQuery = recQuery.eq('student_id', studentId);
    else if (ownedIds !== null) recQuery = recQuery.in('student_id', ownedIds);

    const { data: recs, error: recErr } = await recQuery;
    if (recErr) throw mapOpsDbError(recErr, 'Failed to fetch attendance records.');

    const stuIds = Array.from(new Set((recs || []).map((r) => r.student_id)));
    const stuMap = new Map();
    if (stuIds.length > 0) {
      const { data: stus } = await supabase
        .from('students')
        .select('id, name, register_number')
        .in('id', stuIds);
      for (const s of stus || []) stuMap.set(s.id, s);
    }

    const rows = (recs || [])
      .map((r) => {
        const sess = sessionMap.get(r.session_id);
        const subj = subjResult.map.get(sess?.subject_id);
        const stu = stuMap.get(r.student_id);
        return {
          session_date: sess?.session_date || '',
          subject_code: subj?.code || '',
          subject_name: subj?.name || '',
          student_name: stu?.name || `Student #${r.student_id}`,
          status: r.status,
          remarks: r.remarks || '',
        };
      })
      .sort((a, b) => String(b.session_date).localeCompare(String(a.session_date)));

    const summary = calculateAttendanceSummary(recs || [], attSettings);
    return {
      type,
      title: 'Attendance Report',
      columns: [
        { key: 'session_date', label: 'Date' },
        { key: 'subject_code', label: 'Subject Code' },
        { key: 'subject_name', label: 'Subject' },
        { key: 'student_name', label: 'Student' },
        { key: 'status', label: 'Status' },
        { key: 'remarks', label: 'Remarks' },
      ],
      rows,
      totals: {
        records: summary.total,
        present: summary.present,
        absent: summary.absent,
        late: summary.late,
        excused: summary.excused,
        percentage: summary.percentage,
        threshold: summary.threshold,
      },
      generatedAt,
    };
  }

  if (type === 'marks') {
    let aQuery = supabase
      .from('assessments')
      .select('id, subject_id, title, exam_type, max_marks, assessment_date');
    if (startDate) aQuery = aQuery.gte('assessment_date', startDate);
    if (endDate) aQuery = aQuery.lte('assessment_date', endDate);
    const { data: assessments, error: aErr } = await aQuery;
    if (aErr) throw mapOpsDbError(aErr, 'Failed to fetch assessments.');

    const filteredAssessments = (assessments || []).filter((a) => {
      if (departmentId === null) return true;
      return subjResult.map.get(a.subject_id)?.department_id === departmentId;
    });
    const assessMap = new Map(filteredAssessments.map((a) => [a.id, a]));
    const assessIds = filteredAssessments.map((a) => a.id);

    if (assessIds.length === 0 || (ownedIds !== null && ownedIds.length === 0)) {
      return {
        type,
        title: 'Marks Report',
        columns: [
          { key: 'student_name', label: 'Student' },
          { key: 'subject_code', label: 'Subject Code' },
          { key: 'assessment_title', label: 'Assessment' },
          { key: 'exam_type', label: 'Type' },
          { key: 'obtained_marks', label: 'Obtained' },
          { key: 'max_marks', label: 'Max' },
          { key: 'percentage', label: 'Percentage' },
          { key: 'grade', label: 'Grade' },
        ],
        rows: [],
        totals: { records: 0, averagePercentage: null, gradingScale: gradingScale.label },
        generatedAt,
      };
    }

    let mQuery = supabase
      .from('marks')
      .select('id, assessment_id, student_id, obtained_marks, remarks')
      .in('assessment_id', assessIds);
    if (studentId !== null) mQuery = mQuery.eq('student_id', studentId);
    else if (ownedIds !== null) mQuery = mQuery.in('student_id', ownedIds);

    const { data: marks, error: mErr } = await mQuery;
    if (mErr) throw mapOpsDbError(mErr, 'Failed to fetch marks.');

    const stuIds = Array.from(new Set((marks || []).map((m) => m.student_id)));
    const stuMap = new Map();
    if (stuIds.length > 0) {
      const { data: stus } = await supabase.from('students').select('id, name').in('id', stuIds);
      for (const s of stus || []) stuMap.set(s.id, s);
    }

    const pcts = [];
    const rows = (marks || []).map((m) => {
      const a = assessMap.get(m.assessment_id);
      const subj = subjResult.map.get(a?.subject_id);
      const pct =
        a && Number(a.max_marks) > 0
          ? Math.round((Number(m.obtained_marks) / Number(a.max_marks)) * 10000) / 100
          : null;
      if (pct !== null) pcts.push(pct);
      const g = computeGrade(pct, gradingScale);
      return {
        student_name: stuMap.get(m.student_id)?.name || `Student #${m.student_id}`,
        subject_code: subj?.code || '',
        assessment_title: a?.title || '',
        exam_type: a?.exam_type || '',
        obtained_marks: Number(m.obtained_marks),
        max_marks: a ? Number(a.max_marks) : '',
        percentage: pct ?? '',
        grade: g.grade || '',
      };
    });

    return {
      type,
      title: 'Marks Report',
      columns: [
        { key: 'student_name', label: 'Student' },
        { key: 'subject_code', label: 'Subject Code' },
        { key: 'assessment_title', label: 'Assessment' },
        { key: 'exam_type', label: 'Type' },
        { key: 'obtained_marks', label: 'Obtained' },
        { key: 'max_marks', label: 'Max' },
        { key: 'percentage', label: 'Percentage' },
        { key: 'grade', label: 'Grade' },
      ],
      rows,
      totals: {
        records: rows.length,
        averagePercentage:
          pcts.length > 0
            ? Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 100) / 100
            : null,
        gradingScale: gradingScale.label,
      },
      generatedAt,
    };
  }

  if (type === 'assignments') {
    const { data: assignments, error: aErr } = await supabase
      .from('assignments')
      .select('id, subject_id, title, due_date, max_marks, archived')
      .eq('archived', false)
      .order('due_date', { ascending: true });
    if (aErr) throw mapOpsDbError(aErr, 'Failed to fetch assignments.');

    const filteredAssignments = (assignments || []).filter((a) => {
      if (departmentId !== null && subjResult.map.get(a.subject_id)?.department_id !== departmentId) {
        return false;
      }
      const dueDay = String(a.due_date).slice(0, 10);
      if (startDate && dueDay < startDate) return false;
      if (endDate && dueDay > endDate) return false;
      return true;
    });
    const assignMap = new Map(filteredAssignments.map((a) => [a.id, a]));
    const assignIds = filteredAssignments.map((a) => a.id);

    let subRows = [];
    if (assignIds.length > 0 && (ownedIds === null || ownedIds.length > 0)) {
      let sQuery = supabase
        .from('assignment_submissions')
        .select('assignment_id, student_id, status, submitted_at, marks_obtained')
        .in('assignment_id', assignIds);
      if (studentId !== null) sQuery = sQuery.eq('student_id', studentId);
      else if (ownedIds !== null) sQuery = sQuery.in('student_id', ownedIds);
      const { data, error } = await sQuery;
      if (error) throw mapOpsDbError(error, 'Failed to fetch assignment submissions.');
      subRows = data || [];
    }

    const stuIds = Array.from(new Set(subRows.map((s) => s.student_id)));
    const stuMap = new Map();
    if (stuIds.length > 0) {
      const { data: stus } = await supabase.from('students').select('id, name').in('id', stuIds);
      for (const s of stus || []) stuMap.set(s.id, s);
    }

    const rows =
      subRows.length > 0
        ? subRows.map((s) => {
            const a = assignMap.get(s.assignment_id);
            const subj = subjResult.map.get(a?.subject_id);
            return {
              title: a?.title || '',
              subject_code: subj?.code || '',
              due_date: a ? String(a.due_date).slice(0, 10) : '',
              student_name: stuMap.get(s.student_id)?.name || `Student #${s.student_id}`,
              status: s.status,
              marks_obtained: s.marks_obtained ?? '',
              max_marks: a ? Number(a.max_marks) : '',
            };
          })
        : filteredAssignments.map((a) => ({
            title: a.title,
            subject_code: subjResult.map.get(a.subject_id)?.code || '',
            due_date: String(a.due_date).slice(0, 10),
            student_name: '',
            status: 'no_submissions',
            marks_obtained: '',
            max_marks: Number(a.max_marks),
          }));

    return {
      type,
      title: 'Assignments Report',
      columns: [
        { key: 'title', label: 'Assignment' },
        { key: 'subject_code', label: 'Subject Code' },
        { key: 'due_date', label: 'Due Date' },
        { key: 'student_name', label: 'Student' },
        { key: 'status', label: 'Status' },
        { key: 'marks_obtained', label: 'Marks' },
        { key: 'max_marks', label: 'Max Marks' },
      ],
      rows,
      totals: {
        assignments: filteredAssignments.length,
        submissions: subRows.length,
      },
      generatedAt,
    };
  }

  // type === 'fees'
  const { fees, summary } = await loadScopedFeeBundle(supabase, user, { studentFilter: studentId });
  const rows = fees
    .filter((f) => {
      if (departmentId !== null && f.student?.department_id !== departmentId) return false;
      if (startDate && f.due_date < startDate) return false;
      if (endDate && f.due_date > endDate) return false;
      return true;
    })
    .map((f) => ({
      id: f.id,
      student_name: f.student?.name || `Student #${f.student_id}`,
      category: f.category,
      due_date: f.due_date,
      amount_due: f.amount_due,
      total_paid: f.total_paid,
      balance: f.balance,
      status: f.status,
    }));

  return {
    type,
    title: 'Fees Report (Demo Records)',
    columns: [
      { key: 'id', label: 'Fee ID' },
      { key: 'student_name', label: 'Student' },
      { key: 'category', label: 'Category' },
      { key: 'due_date', label: 'Due Date' },
      { key: 'amount_due', label: 'Amount Due' },
      { key: 'total_paid', label: 'Total Paid' },
      { key: 'balance', label: 'Balance' },
      { key: 'status', label: 'Status' },
    ],
    rows,
    totals: summary,
    generatedAt,
  };
}

function parseReportQuery(query) {
  const type = typeof query.type === 'string' ? query.type.trim().toLowerCase() : '';
  if (!ALLOWED_REPORT_TYPES.has(type)) {
    throw createHttpError(
      400,
      `type must be one of: ${Array.from(ALLOWED_REPORT_TYPES).join(', ')}.`
    );
  }
  const departmentId = parseOptionalPositiveId(query.department_id, 'department_id');
  const studentId = parseOptionalPositiveId(query.student_id, 'student_id');
  const { startDate, endDate } = parseDateRange(query);
  return { type, filters: { departmentId, studentId, startDate, endDate } };
}

// GET /api/reports/summary -> JSON preview payload (max 100 preview rows + exact totals).
router.get('/reports/summary', async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const { type, filters } = parseReportQuery(req.query);
    const report = await buildReportData(supabase, { type, user: req.user, filters });

    return res.status(200).json({
      type: report.type,
      title: report.title,
      columns: report.columns.map((c) => ({ key: c.key, label: c.label })),
      rows: report.rows.slice(0, 100),
      totalRows: report.rows.length,
      truncated: report.rows.length > 100,
      totals: report.totals,
      generatedAt: report.generatedAt,
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/reports/export -> formula-injection-safe CSV download via rowsToCsv.
router.get('/reports/export', async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const { type, filters } = parseReportQuery(req.query);
    const report = await buildReportData(supabase, { type, user: req.user, filters });
    const csv = rowsToCsv(report.columns, report.rows);
    const filename = `agh-${report.type}-report-${todayIsoDate()}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(csv);
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------------
// 7. PROFILE, SETTINGS & AUDIT LOGS
// ---------------------------------------------------------------------------

// GET /api/profile -> own profile + linked student/faculty summary when applicable.
router.get('/profile', async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const { data: profile, error } = await supabase
      .from('profiles')
      .select('id, email, full_name, role, created_at, updated_at')
      .eq('id', req.user.id)
      .maybeSingle();
    if (error) throw mapOpsDbError(error, 'Failed to load profile.');

    let linkedStudent = null;
    let linkedFaculty = null;

    if (req.user.role === 'student') {
      const owned = await getOwnedStudents(supabase, req.user);
      if (owned.length > 0) {
        const s = owned[0];
        const deptResult = await fetchDepartmentMap(supabase);
        linkedStudent = {
          id: s.id,
          name: s.name,
          register_number: s.register_number || null,
          department: getDepartmentLabel(s, deptResult.map),
          semester_number: s.semester_number,
          enrollment_date: s.enrollment_date,
          status: s.status,
        };
      }
    } else if (req.user.role === 'faculty') {
      let facRes = await supabase
        .from('faculty')
        .select('id, employee_code, name, email, department_id, designation, phone, archived')
        .eq('user_id', req.user.id)
        .maybeSingle();

      if (!facRes.error && !facRes.data && req.user.email) {
        facRes = await supabase
          .from('faculty')
          .select('id, employee_code, name, email, department_id, designation, phone, archived')
          .ilike('email', escapeLikePattern(req.user.email.trim().toLowerCase()))
          .maybeSingle();
      }
      if (!facRes.error && facRes.data) {
        const deptResult = await fetchDepartmentMap(supabase);
        linkedFaculty = {
          ...facRes.data,
          department_name: facRes.data.department_id
            ? deptResult.map.get(facRes.data.department_id)?.name || null
            : null,
        };
      }
    }

    return res.status(200).json({
      profile: profile || {
        id: req.user.id,
        email: req.user.email,
        full_name: req.user.full_name || '',
        role: req.user.role,
      },
      student: linkedStudent,
      faculty: linkedFaculty,
    });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/profile -> strictly allows updating own full_name ONLY (never role or email).
router.put('/profile', async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const fullName = normalizeText(req.body?.full_name, {
      label: 'full_name',
      min: 1,
      max: 100, // matches public.profiles check constraint
      required: true,
    });

    const { data, error } = await supabase
      .from('profiles')
      .update({ full_name: fullName })
      .eq('id', req.user.id)
      .select('id, email, full_name, role, created_at, updated_at')
      .maybeSingle();
    if (error) throw mapOpsDbError(error, 'Failed to update profile.');
    if (!data) throw createHttpError(404, 'Profile not found.');

    await logAuditEvent({
      user: req.user,
      action: 'profile.update',
      entityType: 'profile',
      entityId: req.user.id,
      summary: 'Updated own display name',
    });

    return res.status(200).json({ profile: data });
  } catch (err) {
    return next(err);
  }
});

// GET /api/settings -> authenticated read of configurable thresholds and grading scale.
router.get('/settings', async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const [lowAttendance, gradingScale] = await Promise.all([
      getAttendanceSettings(supabase),
      getGradingScale(supabase),
    ]);
    return res.status(200).json({
      settings: {
        low_attendance_threshold: lowAttendance,
        grading_scale: gradingScale,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/settings/:key -> admin-only update for low_attendance_threshold or grading_scale.
router.put('/settings/:key', requireRole('admin'), async (req, res, next) => {
  try {
    const key = typeof req.params.key === 'string' ? req.params.key.trim() : '';
    const rawValue = req.body?.value;

    if (key !== 'low_attendance_threshold' && key !== 'grading_scale') {
      throw createHttpError(400, 'Setting key must be low_attendance_threshold or grading_scale.');
    }
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
      throw createHttpError(400, 'value must be a JSON object.');
    }

    let validated;
    if (key === 'low_attendance_threshold') {
      const percent = Number(rawValue.percent);
      if (!Number.isFinite(percent) || percent < 1 || percent > 100) {
        throw createHttpError(400, 'percent must be a number between 1 and 100.');
      }
      if (
        rawValue.lateCountsAsPresent !== undefined &&
        typeof rawValue.lateCountsAsPresent !== 'boolean'
      ) {
        throw createHttpError(400, 'lateCountsAsPresent must be a boolean.');
      }
      if (
        rawValue.excusedExcluded !== undefined &&
        typeof rawValue.excusedExcluded !== 'boolean'
      ) {
        throw createHttpError(400, 'excusedExcluded must be a boolean.');
      }
      validated = {
        percent: Math.round(percent * 100) / 100,
        lateCountsAsPresent:
          rawValue.lateCountsAsPresent !== undefined
            ? rawValue.lateCountsAsPresent
            : DEFAULT_ATTENDANCE_SETTINGS.lateCountsAsPresent,
        excusedExcluded:
          rawValue.excusedExcluded !== undefined
            ? rawValue.excusedExcluded
            : DEFAULT_ATTENDANCE_SETTINGS.excusedExcluded,
      };
    } else {
      const label = normalizeText(rawValue.label || DEFAULT_GRADING_SCALE.label, {
        label: 'label',
        min: 2,
        max: 120,
        required: true,
      });
      const passMin = Number(rawValue.passMin);
      if (!Number.isFinite(passMin) || passMin < 0 || passMin > 100) {
        throw createHttpError(400, 'passMin must be a number between 0 and 100.');
      }
      if (!Array.isArray(rawValue.bands) || rawValue.bands.length === 0 || rawValue.bands.length > 15) {
        throw createHttpError(400, 'bands must be an array containing 1 to 15 grade entries.');
      }
      const bands = rawValue.bands.map((b) => {
        if (!b || typeof b !== 'object') {
          throw createHttpError(400, 'Each grading band must be an object.');
        }
        const grade = normalizeText(b.grade, { label: 'grade', min: 1, max: 5, required: true });
        const min = Number(b.min);
        const points = Number(b.points);
        if (!Number.isFinite(min) || min < 0 || min > 100) {
          throw createHttpError(400, `Band "${grade}" min must be between 0 and 100.`);
        }
        if (!Number.isFinite(points) || points < 0 || points > 10) {
          throw createHttpError(400, `Band "${grade}" points must be between 0 and 10.`);
        }
        return { grade, min: Math.round(min * 100) / 100, points: Math.round(points * 100) / 100 };
      });
      bands.sort((a, b) => b.min - a.min);
      validated = { label, passMin: Math.round(passMin * 100) / 100, bands };
    }

    const supabase = ensureDb();
    const { data, error } = await supabase
      .from('app_settings')
      .upsert(
        { key, value: validated, updated_by: req.user.id },
        { onConflict: 'key' }
      )
      .select('key, value, updated_at')
      .single();
    if (error) throw mapOpsDbError(error, 'Failed to update setting.');

    await logAuditEvent({
      user: req.user,
      action: 'settings.update',
      entityType: 'app_settings',
      entityId: key,
      summary: `Updated setting "${key}"`,
      changes: validated,
    });

    return res.status(200).json({ setting: data });
  } catch (err) {
    return next(err);
  }
});

// GET /api/audit -> admin-only paginated audit trail with optional action/entity_type filters.
router.get('/audit', requireRole('admin'), async (req, res, next) => {
  try {
    const supabase = ensureDb();
    const rawPage = req.query.page !== undefined ? parsePositiveId(String(req.query.page)) : 1;
    if (rawPage === null) throw createHttpError(400, 'page must be a positive integer.');

    const rawLimit = req.query.limit !== undefined ? parsePositiveId(String(req.query.limit)) : 25;
    if (rawLimit === null || rawLimit > 100) {
      throw createHttpError(400, 'limit must be an integer between 1 and 100.');
    }

    const actionFilter = typeof req.query.action === 'string' ? req.query.action.trim() : '';
    const entityFilter = typeof req.query.entity_type === 'string' ? req.query.entity_type.trim() : '';

    let query = supabase
      .from('audit_logs')
      .select('id, actor_email, actor_role, action, entity_type, entity_id, summary, changes, created_at', {
        count: 'exact',
      })
      .order('created_at', { ascending: false });

    if (actionFilter) {
      query = query.ilike('action', `%${escapeLikePattern(actionFilter)}%`);
    }
    if (entityFilter) {
      query = query.ilike('entity_type', `%${escapeLikePattern(entityFilter)}%`);
    }

    const from = (rawPage - 1) * rawLimit;
    const to = from + rawLimit - 1;
    const { data, count, error } = await query.range(from, to);
    if (error) throw mapOpsDbError(error, 'Failed to fetch audit logs.');

    const total = Number(count || 0);
    return res.status(200).json({
      logs: data || [],
      pagination: {
        page: rawPage,
        limit: rawLimit,
        total,
        totalPages: total > 0 ? Math.ceil(total / rawLimit) : 1,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------------
// 8. GLOBAL SEARCH (max 5 per category, escaped ilike, zero .or() interpolation)
// ---------------------------------------------------------------------------

function mergeById(arrays, maxItems = 5) {
  const map = new Map();
  for (const list of arrays) {
    for (const item of list || []) {
      if (!map.has(item.id)) map.set(item.id, item);
      if (map.size >= maxItems) return Array.from(map.values());
    }
  }
  return Array.from(map.values());
}

// GET /api/search?q=... -> role-scoped search across core SIS entities.
router.get('/search', async (req, res, next) => {
  try {
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (rawQ.length > 80) {
      throw createHttpError(400, 'Search query must be 80 characters or fewer.');
    }
    if (rawQ.length < 2) {
      return res.status(200).json({
        query: rawQ,
        results: {
          students: [],
          subjects: [],
          departments: [],
          assignments: [],
          announcements: [],
          events: [],
        },
        totalCount: 0,
      });
    }

    const supabase = ensureDb();
    const pattern = `%${escapeLikePattern(rawQ)}%`;
    const lowerQ = rawQ.toLowerCase();
    const staff = isStaffRole(req.user.role);

    const studentsPromise = staff
      ? Promise.all([
          supabase
            .from('students')
            .select('id, name, register_number, department')
            .ilike('name', pattern)
            .order('id', { ascending: true })
            .limit(5),
          supabase
            .from('students')
            .select('id, name, register_number, department')
            .ilike('register_number', pattern)
            .order('id', { ascending: true })
            .limit(5),
        ]).then(([a, b]) => mergeById([a.data, b.data], 5))
      : getOwnedStudents(supabase, req.user).then((owned) =>
          owned
            .filter(
              (s) =>
                (s.name && s.name.toLowerCase().includes(lowerQ)) ||
                (s.register_number && s.register_number.toLowerCase().includes(lowerQ))
            )
            .slice(0, 5)
            .map((s) => ({
              id: s.id,
              name: s.name,
              register_number: s.register_number,
              department: s.department,
            }))
        );

    const [students, subjName, subjCode, deptName, deptCode, assignRes, annRes, evtRes] =
      await Promise.all([
        studentsPromise,
        supabase
          .from('subjects')
          .select('id, code, name, semester_number')
          .eq('archived', false)
          .ilike('name', pattern)
          .limit(5),
        supabase
          .from('subjects')
          .select('id, code, name, semester_number')
          .eq('archived', false)
          .ilike('code', pattern)
          .limit(5),
        supabase
          .from('departments')
          .select('id, code, name')
          .eq('archived', false)
          .ilike('name', pattern)
          .limit(5),
        supabase
          .from('departments')
          .select('id, code, name')
          .eq('archived', false)
          .ilike('code', pattern)
          .limit(5),
        supabase
          .from('assignments')
          .select('id, title, due_date')
          .eq('archived', false)
          .ilike('title', pattern)
          .limit(5),
        supabase
          .from('announcements')
          .select('id, title, scope, is_important, created_at')
          .eq('archived', false)
          .ilike('title', pattern)
          .limit(5),
        supabase
          .from('academic_events')
          .select('id, title, event_type, start_date')
          .ilike('title', pattern)
          .limit(5),
      ]);

    const results = {
      students,
      subjects: mergeById([subjName.data, subjCode.data], 5),
      departments: mergeById([deptName.data, deptCode.data], 5),
      assignments: assignRes.data || [],
      announcements: annRes.data || [],
      events: evtRes.data || [],
    };
    const totalCount = Object.values(results).reduce((sum, list) => sum + list.length, 0);

    return res.status(200).json({ query: rawQ, results, totalCount });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
