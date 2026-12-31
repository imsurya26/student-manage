const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const { isPlainObject, isValidIsoDate, parseOptionalPositiveInt } = require('../middleware/validateStudent');
const {
  ensureConfigured,
  isStaffUser,
  isStudentOwnedByUser,
  getStudentsForUser,
  getStudentById,
  isUnavailableError,
} = require('../services/studentService');
const {
  rowsToCsv,
  calculateAttendanceSummary,
  computeGrade,
  calculateGpa,
  logAuditEvent,
  parsePositiveId,
  createHttpError,
  DEFAULT_ATTENDANCE_SETTINGS,
  DEFAULT_GRADING_SCALE,
} = require('../utils/sisHelpers');

// Modular router mounted at /api in server.js.
// Apply requireAuth per-route (not router.use) so sibling /api routers (like opsRoutes) stay independent.
const router = express.Router();

const requireAdmin = requireRole('admin');
const requireStaff = requireRole('admin', 'faculty');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

const ATTENDANCE_STATUSES = Object.freeze(['present', 'absent', 'late', 'excused']);
const EXAM_TYPES = Object.freeze(['internal', 'assignment', 'midterm', 'semester', 'practical']);
const SUBMISSION_STATUSES = Object.freeze(['pending', 'submitted', 'late', 'graded']);
const EVENT_TYPES = Object.freeze(['exam', 'holiday', 'deadline', 'workshop', 'seminar', 'other']);

const MAX_BULK_ITEMS = 500;

// --- Shared validation & error-mapping helpers ---

function mapDbError(error, fallbackMessage, entityLabel = 'record') {
  if (error?.code === '23505') {
    return createHttpError(409, `A duplicate ${entityLabel} already exists.`);
  }
  if (error?.code === '23503') {
    return createHttpError(400, `One or more referenced IDs for this ${entityLabel} do not exist.`);
  }
  if (error?.code === '23514' || error?.code === '22P02') {
    return createHttpError(400, `Invalid ${entityLabel} data.`);
  }
  if (isUnavailableError(error)) {
    return createHttpError(503, 'Database is temporarily unavailable. Please try again.');
  }
  return createHttpError(500, fallbackMessage);
}

function getIdParam(req, res, paramName = 'id') {
  const id = parsePositiveId(req.params[paramName]);
  if (!id) {
    res.status(400).json({ message: `Invalid ${paramName}. Must be a positive integer.` });
    return null;
  }
  return id;
}

function parseQueryPositiveId(value) {
  return typeof value === 'string' ? parsePositiveId(value) : null;
}

function parseBoolFlag(value, defaultValue = false) {
  if (value === undefined) return defaultValue;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value.toLowerCase() === 'true') return true;
    if (value.toLowerCase() === 'false') return false;
  }
  return defaultValue;
}

function readTrimmedString(value, { required = false, min = 0, max = 120, label = 'Field' } = {}) {
  if (value === undefined || value === null) {
    if (required) return { ok: false, error: `${label} is required.` };
    return { ok: true, value: '' };
  }
  if (typeof value !== 'string') {
    return { ok: false, error: `${label} must be a string.` };
  }
  const trimmed = value.trim();
  if (required && !trimmed) {
    return { ok: false, error: `${label} is required.` };
  }
  if (trimmed && trimmed.length < min) {
    return { ok: false, error: `${label} must be at least ${min} characters.` };
  }
  if (trimmed.length > max) {
    return { ok: false, error: `${label} must be at most ${max} characters.` };
  }
  return { ok: true, value: trimmed };
}

function readBoundedNumber(value, { required = false, min = 0, max = 1000, integer = false, label = 'Value' } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) return { ok: false, error: `${label} is required.` };
    return { ok: true, value: null };
  }
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;
  if (!Number.isFinite(num)) {
    return { ok: false, error: `${label} must be a valid number.` };
  }
  if (integer && !Number.isInteger(num)) {
    return { ok: false, error: `${label} must be an integer.` };
  }
  if (num < min || num > max) {
    return { ok: false, error: `${label} must be between ${min} and ${max}.` };
  }
  return { ok: true, value: num };
}

function normalizeTime(value) {
  if (value === null || value === undefined || value === '') {
    return { ok: true, value: null, seconds: null };
  }
  if (typeof value !== 'string') {
    return { ok: false };
  }
  const match = value.trim().match(TIME_PATTERN);
  if (!match) {
    return { ok: false };
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] ? Number(match[3]) : 0;
  const formatted = `${match[1]}:${match[2]}:${String(seconds).padStart(2, '0')}`;
  return { ok: true, value: formatted, seconds: hours * 3600 + minutes * 60 + seconds };
}

function parseTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value.trim());
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function sendValidationError(res, errors, message = 'Validation failed') {
  return res.status(400).json({ message, errors });
}

async function readAppSetting(supabase, key, defaults) {
  const { data } = await supabase.from('app_settings').select('value').eq('key', key).maybeSingle();
  return { ...defaults, ...(data?.value || {}) };
}

async function resolveOwnStudentIds(user) {
  const ownStudents = await getStudentsForUser(user, { includeArchived: true });
  return ownStudents.map((s) => s.id);
}

// Handles common soft-archive / restore POST /:resource/:id/archive endpoints.
async function handleArchiveToggle(req, res, next, { table, columns, entityType, label }) {
  try {
    const id = getIdParam(req, res);
    if (!id) return;

    const supabase = ensureConfigured();
    const shouldArchive =
      isPlainObject(req.body) && typeof req.body.archived === 'boolean' ? req.body.archived : true;

    const { data, error } = await supabase
      .from(table)
      .update({ archived: shouldArchive })
      .eq('id', id)
      .select(columns)
      .maybeSingle();

    if (error) throw mapDbError(error, `Failed to update ${label}.`, label);
    if (!data) return res.status(404).json({ message: `${label} not found.` });

    await logAuditEvent({
      user: req.user,
      action: `${entityType}.${shouldArchive ? 'archive' : 'restore'}`,
      entityType,
      entityId: data.id,
      summary: `${shouldArchive ? 'Archived' : 'Restored'} ${label} #${data.id}.`,
      changes: { archived: shouldArchive },
    });

    return res.status(200).json({
      message: `${label} ${shouldArchive ? 'archived' : 'restored'} successfully.`,
      [entityType]: data,
    });
  } catch (err) {
    return next(err);
  }
}

// ============================================================================
// 1. DEPARTMENTS
// ============================================================================
const DEPT_COLUMNS = 'id, code, name, head_name, description, archived, created_at, updated_at';

function validateDepartmentBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const code = readTrimmedString(body.code, { required: true, min: 2, max: 20, label: 'Code' });
  if (!code.ok) errors.code = code.error;
  else data.code = code.value.toUpperCase();

  const name = readTrimmedString(body.name, { required: true, min: 2, max: 120, label: 'Name' });
  if (!name.ok) errors.name = name.error;
  else data.name = name.value;

  const head = readTrimmedString(body.head_name, { max: 120, label: 'Head name' });
  if (!head.ok) errors.head_name = head.error;
  else data.head_name = head.value;

  const desc = readTrimmedString(body.description, { max: 500, label: 'Description' });
  if (!desc.ok) errors.description = desc.error;
  else data.description = desc.value;

  return { ok: Object.keys(errors).length === 0, errors, data };
}

router.get('/departments', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase.from('departments').select(DEPT_COLUMNS).order('name', { ascending: true });
    if (!parseBoolFlag(req.query.include_archived)) {
      query = query.eq('archived', false);
    }
    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch departments.', 'department');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/departments', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const v = validateDepartmentBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('departments')
      .insert(v.data)
      .select(DEPT_COLUMNS)
      .single();
    if (error) throw mapDbError(error, 'Failed to create department.', 'department');

    await logAuditEvent({
      user: req.user,
      action: 'department.create',
      entityType: 'department',
      entityId: data.id,
      summary: `Created department ${data.code} (${data.name}).`,
    });
    return res.status(201).json({ message: 'Department created successfully.', department: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/departments/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateDepartmentBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('departments')
      .update(v.data)
      .eq('id', id)
      .select(DEPT_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update department.', 'department');
    if (!data) return res.status(404).json({ message: 'Department not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'department.update',
      entityType: 'department',
      entityId: data.id,
      summary: `Updated department ${data.code}.`,
    });
    return res.status(200).json({ message: 'Department updated successfully.', department: data });
  } catch (err) {
    return next(err);
  }
});

router.post('/departments/:id/archive', requireAuth, requireAdmin, (req, res, next) =>
  handleArchiveToggle(req, res, next, {
    table: 'departments',
    columns: DEPT_COLUMNS,
    entityType: 'department',
    label: 'Department',
  })
);

// ============================================================================
// 2. COURSES
// ============================================================================
const COURSE_COLUMNS =
  'id, code, name, department_id, duration_years, total_semesters, description, archived, created_at, updated_at';

function validateCourseBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const code = readTrimmedString(body.code, { required: true, min: 2, max: 20, label: 'Code' });
  if (!code.ok) errors.code = code.error;
  else data.code = code.value.toUpperCase();

  const name = readTrimmedString(body.name, { required: true, min: 2, max: 120, label: 'Name' });
  if (!name.ok) errors.name = name.error;
  else data.name = name.value;

  const deptId = parseOptionalPositiveInt(body.department_id);
  if (!deptId.ok || !deptId.value) errors.department_id = 'Department ID must be a positive integer.';
  else data.department_id = deptId.value;

  const dur = readBoundedNumber(body.duration_years ?? 4, {
    required: true,
    min: 1,
    max: 6,
    integer: true,
    label: 'Duration years',
  });
  if (!dur.ok) errors.duration_years = dur.error;
  else data.duration_years = dur.value;

  const sems = readBoundedNumber(body.total_semesters ?? 8, {
    required: true,
    min: 1,
    max: 12,
    integer: true,
    label: 'Total semesters',
  });
  if (!sems.ok) errors.total_semesters = sems.error;
  else data.total_semesters = sems.value;

  const desc = readTrimmedString(body.description, { max: 500, label: 'Description' });
  if (!desc.ok) errors.description = desc.error;
  else data.description = desc.value;

  return { ok: Object.keys(errors).length === 0, errors, data };
}

router.get('/courses', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase.from('courses').select(COURSE_COLUMNS).order('name', { ascending: true });
    if (!parseBoolFlag(req.query.include_archived)) query = query.eq('archived', false);
    const deptId = parseQueryPositiveId(req.query.department_id);
    if (deptId) query = query.eq('department_id', deptId);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch courses.', 'course');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/courses', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const v = validateCourseBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase.from('courses').insert(v.data).select(COURSE_COLUMNS).single();
    if (error) throw mapDbError(error, 'Failed to create course.', 'course');

    await logAuditEvent({
      user: req.user,
      action: 'course.create',
      entityType: 'course',
      entityId: data.id,
      summary: `Created course ${data.code} (${data.name}).`,
    });
    return res.status(201).json({ message: 'Course created successfully.', course: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/courses/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateCourseBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('courses')
      .update(v.data)
      .eq('id', id)
      .select(COURSE_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update course.', 'course');
    if (!data) return res.status(404).json({ message: 'Course not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'course.update',
      entityType: 'course',
      entityId: data.id,
      summary: `Updated course ${data.code}.`,
    });
    return res.status(200).json({ message: 'Course updated successfully.', course: data });
  } catch (err) {
    return next(err);
  }
});

router.post('/courses/:id/archive', requireAuth, requireAdmin, (req, res, next) =>
  handleArchiveToggle(req, res, next, {
    table: 'courses',
    columns: COURSE_COLUMNS,
    entityType: 'course',
    label: 'Course',
  })
);

// ============================================================================
// 3. SUBJECTS
// ============================================================================
const SUBJECT_COLUMNS =
  'id, code, name, department_id, course_id, semester_number, credits, description, archived, created_at, updated_at';

function validateSubjectBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const code = readTrimmedString(body.code, { required: true, min: 2, max: 24, label: 'Code' });
  if (!code.ok) errors.code = code.error;
  else data.code = code.value.toUpperCase();

  const name = readTrimmedString(body.name, { required: true, min: 2, max: 120, label: 'Name' });
  if (!name.ok) errors.name = name.error;
  else data.name = name.value;

  const deptId = parseOptionalPositiveInt(body.department_id);
  if (!deptId.ok || !deptId.value) errors.department_id = 'Department ID must be a positive integer.';
  else data.department_id = deptId.value;

  const courseId = parseOptionalPositiveInt(body.course_id);
  if (!courseId.ok) errors.course_id = 'Course ID must be a positive integer or null.';
  else data.course_id = courseId.value;

  const sem = readBoundedNumber(body.semester_number ?? 1, {
    required: true,
    min: 1,
    max: 12,
    integer: true,
    label: 'Semester number',
  });
  if (!sem.ok) errors.semester_number = sem.error;
  else data.semester_number = sem.value;

  const credits = readBoundedNumber(body.credits ?? 3, {
    required: true,
    min: 0.5,
    max: 12,
    label: 'Credits',
  });
  if (!credits.ok) errors.credits = credits.error;
  else data.credits = credits.value;

  const desc = readTrimmedString(body.description, { max: 500, label: 'Description' });
  if (!desc.ok) errors.description = desc.error;
  else data.description = desc.value;

  return { ok: Object.keys(errors).length === 0, errors, data };
}

router.get('/subjects', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase.from('subjects').select(SUBJECT_COLUMNS).order('code', { ascending: true });
    if (!parseBoolFlag(req.query.include_archived)) query = query.eq('archived', false);
    const deptId = parseQueryPositiveId(req.query.department_id);
    if (deptId) query = query.eq('department_id', deptId);
    const courseId = parseQueryPositiveId(req.query.course_id);
    if (courseId) query = query.eq('course_id', courseId);
    const sem = parseQueryPositiveId(req.query.semester_number);
    if (sem && sem <= 12) query = query.eq('semester_number', sem);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch subjects.', 'subject');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/subjects', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const v = validateSubjectBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase.from('subjects').insert(v.data).select(SUBJECT_COLUMNS).single();
    if (error) throw mapDbError(error, 'Failed to create subject.', 'subject');

    await logAuditEvent({
      user: req.user,
      action: 'subject.create',
      entityType: 'subject',
      entityId: data.id,
      summary: `Created subject ${data.code} (${data.name}).`,
    });
    return res.status(201).json({ message: 'Subject created successfully.', subject: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/subjects/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateSubjectBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('subjects')
      .update(v.data)
      .eq('id', id)
      .select(SUBJECT_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update subject.', 'subject');
    if (!data) return res.status(404).json({ message: 'Subject not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'subject.update',
      entityType: 'subject',
      entityId: data.id,
      summary: `Updated subject ${data.code}.`,
    });
    return res.status(200).json({ message: 'Subject updated successfully.', subject: data });
  } catch (err) {
    return next(err);
  }
});

router.post('/subjects/:id/archive', requireAuth, requireAdmin, (req, res, next) =>
  handleArchiveToggle(req, res, next, {
    table: 'subjects',
    columns: SUBJECT_COLUMNS,
    entityType: 'subject',
    label: 'Subject',
  })
);

// ============================================================================
// 4. ACADEMIC YEARS
// ============================================================================
const YEAR_COLUMNS = 'id, label, start_date, end_date, is_current, archived, created_at';

function validateAcademicYearBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const label = readTrimmedString(body.label, { required: true, min: 4, max: 40, label: 'Label' });
  if (!label.ok) errors.label = label.error;
  else data.label = label.value;

  if (!isValidIsoDate(body.start_date)) errors.start_date = 'Start date must be a valid YYYY-MM-DD date.';
  else data.start_date = body.start_date;

  if (!isValidIsoDate(body.end_date)) errors.end_date = 'End date must be a valid YYYY-MM-DD date.';
  else data.end_date = body.end_date;

  if (data.start_date && data.end_date && data.end_date <= data.start_date) {
    errors.end_date = 'End date must be after start date.';
  }

  if (typeof body.is_current === 'boolean') data.is_current = body.is_current;
  if (typeof body.archived === 'boolean') data.archived = body.archived;

  return { ok: Object.keys(errors).length === 0, errors, data };
}

router.get('/academic-years', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase
      .from('academic_years')
      .select(YEAR_COLUMNS)
      .order('start_date', { ascending: false });
    if (!parseBoolFlag(req.query.include_archived)) query = query.eq('archived', false);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch academic years.', 'academic year');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/academic-years', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const v = validateAcademicYearBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('academic_years')
      .insert(v.data)
      .select(YEAR_COLUMNS)
      .single();
    if (error) throw mapDbError(error, 'Failed to create academic year.', 'academic year');

    if (data.is_current) {
      const { error: clearErr } = await supabase
        .from('academic_years')
        .update({ is_current: false })
        .neq('id', data.id);
      if (clearErr) throw mapDbError(clearErr, 'Failed to clear previous current academic year.', 'academic year');
    }

    await logAuditEvent({
      user: req.user,
      action: 'academic_year.create',
      entityType: 'academic_year',
      entityId: data.id,
      summary: `Created academic year ${data.label}.`,
    });
    return res.status(201).json({ message: 'Academic year created successfully.', academicYear: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/academic-years/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateAcademicYearBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('academic_years')
      .update(v.data)
      .eq('id', id)
      .select(YEAR_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update academic year.', 'academic year');
    if (!data) return res.status(404).json({ message: 'Academic year not found.' });

    if (data.is_current) {
      const { error: clearErr } = await supabase
        .from('academic_years')
        .update({ is_current: false })
        .neq('id', data.id);
      if (clearErr) throw mapDbError(clearErr, 'Failed to clear previous current academic year.', 'academic year');
    }

    await logAuditEvent({
      user: req.user,
      action: 'academic_year.update',
      entityType: 'academic_year',
      entityId: data.id,
      summary: `Updated academic year ${data.label}.`,
    });
    return res.status(200).json({ message: 'Academic year updated successfully.', academicYear: data });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 5. SEMESTERS
// ============================================================================
const SEMESTER_COLUMNS =
  'id, academic_year_id, number, label, start_date, end_date, is_current, created_at';

function validateSemesterBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const yearId = parseOptionalPositiveInt(body.academic_year_id);
  if (!yearId.ok || !yearId.value) {
    errors.academic_year_id = 'Academic year ID must be a positive integer.';
  } else {
    data.academic_year_id = yearId.value;
  }

  const num = readBoundedNumber(body.number, {
    required: true,
    min: 1,
    max: 12,
    integer: true,
    label: 'Semester number',
  });
  if (!num.ok) errors.number = num.error;
  else data.number = num.value;

  const label = readTrimmedString(body.label, { required: true, min: 2, max: 60, label: 'Label' });
  if (!label.ok) errors.label = label.error;
  else data.label = label.value;

  if (!isValidIsoDate(body.start_date)) errors.start_date = 'Start date must be a valid YYYY-MM-DD date.';
  else data.start_date = body.start_date;

  if (!isValidIsoDate(body.end_date)) errors.end_date = 'End date must be a valid YYYY-MM-DD date.';
  else data.end_date = body.end_date;

  if (data.start_date && data.end_date && data.end_date <= data.start_date) {
    errors.end_date = 'End date must be after start date.';
  }

  if (typeof body.is_current === 'boolean') data.is_current = body.is_current;

  return { ok: Object.keys(errors).length === 0, errors, data };
}

router.get('/semesters', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase
      .from('semesters')
      .select(SEMESTER_COLUMNS)
      .order('academic_year_id', { ascending: false })
      .order('number', { ascending: true });
    const yearId = parseQueryPositiveId(req.query.academic_year_id);
    if (yearId) query = query.eq('academic_year_id', yearId);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch semesters.', 'semester');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/semesters', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const v = validateSemesterBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('semesters')
      .insert(v.data)
      .select(SEMESTER_COLUMNS)
      .single();
    if (error) throw mapDbError(error, 'Failed to create semester.', 'semester');

    if (data.is_current) {
      const { error: clearErr } = await supabase
        .from('semesters')
        .update({ is_current: false })
        .neq('id', data.id);
      if (clearErr) throw mapDbError(clearErr, 'Failed to clear previous current semester.', 'semester');
    }

    await logAuditEvent({
      user: req.user,
      action: 'semester.create',
      entityType: 'semester',
      entityId: data.id,
      summary: `Created semester ${data.label}.`,
    });
    return res.status(201).json({ message: 'Semester created successfully.', semester: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/semesters/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateSemesterBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('semesters')
      .update(v.data)
      .eq('id', id)
      .select(SEMESTER_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update semester.', 'semester');
    if (!data) return res.status(404).json({ message: 'Semester not found.' });

    if (data.is_current) {
      const { error: clearErr } = await supabase
        .from('semesters')
        .update({ is_current: false })
        .neq('id', data.id);
      if (clearErr) throw mapDbError(clearErr, 'Failed to clear previous current semester.', 'semester');
    }

    await logAuditEvent({
      user: req.user,
      action: 'semester.update',
      entityType: 'semester',
      entityId: data.id,
      summary: `Updated semester ${data.label}.`,
    });
    return res.status(200).json({ message: 'Semester updated successfully.', semester: data });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 6. CLASS SECTIONS
// ============================================================================
const SECTION_COLUMNS = 'id, course_id, semester_id, name, room, capacity, archived, created_at';

function validateSectionBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const courseId = parseOptionalPositiveInt(body.course_id);
  if (!courseId.ok || !courseId.value) errors.course_id = 'Course ID must be a positive integer.';
  else data.course_id = courseId.value;

  const semId = parseOptionalPositiveInt(body.semester_id);
  if (!semId.ok) errors.semester_id = 'Semester ID must be a positive integer or null.';
  else data.semester_id = semId.value;

  const name = readTrimmedString(body.name, { required: true, min: 1, max: 40, label: 'Name' });
  if (!name.ok) errors.name = name.error;
  else data.name = name.value;

  const room = readTrimmedString(body.room, { max: 40, label: 'Room' });
  if (!room.ok) errors.room = room.error;
  else data.room = room.value;

  const capacity = readBoundedNumber(body.capacity ?? 60, {
    required: true,
    min: 1,
    max: 500,
    integer: true,
    label: 'Capacity',
  });
  if (!capacity.ok) errors.capacity = capacity.error;
  else data.capacity = capacity.value;

  return { ok: Object.keys(errors).length === 0, errors, data };
}

router.get('/sections', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase
      .from('class_sections')
      .select(SECTION_COLUMNS)
      .order('course_id', { ascending: true })
      .order('name', { ascending: true });
    if (!parseBoolFlag(req.query.include_archived)) query = query.eq('archived', false);
    const courseId = parseQueryPositiveId(req.query.course_id);
    if (courseId) query = query.eq('course_id', courseId);
    const semId = parseQueryPositiveId(req.query.semester_id);
    if (semId) query = query.eq('semester_id', semId);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch sections.', 'section');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/sections', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const v = validateSectionBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('class_sections')
      .insert(v.data)
      .select(SECTION_COLUMNS)
      .single();
    if (error) throw mapDbError(error, 'Failed to create section.', 'section');

    await logAuditEvent({
      user: req.user,
      action: 'section.create',
      entityType: 'section',
      entityId: data.id,
      summary: `Created section ${data.name}.`,
    });
    return res.status(201).json({ message: 'Section created successfully.', section: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/sections/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateSectionBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('class_sections')
      .update(v.data)
      .eq('id', id)
      .select(SECTION_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update section.', 'section');
    if (!data) return res.status(404).json({ message: 'Section not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'section.update',
      entityType: 'section',
      entityId: data.id,
      summary: `Updated section ${data.name}.`,
    });
    return res.status(200).json({ message: 'Section updated successfully.', section: data });
  } catch (err) {
    return next(err);
  }
});

router.post('/sections/:id/archive', requireAuth, requireAdmin, (req, res, next) =>
  handleArchiveToggle(req, res, next, {
    table: 'class_sections',
    columns: SECTION_COLUMNS,
    entityType: 'section',
    label: 'Section',
  })
);

// ============================================================================
// 7. FACULTY & FACULTY ASSIGNMENTS
// ============================================================================
const FACULTY_COLUMNS =
  'id, user_id, employee_code, name, email, department_id, designation, phone, archived, created_at, updated_at';

function validateFacultyBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const emp = readTrimmedString(body.employee_code, {
    required: true,
    min: 2,
    max: 30,
    label: 'Employee code',
  });
  if (!emp.ok) errors.employee_code = emp.error;
  else data.employee_code = emp.value.toUpperCase();

  const name = readTrimmedString(body.name, { required: true, min: 2, max: 120, label: 'Name' });
  if (!name.ok) errors.name = name.error;
  else data.name = name.value;

  const email = readTrimmedString(body.email, { required: true, min: 3, max: 150, label: 'Email' });
  if (!email.ok) errors.email = email.error;
  else if (!EMAIL_PATTERN.test(email.value)) errors.email = 'Email format is invalid.';
  else data.email = email.value;

  const deptId = parseOptionalPositiveInt(body.department_id);
  if (!deptId.ok) errors.department_id = 'Department ID must be a positive integer or null.';
  else data.department_id = deptId.value;

  const desig = readTrimmedString(body.designation ?? 'Assistant Professor', {
    max: 80,
    label: 'Designation',
  });
  if (!desig.ok) errors.designation = desig.error;
  else data.designation = desig.value || 'Assistant Professor';

  const phone = readTrimmedString(body.phone, { max: 40, label: 'Phone' });
  if (!phone.ok) errors.phone = phone.error;
  else data.phone = phone.value;

  if (Object.prototype.hasOwnProperty.call(body, 'user_id') && body.user_id !== undefined) {
    if (body.user_id === null || body.user_id === '') {
      data.user_id = null;
    } else if (typeof body.user_id !== 'string' || !UUID_PATTERN.test(body.user_id.trim())) {
      errors.user_id = 'User ID must be a valid UUID or null.';
    } else {
      data.user_id = body.user_id.trim();
    }
  }

  return { ok: Object.keys(errors).length === 0, errors, data };
}

router.get('/faculty', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase.from('faculty').select(FACULTY_COLUMNS).order('name', { ascending: true });
    if (!parseBoolFlag(req.query.include_archived)) query = query.eq('archived', false);
    const deptId = parseQueryPositiveId(req.query.department_id);
    if (deptId) query = query.eq('department_id', deptId);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch faculty.', 'faculty');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/faculty', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const v = validateFacultyBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('faculty')
      .insert(v.data)
      .select(FACULTY_COLUMNS)
      .single();
    if (error) throw mapDbError(error, 'Failed to create faculty record.', 'faculty');

    await logAuditEvent({
      user: req.user,
      action: 'faculty.create',
      entityType: 'faculty',
      entityId: data.id,
      summary: `Created faculty record ${data.employee_code} (${data.name}).`,
    });
    return res.status(201).json({ message: 'Faculty created successfully.', faculty: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/faculty/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateFacultyBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('faculty')
      .update(v.data)
      .eq('id', id)
      .select(FACULTY_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update faculty record.', 'faculty');
    if (!data) return res.status(404).json({ message: 'Faculty record not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'faculty.update',
      entityType: 'faculty',
      entityId: data.id,
      summary: `Updated faculty record ${data.employee_code}.`,
    });
    return res.status(200).json({ message: 'Faculty updated successfully.', faculty: data });
  } catch (err) {
    return next(err);
  }
});

router.post('/faculty/:id/archive', requireAuth, requireAdmin, (req, res, next) =>
  handleArchiveToggle(req, res, next, {
    table: 'faculty',
    columns: FACULTY_COLUMNS,
    entityType: 'faculty',
    label: 'Faculty',
  })
);

const FACULTY_ASSIGN_COLUMNS =
  'id, faculty_id, subject_id, section_id, academic_year_id, created_at';

router.get('/faculty-assignments', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase
      .from('faculty_assignments')
      .select(FACULTY_ASSIGN_COLUMNS)
      .order('id', { ascending: true });
    const facultyId = parseQueryPositiveId(req.query.faculty_id);
    if (facultyId) query = query.eq('faculty_id', facultyId);
    const subjectId = parseQueryPositiveId(req.query.subject_id);
    if (subjectId) query = query.eq('subject_id', subjectId);
    const sectionId = parseQueryPositiveId(req.query.section_id);
    if (sectionId) query = query.eq('section_id', sectionId);
    const yearId = parseQueryPositiveId(req.query.academic_year_id);
    if (yearId) query = query.eq('academic_year_id', yearId);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch faculty assignments.', 'faculty assignment');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/faculty-assignments', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    if (!isPlainObject(req.body)) {
      return sendValidationError(res, { body: 'Request body must be a JSON object.' });
    }
    const errors = {};
    const facultyId = parseOptionalPositiveInt(req.body.faculty_id);
    if (!facultyId.ok || !facultyId.value) errors.faculty_id = 'Faculty ID must be a positive integer.';
    const subjectId = parseOptionalPositiveInt(req.body.subject_id);
    if (!subjectId.ok || !subjectId.value) errors.subject_id = 'Subject ID must be a positive integer.';
    const sectionId = parseOptionalPositiveInt(req.body.section_id);
    if (!sectionId.ok) errors.section_id = 'Section ID must be a positive integer or null.';
    const yearId = parseOptionalPositiveInt(req.body.academic_year_id);
    if (!yearId.ok) errors.academic_year_id = 'Academic year ID must be a positive integer or null.';

    if (Object.keys(errors).length > 0) return sendValidationError(res, errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('faculty_assignments')
      .insert({
        faculty_id: facultyId.value,
        subject_id: subjectId.value,
        section_id: sectionId.value,
        academic_year_id: yearId.value,
      })
      .select(FACULTY_ASSIGN_COLUMNS)
      .single();
    if (error) throw mapDbError(error, 'Failed to assign faculty.', 'faculty assignment');

    await logAuditEvent({
      user: req.user,
      action: 'faculty_assignment.create',
      entityType: 'faculty_assignment',
      entityId: data.id,
      summary: `Assigned faculty #${data.faculty_id} to subject #${data.subject_id}.`,
    });
    return res.status(201).json({ message: 'Faculty assigned successfully.', assignment: data });
  } catch (err) {
    return next(err);
  }
});

router.delete('/faculty-assignments/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('faculty_assignments')
      .delete()
      .eq('id', id)
      .select(FACULTY_ASSIGN_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to delete faculty assignment.', 'faculty assignment');
    if (!data) return res.status(404).json({ message: 'Faculty assignment not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'faculty_assignment.delete',
      entityType: 'faculty_assignment',
      entityId: data.id,
      summary: `Removed faculty assignment #${data.id}.`,
    });
    return res.status(200).json({ message: 'Faculty assignment deleted successfully.', assignment: data });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 8. ATTENDANCE SESSIONS, RECORDS, SUMMARY & EXPORT
// ============================================================================
const SESSION_COLUMNS =
  'id, subject_id, section_id, faculty_id, session_date, start_time, end_time, topic, created_by, created_at, updated_at';
const ATT_RECORD_COLUMNS =
  'id, session_id, student_id, status, remarks, updated_by, created_at, updated_at';

router.get('/attendance/sessions', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase
      .from('attendance_sessions')
      .select(SESSION_COLUMNS)
      .order('session_date', { ascending: false })
      .order('id', { ascending: false });

    const subjectId = parseQueryPositiveId(req.query.subject_id);
    if (subjectId) query = query.eq('subject_id', subjectId);
    const sectionId = parseQueryPositiveId(req.query.section_id);
    if (sectionId) query = query.eq('section_id', sectionId);
    const facultyId = parseQueryPositiveId(req.query.faculty_id);
    if (facultyId) query = query.eq('faculty_id', facultyId);
    if (typeof req.query.date === 'string' && isValidIsoDate(req.query.date.trim())) {
      query = query.eq('session_date', req.query.date.trim());
    }
    if (typeof req.query.from === 'string' && isValidIsoDate(req.query.from.trim())) {
      query = query.gte('session_date', req.query.from.trim());
    }
    if (typeof req.query.to === 'string' && isValidIsoDate(req.query.to.trim())) {
      query = query.lte('session_date', req.query.to.trim());
    }

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch attendance sessions.', 'attendance session');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

// Upsert/create attendance session. Matches coalesce unique index safely in JS.
router.post('/attendance/sessions', requireAuth, requireStaff, async (req, res, next) => {
  try {
    if (!isPlainObject(req.body)) {
      return sendValidationError(res, { body: 'Request body must be a JSON object.' });
    }
    const errors = {};
    const subjectId = parseOptionalPositiveInt(req.body.subject_id);
    if (!subjectId.ok || !subjectId.value) errors.subject_id = 'Subject ID must be a positive integer.';
    const sectionId = parseOptionalPositiveInt(req.body.section_id);
    if (!sectionId.ok) errors.section_id = 'Section ID must be a positive integer or null.';
    const facultyId = parseOptionalPositiveInt(req.body.faculty_id);
    if (!facultyId.ok) errors.faculty_id = 'Faculty ID must be a positive integer or null.';

    const sessionDate = typeof req.body.session_date === 'string' ? req.body.session_date.trim() : '';
    if (!isValidIsoDate(sessionDate)) errors.session_date = 'Session date must be a valid YYYY-MM-DD date.';

    const startTime = normalizeTime(req.body.start_time);
    if (!startTime.ok) errors.start_time = 'Start time must use HH:MM or HH:MM:SS format.';
    const endTime = normalizeTime(req.body.end_time);
    if (!endTime.ok) errors.end_time = 'End time must use HH:MM or HH:MM:SS format.';

    if (startTime.ok && endTime.ok && startTime.seconds !== null && endTime.seconds !== null) {
      if (endTime.seconds <= startTime.seconds) {
        errors.end_time = 'End time must be after start time.';
      }
    }

    const topic = readTrimmedString(req.body.topic, { max: 200, label: 'Topic' });
    if (!topic.ok) errors.topic = topic.error;

    if (Object.keys(errors).length > 0) return sendValidationError(res, errors);

    const supabase = ensureConfigured();
    // Match PostgreSQL unique index: (subject_id, coalesce(section_id, -1), session_date, coalesce(start_time, '00:00'::time))
    let existingQuery = supabase
      .from('attendance_sessions')
      .select(SESSION_COLUMNS)
      .eq('subject_id', subjectId.value)
      .eq('session_date', sessionDate);
    existingQuery = sectionId.value
      ? existingQuery.eq('section_id', sectionId.value)
      : existingQuery.is('section_id', null);

    const { data: candidates, error: findErr } = await existingQuery;
    if (findErr) throw mapDbError(findErr, 'Failed to check existing session.', 'attendance session');

    const targetStartKey = startTime.value || '00:00:00';
    const existing = (candidates || []).find(
      (s) => (s.start_time || '00:00:00') === targetStartKey
    );

    if (existing) {
      const { data: updated, error: updateErr } = await supabase
        .from('attendance_sessions')
        .update({
          faculty_id: facultyId.value ?? existing.faculty_id,
          end_time: endTime.value ?? existing.end_time,
          topic: topic.value !== '' ? topic.value : existing.topic,
        })
        .eq('id', existing.id)
        .select(SESSION_COLUMNS)
        .single();
      if (updateErr) throw mapDbError(updateErr, 'Failed to update session.', 'attendance session');

      return res.status(200).json({
        message: 'Existing attendance session loaded and updated.',
        session: updated,
        existed: true,
      });
    }

    const { data: created, error: createErr } = await supabase
      .from('attendance_sessions')
      .insert({
        subject_id: subjectId.value,
        section_id: sectionId.value,
        faculty_id: facultyId.value,
        session_date: sessionDate,
        start_time: startTime.value,
        end_time: endTime.value,
        topic: topic.value,
        created_by: req.user.id,
      })
      .select(SESSION_COLUMNS)
      .single();
    if (createErr) throw mapDbError(createErr, 'Failed to create attendance session.', 'attendance session');

    await logAuditEvent({
      user: req.user,
      action: 'attendance_session.create',
      entityType: 'attendance_session',
      entityId: created.id,
      summary: `Created attendance session for subject #${created.subject_id} on ${created.session_date}.`,
    });

    return res.status(201).json({
      message: 'Attendance session created successfully.',
      session: created,
      existed: false,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/attendance/sessions/:id/records', requireAuth, async (req, res, next) => {
  try {
    const sessionId = getIdParam(req, res);
    if (!sessionId) return;

    const supabase = ensureConfigured();
    const { data: session, error: sessErr } = await supabase
      .from('attendance_sessions')
      .select(SESSION_COLUMNS)
      .eq('id', sessionId)
      .maybeSingle();
    if (sessErr) throw mapDbError(sessErr, 'Failed to load session.', 'attendance session');
    if (!session) return res.status(404).json({ message: 'Attendance session not found.' });

    let query = supabase
      .from('attendance_records')
      .select(ATT_RECORD_COLUMNS)
      .eq('session_id', sessionId)
      .order('student_id', { ascending: true });

    if (!isStaffUser(req.user)) {
      const ownIds = await resolveOwnStudentIds(req.user);
      if (ownIds.length === 0) return res.status(200).json({ session, records: [] });
      query = query.in('student_id', ownIds);
    }

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch attendance records.', 'attendance record');
    return res.status(200).json({ session, records: data || [] });
  } catch (err) {
    return next(err);
  }
});

router.post('/attendance/sessions/:id/records', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const sessionId = getIdParam(req, res);
    if (!sessionId) return;

    if (!isPlainObject(req.body) || !Array.isArray(req.body.records) || req.body.records.length === 0) {
      return sendValidationError(res, { records: 'Provide a non-empty records array.' });
    }
    if (req.body.records.length > MAX_BULK_ITEMS) {
      return sendValidationError(res, {
        records: `At most ${MAX_BULK_ITEMS} attendance records can be saved per request.`,
      });
    }

    const supabase = ensureConfigured();
    const { data: session, error: sessErr } = await supabase
      .from('attendance_sessions')
      .select('id, subject_id, session_date')
      .eq('id', sessionId)
      .maybeSingle();
    if (sessErr) throw mapDbError(sessErr, 'Failed to load session.', 'attendance session');
    if (!session) return res.status(404).json({ message: 'Attendance session not found.' });

    const errors = {};
    const deduped = new Map();

    req.body.records.forEach((item, index) => {
      if (!isPlainObject(item)) {
        errors[`records[${index}]`] = 'Each entry must be a JSON object.';
        return;
      }
      const sid = parseOptionalPositiveInt(item.student_id);
      if (!sid.ok || !sid.value) {
        errors[`records[${index}].student_id`] = 'Student ID must be a positive integer.';
        return;
      }
      const status = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
      if (!ATTENDANCE_STATUSES.includes(status)) {
        errors[`records[${index}].status`] = `Status must be one of: ${ATTENDANCE_STATUSES.join(', ')}.`;
        return;
      }
      const remarks = readTrimmedString(item.remarks, { max: 250, label: 'Remarks' });
      if (!remarks.ok) {
        errors[`records[${index}].remarks`] = remarks.error;
        return;
      }
      deduped.set(sid.value, {
        session_id: sessionId,
        student_id: sid.value,
        status,
        remarks: remarks.value,
        updated_by: req.user.id,
      });
    });

    if (Object.keys(errors).length > 0) return sendValidationError(res, errors);

    // Load existing statuses to detect and audit attendance corrections.
    const { data: existingRows, error: existingErr } = await supabase
      .from('attendance_records')
      .select('student_id, status')
      .eq('session_id', sessionId);
    if (existingErr) throw mapDbError(existingErr, 'Failed to check existing attendance.', 'attendance record');

    const prevByStudent = new Map((existingRows || []).map((r) => [r.student_id, r.status]));
    const rowsToUpsert = Array.from(deduped.values());
    const corrections = [];

    for (const row of rowsToUpsert) {
      const prev = prevByStudent.get(row.student_id);
      if (prev && prev !== row.status) {
        corrections.push({ student_id: row.student_id, from: prev, to: row.status });
      }
    }

    const { data: savedRows, error: upsertErr } = await supabase
      .from('attendance_records')
      .upsert(rowsToUpsert, { onConflict: 'session_id,student_id' })
      .select(ATT_RECORD_COLUMNS);
    if (upsertErr) throw mapDbError(upsertErr, 'Failed to save attendance records.', 'attendance record');

    await logAuditEvent({
      user: req.user,
      action: corrections.length > 0 ? 'attendance.correction' : 'attendance.mark',
      entityType: 'attendance_session',
      entityId: sessionId,
      summary: `Saved ${savedRows.length} attendance records for session #${sessionId}${corrections.length > 0 ? ` (${corrections.length} corrected)` : ''}.`,
      changes: {
        savedCount: savedRows.length,
        correctionCount: corrections.length,
        corrections: corrections.slice(0, 50),
      },
    });

    return res.status(200).json({
      message: 'Attendance records saved successfully.',
      saved: savedRows.length,
      corrections,
      records: savedRows || [],
    });
  } catch (err) {
    return next(err);
  }
});

// Shared loader for GET /attendance/summary and GET /attendance/export
async function buildAttendanceDataset(req) {
  const supabase = ensureConfigured();
  const staff = isStaffUser(req.user);

  const filterStudentId = parseQueryPositiveId(req.query.student_id);
  const filterSubjectId = parseQueryPositiveId(req.query.subject_id);
  const filterSectionId = parseQueryPositiveId(req.query.section_id);
  const filterDeptId = parseQueryPositiveId(req.query.department_id);
  const fromDate =
    typeof req.query.from === 'string' && isValidIsoDate(req.query.from.trim())
      ? req.query.from.trim()
      : null;
  const toDate =
    typeof req.query.to === 'string' && isValidIsoDate(req.query.to.trim())
      ? req.query.to.trim()
      : null;

  let allowedStudentIds = null;
  if (!staff) {
    const ownIds = await resolveOwnStudentIds(req.user);
    if (filterStudentId && !ownIds.includes(filterStudentId)) {
      throw createHttpError(403, 'You can only view your own attendance summary.');
    }
    allowedStudentIds = filterStudentId ? [filterStudentId] : ownIds;
  } else if (filterStudentId) {
    allowedStudentIds = [filterStudentId];
  }

  const settings = await readAppSetting(
    supabase,
    'low_attendance_threshold',
    DEFAULT_ATTENDANCE_SETTINGS
  );

  // Empty scope fast-path for unlinked student accounts
  if (allowedStudentIds && allowedStudentIds.length === 0) {
    return {
      settings,
      overall: calculateAttendanceSummary([], settings),
      studentWise: [],
      subjectWise: [],
      departmentWise: [],
      lowAttendanceAlerts: [],
      detailRows: [],
    };
  }

  let sessQuery = supabase
    .from('attendance_sessions')
    .select('id, subject_id, section_id, session_date, start_time, end_time, topic');
  if (filterSubjectId) sessQuery = sessQuery.eq('subject_id', filterSubjectId);
  if (filterSectionId) sessQuery = sessQuery.eq('section_id', filterSectionId);
  if (fromDate) sessQuery = sessQuery.gte('session_date', fromDate);
  if (toDate) sessQuery = sessQuery.lte('session_date', toDate);

  const [sessRes, subjectsRes, deptsRes] = await Promise.all([
    sessQuery,
    supabase.from('subjects').select('id, code, name, department_id'),
    supabase.from('departments').select('id, code, name'),
  ]);
  if (sessRes.error) throw mapDbError(sessRes.error, 'Failed to load sessions.', 'attendance session');
  if (subjectsRes.error) throw mapDbError(subjectsRes.error, 'Failed to load subjects.', 'subject');
  if (deptsRes.error) throw mapDbError(deptsRes.error, 'Failed to load departments.', 'department');

  const sessions = sessRes.data || [];
  if (sessions.length === 0) {
    return {
      settings,
      overall: calculateAttendanceSummary([], settings),
      studentWise: [],
      subjectWise: [],
      departmentWise: [],
      lowAttendanceAlerts: [],
      detailRows: [],
    };
  }

  const sessionMap = new Map(sessions.map((s) => [s.id, s]));
  const subjectMap = new Map((subjectsRes.data || []).map((s) => [s.id, s]));
  const deptMap = new Map((deptsRes.data || []).map((d) => [d.id, d]));

  let recQuery = supabase
    .from('attendance_records')
    .select('id, session_id, student_id, status, remarks, updated_at')
    .in(
      'session_id',
      sessions.map((s) => s.id)
    );
  if (allowedStudentIds) recQuery = recQuery.in('student_id', allowedStudentIds);

  const { data: recRows, error: recErr } = await recQuery;
  if (recErr) throw mapDbError(recErr, 'Failed to load attendance records.', 'attendance record');

  const studentIds = [...new Set((recRows || []).map((r) => r.student_id))];
  const studentsRes =
    studentIds.length > 0
      ? await supabase
          .from('students')
          .select('id, name, register_number, department_id, department, section_id')
          .in('id', studentIds)
      : { data: [], error: null };
  if (studentsRes.error) throw mapDbError(studentsRes.error, 'Failed to load students.', 'student');
  const studentMap = new Map((studentsRes.data || []).map((s) => [s.id, s]));

  // Apply optional department_id filter cleanly across student/subject
  const filteredRecords = [];
  for (const r of recRows || []) {
    const student = studentMap.get(r.student_id);
    const session = sessionMap.get(r.session_id);
    const subject = session ? subjectMap.get(session.subject_id) : null;
    if (!session) continue;

    if (filterDeptId) {
      const matchesDept =
        student?.department_id === filterDeptId || subject?.department_id === filterDeptId;
      if (!matchesDept) continue;
    }

    filteredRecords.push({ rec: r, student, session, subject });
  }

  const byStudent = new Map();
  const bySubject = new Map();
  const byDept = new Map();
  const detailRows = [];

  for (const { rec, student, session, subject } of filteredRecords) {
    if (!byStudent.has(rec.student_id)) {
      byStudent.set(rec.student_id, { student, records: [] });
    }
    byStudent.get(rec.student_id).records.push(rec);

    if (subject) {
      if (!bySubject.has(subject.id)) {
        bySubject.set(subject.id, { subject, records: [] });
      }
      bySubject.get(subject.id).records.push(rec);
    }

    const deptId = student?.department_id ?? subject?.department_id ?? null;
    const deptKey = deptId !== null ? String(deptId) : 'unassigned';
    if (!byDept.has(deptKey)) {
      const dept = deptId !== null ? deptMap.get(deptId) : null;
      byDept.set(deptKey, {
        department_id: deptId,
        code: dept?.code || 'N/A',
        name: dept?.name || student?.department || 'Unassigned',
        records: [],
      });
    }
    byDept.get(deptKey).records.push(rec);

    detailRows.push({
      session_date: session.session_date,
      subject_code: subject?.code || '',
      subject_name: subject?.name || '',
      register_number: student?.register_number || '',
      student_name: student?.name || `Student #${rec.student_id}`,
      status: rec.status,
      remarks: rec.remarks || '',
    });
  }

  const studentWise = Array.from(byStudent.entries())
    .map(([studentId, { student, records }]) => ({
      student_id: studentId,
      name: student?.name || `Student #${studentId}`,
      register_number: student?.register_number || null,
      department_id: student?.department_id || null,
      section_id: student?.section_id || null,
      ...calculateAttendanceSummary(records, settings),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const subjectWise = Array.from(bySubject.values())
    .map(({ subject, records }) => ({
      subject_id: subject.id,
      code: subject.code,
      name: subject.name,
      ...calculateAttendanceSummary(records, settings),
    }))
    .sort((a, b) => a.code.localeCompare(b.code));

  const departmentWise = Array.from(byDept.values())
    .map(({ department_id, code, name, records }) => ({
      department_id,
      code,
      name,
      ...calculateAttendanceSummary(records, settings),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const lowAttendanceAlerts = studentWise
    .filter((s) => s.belowThreshold)
    .sort((a, b) => (a.percentage ?? 0) - (b.percentage ?? 0));

  detailRows.sort((a, b) => b.session_date.localeCompare(a.session_date));

  return {
    settings,
    overall: calculateAttendanceSummary(
      filteredRecords.map((item) => item.rec),
      settings
    ),
    studentWise,
    subjectWise,
    departmentWise,
    lowAttendanceAlerts,
    detailRows,
  };
}

router.get('/attendance/summary', requireAuth, async (req, res, next) => {
  try {
    const dataset = await buildAttendanceDataset(req);
    return res.status(200).json({
      settings: dataset.settings,
      overall: dataset.overall,
      studentWise: dataset.studentWise,
      subjectWise: dataset.subjectWise,
      departmentWise: dataset.departmentWise,
      lowAttendanceAlerts: dataset.lowAttendanceAlerts,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/attendance/export', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const dataset = await buildAttendanceDataset(req);
    const headers = [
      { key: 'session_date', label: 'Session Date' },
      { key: 'subject_code', label: 'Subject Code' },
      { key: 'subject_name', label: 'Subject Name' },
      { key: 'register_number', label: 'Register Number' },
      { key: 'student_name', label: 'Student Name' },
      { key: 'status', label: 'Status' },
      { key: 'remarks', label: 'Remarks' },
    ];
    const csv = rowsToCsv(headers, dataset.detailRows);

    await logAuditEvent({
      user: req.user,
      action: 'attendance.export',
      entityType: 'attendance',
      summary: `Exported ${dataset.detailRows.length} attendance rows to CSV.`,
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="attendance-export.csv"');
    return res.status(200).send(csv);
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 9. ASSESSMENTS, MARKS & TRANSCRIPT
// ============================================================================
const ASSESSMENT_COLUMNS =
  'id, subject_id, title, exam_type, max_marks, weightage, assessment_date, semester_number, created_by, created_at, updated_at';
const MARKS_COLUMNS =
  'id, assessment_id, student_id, obtained_marks, remarks, graded_by, created_at, updated_at';

function validateAssessmentBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const subjectId = parseOptionalPositiveInt(body.subject_id);
  if (!subjectId.ok || !subjectId.value) errors.subject_id = 'Subject ID must be a positive integer.';
  else data.subject_id = subjectId.value;

  const title = readTrimmedString(body.title, { required: true, min: 2, max: 120, label: 'Title' });
  if (!title.ok) errors.title = title.error;
  else data.title = title.value;

  const examType = typeof body.exam_type === 'string' ? body.exam_type.trim().toLowerCase() : '';
  if (!EXAM_TYPES.includes(examType)) {
    errors.exam_type = `Exam type must be one of: ${EXAM_TYPES.join(', ')}.`;
  } else {
    data.exam_type = examType;
  }

  const maxMarks = readBoundedNumber(body.max_marks, {
    required: true,
    min: 0.01,
    max: 1000,
    label: 'Max marks',
  });
  if (!maxMarks.ok) errors.max_marks = maxMarks.error;
  else data.max_marks = maxMarks.value;

  const weightage = readBoundedNumber(body.weightage ?? 0, {
    required: true,
    min: 0,
    max: 100,
    label: 'Weightage',
  });
  if (!weightage.ok) errors.weightage = weightage.error;
  else data.weightage = weightage.value;

  if (body.assessment_date === undefined || body.assessment_date === null || body.assessment_date === '') {
    data.assessment_date = null;
  } else if (!isValidIsoDate(String(body.assessment_date).trim())) {
    errors.assessment_date = 'Assessment date must be a valid YYYY-MM-DD date.';
  } else {
    data.assessment_date = String(body.assessment_date).trim();
  }

  const sem = readBoundedNumber(body.semester_number ?? 1, {
    required: true,
    min: 1,
    max: 12,
    integer: true,
    label: 'Semester number',
  });
  if (!sem.ok) errors.semester_number = sem.error;
  else data.semester_number = sem.value;

  return { ok: Object.keys(errors).length === 0, errors, data };
}

router.get('/assessments', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase
      .from('assessments')
      .select(ASSESSMENT_COLUMNS)
      .order('assessment_date', { ascending: false, nullsFirst: false })
      .order('id', { ascending: false });

    const subjectId = parseQueryPositiveId(req.query.subject_id);
    if (subjectId) query = query.eq('subject_id', subjectId);
    const sem = parseQueryPositiveId(req.query.semester_number);
    if (sem && sem <= 12) query = query.eq('semester_number', sem);
    const examType =
      typeof req.query.exam_type === 'string' ? req.query.exam_type.trim().toLowerCase() : '';
    if (EXAM_TYPES.includes(examType)) query = query.eq('exam_type', examType);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch assessments.', 'assessment');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/assessments', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const v = validateAssessmentBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('assessments')
      .insert({ ...v.data, created_by: req.user.id })
      .select(ASSESSMENT_COLUMNS)
      .single();
    if (error) throw mapDbError(error, 'Failed to create assessment.', 'assessment');

    await logAuditEvent({
      user: req.user,
      action: 'assessment.create',
      entityType: 'assessment',
      entityId: data.id,
      summary: `Created assessment "${data.title}" (${data.exam_type}, max ${data.max_marks}).`,
    });
    return res.status(201).json({ message: 'Assessment created successfully.', assessment: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/assessments/:id', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateAssessmentBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('assessments')
      .update(v.data)
      .eq('id', id)
      .select(ASSESSMENT_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update assessment.', 'assessment');
    if (!data) return res.status(404).json({ message: 'Assessment not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'assessment.update',
      entityType: 'assessment',
      entityId: data.id,
      summary: `Updated assessment "${data.title}".`,
    });
    return res.status(200).json({ message: 'Assessment updated successfully.', assessment: data });
  } catch (err) {
    return next(err);
  }
});

router.delete('/assessments/:id', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('assessments')
      .delete()
      .eq('id', id)
      .select(ASSESSMENT_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to delete assessment.', 'assessment');
    if (!data) return res.status(404).json({ message: 'Assessment not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'assessment.delete',
      entityType: 'assessment',
      entityId: data.id,
      summary: `Deleted assessment "${data.title}".`,
    });
    return res.status(200).json({ message: 'Assessment deleted successfully.', assessment: data });
  } catch (err) {
    return next(err);
  }
});

router.get('/marks', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    const staff = isStaffUser(req.user);

    const filterAssessmentId = parseQueryPositiveId(req.query.assessment_id);
    const filterSubjectId = parseQueryPositiveId(req.query.subject_id);
    const filterStudentId = parseQueryPositiveId(req.query.student_id);
    const semRaw = parseQueryPositiveId(req.query.semester_number);
    const filterSemester = semRaw && semRaw <= 12 ? semRaw : null;

    let allowedStudentIds = null;
    if (!staff) {
      const ownIds = await resolveOwnStudentIds(req.user);
      if (filterStudentId && !ownIds.includes(filterStudentId)) {
        return res.status(403).json({ message: 'You can only view your own marks.' });
      }
      allowedStudentIds = filterStudentId ? [filterStudentId] : ownIds;
      if (allowedStudentIds.length === 0) return res.status(200).json([]);
    } else if (filterStudentId) {
      allowedStudentIds = [filterStudentId];
    }

    const gradingScale = await readAppSetting(supabase, 'grading_scale', DEFAULT_GRADING_SCALE);

    let assessQuery = supabase.from('assessments').select(ASSESSMENT_COLUMNS);
    if (filterAssessmentId) assessQuery = assessQuery.eq('id', filterAssessmentId);
    if (filterSubjectId) assessQuery = assessQuery.eq('subject_id', filterSubjectId);
    if (filterSemester) assessQuery = assessQuery.eq('semester_number', filterSemester);

    const { data: assessments, error: assessErr } = await assessQuery;
    if (assessErr) throw mapDbError(assessErr, 'Failed to load assessments.', 'assessment');
    if (!assessments || assessments.length === 0) return res.status(200).json([]);

    const assessmentMap = new Map(assessments.map((a) => [a.id, a]));
    const subjectIds = [...new Set(assessments.map((a) => a.subject_id))];

    let marksQuery = supabase
      .from('marks')
      .select(MARKS_COLUMNS)
      .in(
        'assessment_id',
        assessments.map((a) => a.id)
      )
      .order('id', { ascending: true });
    if (allowedStudentIds) marksQuery = marksQuery.in('student_id', allowedStudentIds);

    const [marksRes, subjectsRes] = await Promise.all([
      marksQuery,
      supabase.from('subjects').select('id, code, name, credits').in('id', subjectIds),
    ]);
    if (marksRes.error) throw mapDbError(marksRes.error, 'Failed to fetch marks.', 'marks');
    if (subjectsRes.error) throw mapDbError(subjectsRes.error, 'Failed to fetch subjects.', 'subject');

    const subjectMap = new Map((subjectsRes.data || []).map((s) => [s.id, s]));
    const markRows = marksRes.data || [];
    const studentIds = [...new Set(markRows.map((m) => m.student_id))];
    const studentsRes =
      studentIds.length > 0
        ? await supabase.from('students').select('id, name, register_number').in('id', studentIds)
        : { data: [], error: null };
    if (studentsRes.error) throw mapDbError(studentsRes.error, 'Failed to load students.', 'student');
    const studentMap = new Map((studentsRes.data || []).map((s) => [s.id, s]));

    const enriched = markRows.map((m) => {
      const assess = assessmentMap.get(m.assessment_id);
      const subj = assess ? subjectMap.get(assess.subject_id) : null;
      const stu = studentMap.get(m.student_id);
      const obtained = Number(m.obtained_marks);
      const maxMarks = Number(assess?.max_marks || 0);
      const percentage = maxMarks > 0 ? Math.round((obtained / maxMarks) * 10000) / 100 : null;
      const g = computeGrade(percentage, gradingScale);

      return {
        ...m,
        obtained_marks: obtained,
        max_marks: maxMarks,
        percentage,
        grade: g.grade,
        passed: g.passed,
        student_name: stu?.name || null,
        register_number: stu?.register_number || null,
        assessment_title: assess?.title || null,
        exam_type: assess?.exam_type || null,
        semester_number: assess?.semester_number || null,
        subject_id: assess?.subject_id || null,
        subject_code: subj?.code || null,
        subject_name: subj?.name || null,
      };
    });

    return res.status(200).json(enriched);
  } catch (err) {
    return next(err);
  }
});

router.post('/marks/bulk', requireAuth, requireStaff, async (req, res, next) => {
  try {
    if (!isPlainObject(req.body)) {
      return sendValidationError(res, { body: 'Request body must be a JSON object.' });
    }
    const assessmentId = parseOptionalPositiveInt(req.body.assessment_id);
    if (!assessmentId.ok || !assessmentId.value) {
      return sendValidationError(res, { assessment_id: 'Assessment ID must be a positive integer.' });
    }
    const rawEntries = Array.isArray(req.body.entries)
      ? req.body.entries
      : Array.isArray(req.body.marks)
        ? req.body.marks
        : null;
    if (!rawEntries || rawEntries.length === 0) {
      return sendValidationError(res, { entries: 'Provide a non-empty entries array.' });
    }
    if (rawEntries.length > MAX_BULK_ITEMS) {
      return sendValidationError(res, {
        entries: `At most ${MAX_BULK_ITEMS} mark entries can be saved per request.`,
      });
    }

    const supabase = ensureConfigured();
    const { data: assessment, error: assessErr } = await supabase
      .from('assessments')
      .select(ASSESSMENT_COLUMNS)
      .eq('id', assessmentId.value)
      .maybeSingle();
    if (assessErr) throw mapDbError(assessErr, 'Failed to load assessment.', 'assessment');
    if (!assessment) return res.status(404).json({ message: 'Assessment not found.' });

    const maxMarks = Number(assessment.max_marks);
    const errors = {};
    const deduped = new Map();

    rawEntries.forEach((item, index) => {
      if (!isPlainObject(item)) {
        errors[`entries[${index}]`] = 'Each entry must be a JSON object.';
        return;
      }
      const sid = parseOptionalPositiveInt(item.student_id);
      if (!sid.ok || !sid.value) {
        errors[`entries[${index}].student_id`] = 'Student ID must be a positive integer.';
        return;
      }
      const obtained = readBoundedNumber(item.obtained_marks, {
        required: true,
        min: 0,
        max: maxMarks,
        label: `Obtained marks (0-${maxMarks})`,
      });
      if (!obtained.ok) {
        errors[`entries[${index}].obtained_marks`] = obtained.error;
        return;
      }
      const remarks = readTrimmedString(item.remarks, { max: 250, label: 'Remarks' });
      if (!remarks.ok) {
        errors[`entries[${index}].remarks`] = remarks.error;
        return;
      }
      deduped.set(sid.value, {
        assessment_id: assessmentId.value,
        student_id: sid.value,
        obtained_marks: obtained.value,
        remarks: remarks.value,
        graded_by: req.user.id,
      });
    });

    if (Object.keys(errors).length > 0) return sendValidationError(res, errors);

    const rowsToUpsert = Array.from(deduped.values());
    const { data: savedRows, error: upsertErr } = await supabase
      .from('marks')
      .upsert(rowsToUpsert, { onConflict: 'assessment_id,student_id' })
      .select(MARKS_COLUMNS);
    if (upsertErr) throw mapDbError(upsertErr, 'Failed to save marks.', 'marks');

    await logAuditEvent({
      user: req.user,
      action: 'marks.bulk_upsert',
      entityType: 'assessment',
      entityId: assessmentId.value,
      summary: `Saved ${savedRows.length} mark entries for assessment "${assessment.title}".`,
      changes: { savedCount: savedRows.length, maxMarks },
    });

    return res.status(200).json({
      message: 'Marks saved successfully.',
      saved: savedRows.length,
      assessment,
      marks: savedRows || [],
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/marks/transcript/:studentId', requireAuth, async (req, res, next) => {
  try {
    const studentId = getIdParam(req, res, 'studentId');
    if (!studentId) return;

    const student = await getStudentById(studentId);
    if (!student) return res.status(404).json({ message: 'Student not found.' });

    if (!isStaffUser(req.user) && !isStudentOwnedByUser(student, req.user)) {
      return res.status(403).json({ message: 'You can only view your own transcript.' });
    }

    const supabase = ensureConfigured();
    const gradingScale = await readAppSetting(supabase, 'grading_scale', DEFAULT_GRADING_SCALE);

    const [deptRes, courseRes, sectionRes, marksRes] = await Promise.all([
      student.department_id
        ? supabase.from('departments').select('id, code, name').eq('id', student.department_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      student.course_id
        ? supabase.from('courses').select('id, code, name').eq('id', student.course_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      student.section_id
        ? supabase.from('class_sections').select('id, name, room').eq('id', student.section_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      supabase.from('marks').select(MARKS_COLUMNS).eq('student_id', student.id),
    ]);

    if (deptRes.error) throw mapDbError(deptRes.error, 'Failed to load department.', 'department');
    if (courseRes.error) throw mapDbError(courseRes.error, 'Failed to load course.', 'course');
    if (sectionRes.error) throw mapDbError(sectionRes.error, 'Failed to load section.', 'section');
    if (marksRes.error) throw mapDbError(marksRes.error, 'Failed to load marks.', 'marks');

    const markRows = marksRes.data || [];
    const assessmentIds = [...new Set(markRows.map((m) => m.assessment_id))];

    let assessments = [];
    let subjects = [];
    if (assessmentIds.length > 0) {
      const assessRes = await supabase
        .from('assessments')
        .select(ASSESSMENT_COLUMNS)
        .in('id', assessmentIds);
      if (assessRes.error) throw mapDbError(assessRes.error, 'Failed to load assessments.', 'assessment');
      assessments = assessRes.data || [];

      const subjectIds = [...new Set(assessments.map((a) => a.subject_id))];
      if (subjectIds.length > 0) {
        const subjRes = await supabase
          .from('subjects')
          .select('id, code, name, credits, semester_number')
          .in('id', subjectIds);
        if (subjRes.error) throw mapDbError(subjRes.error, 'Failed to load subjects.', 'subject');
        subjects = subjRes.data || [];
      }
    }

    const assessMap = new Map(assessments.map((a) => [a.id, a]));
    const subjMap = new Map(subjects.map((s) => [s.id, s]));
    const subjectBuckets = new Map();

    for (const m of markRows) {
      const assess = assessMap.get(m.assessment_id);
      if (!assess) continue;
      const subj = subjMap.get(assess.subject_id);
      if (!subj) continue;

      if (!subjectBuckets.has(subj.id)) {
        subjectBuckets.set(subj.id, {
          subject_id: subj.id,
          code: subj.code,
          name: subj.name,
          semester_number: assess.semester_number || subj.semester_number,
          credits: Number(subj.credits),
          obtained: 0,
          max: 0,
          assessments: [],
        });
      }
      const bucket = subjectBuckets.get(subj.id);
      const obtained = Number(m.obtained_marks);
      const maxMarks = Number(assess.max_marks);
      bucket.obtained += obtained;
      bucket.max += maxMarks;
      bucket.assessments.push({
        assessment_id: assess.id,
        title: assess.title,
        exam_type: assess.exam_type,
        obtained_marks: obtained,
        max_marks: maxMarks,
        percentage: maxMarks > 0 ? Math.round((obtained / maxMarks) * 10000) / 100 : null,
      });
    }

    const subjectSummaries = Array.from(subjectBuckets.values())
      .map((b) => {
        const percentage = b.max > 0 ? Math.round((b.obtained / b.max) * 10000) / 100 : null;
        const g = computeGrade(percentage, gradingScale);
        return {
          subject_id: b.subject_id,
          code: b.code,
          name: b.name,
          semester_number: b.semester_number,
          credits: b.credits,
          obtained_marks: Math.round(b.obtained * 100) / 100,
          max_marks: Math.round(b.max * 100) / 100,
          percentage,
          grade: g.grade,
          grade_points: g.points,
          passed: g.passed,
          assessments: b.assessments,
        };
      })
      .sort((a, b) => a.semester_number - b.semester_number || a.code.localeCompare(b.code));

    const bySemester = new Map();
    for (const s of subjectSummaries) {
      if (!bySemester.has(s.semester_number)) bySemester.set(s.semester_number, []);
      bySemester.get(s.semester_number).push(s);
    }

    const semesters = Array.from(bySemester.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([semNum, items]) => ({
        semester_number: semNum,
        gpa: calculateGpa(items, gradingScale),
        credits: Math.round(items.reduce((acc, i) => acc + i.credits, 0) * 10) / 10,
        subjects: items,
      }));

    const totalCreditsAttempted =
      Math.round(subjectSummaries.reduce((acc, i) => acc + i.credits, 0) * 10) / 10;

    return res.status(200).json({
      generatedAt: new Date().toISOString(),
      student: {
        id: student.id,
        name: student.name,
        email: student.email,
        register_number: student.register_number,
        semester_number: student.semester_number,
        status: student.status,
      },
      department: deptRes.data || null,
      course: courseRes.data || null,
      section: sectionRes.data || null,
      gradingScale: {
        label: gradingScale.label,
        passMin: gradingScale.passMin,
        bands: gradingScale.bands,
      },
      cgpa: calculateGpa(subjectSummaries, gradingScale),
      totalCreditsAttempted,
      passedSubjects: subjectSummaries.filter((s) => s.passed === true).length,
      failedSubjects: subjectSummaries.filter((s) => s.passed === false).length,
      semesters,
      subjects: subjectSummaries,
    });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 10. ASSIGNMENTS & SUBMISSIONS
// ============================================================================
const ASSIGNMENT_COLUMNS =
  'id, subject_id, section_id, faculty_id, title, description, due_date, max_marks, archived, created_by, created_at, updated_at';
const SUBMISSION_COLUMNS =
  'id, assignment_id, student_id, status, submission_note, storage_path, submitted_at, marks_obtained, feedback, graded_by, created_at, updated_at';

function validateAssignmentBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const subjectId = parseOptionalPositiveInt(body.subject_id);
  if (!subjectId.ok || !subjectId.value) errors.subject_id = 'Subject ID must be a positive integer.';
  else data.subject_id = subjectId.value;

  const sectionId = parseOptionalPositiveInt(body.section_id);
  if (!sectionId.ok) errors.section_id = 'Section ID must be a positive integer or null.';
  else data.section_id = sectionId.value;

  const facultyId = parseOptionalPositiveInt(body.faculty_id);
  if (!facultyId.ok) errors.faculty_id = 'Faculty ID must be a positive integer or null.';
  else data.faculty_id = facultyId.value;

  const title = readTrimmedString(body.title, { required: true, min: 2, max: 160, label: 'Title' });
  if (!title.ok) errors.title = title.error;
  else data.title = title.value;

  const desc = readTrimmedString(body.description, { max: 2000, label: 'Description' });
  if (!desc.ok) errors.description = desc.error;
  else data.description = desc.value;

  const dueDate = parseTimestamp(body.due_date);
  if (!dueDate) errors.due_date = 'Due date must be a valid ISO date/time.';
  else data.due_date = dueDate;

  const maxMarks = readBoundedNumber(body.max_marks ?? 100, {
    required: true,
    min: 0.01,
    max: 1000,
    label: 'Max marks',
  });
  if (!maxMarks.ok) errors.max_marks = maxMarks.error;
  else data.max_marks = maxMarks.value;

  return { ok: Object.keys(errors).length === 0, errors, data };
}

router.get('/assignments', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    const staff = isStaffUser(req.user);

    let query = supabase
      .from('assignments')
      .select(ASSIGNMENT_COLUMNS)
      .order('due_date', { ascending: true });
    if (!parseBoolFlag(req.query.include_archived)) query = query.eq('archived', false);

    const subjectId = parseQueryPositiveId(req.query.subject_id);
    if (subjectId) query = query.eq('subject_id', subjectId);
    const sectionId = parseQueryPositiveId(req.query.section_id);
    if (sectionId) query = query.eq('section_id', sectionId);
    const facultyId = parseQueryPositiveId(req.query.faculty_id);
    if (facultyId) query = query.eq('faculty_id', facultyId);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch assignments.', 'assignment');

    if (staff) {
      return res.status(200).json(data || []);
    }

    const ownStudents = await getStudentsForUser(req.user, { includeArchived: true });
    const ownSectionIds = new Set(ownStudents.map((s) => s.section_id).filter(Boolean));
    const ownStudentIds = ownStudents.map((s) => s.id);

    const visible = (data || []).filter(
      (a) => a.section_id === null || ownSectionIds.has(a.section_id)
    );

    if (ownStudentIds.length === 0 || visible.length === 0) {
      return res.status(200).json(visible.map((a) => ({ ...a, mySubmission: null })));
    }

    const { data: subs, error: subErr } = await supabase
      .from('assignment_submissions')
      .select(SUBMISSION_COLUMNS)
      .in('student_id', ownStudentIds)
      .in(
        'assignment_id',
        visible.map((a) => a.id)
      );
    if (subErr) throw mapDbError(subErr, 'Failed to load submissions.', 'submission');

    const subByAssignment = new Map((subs || []).map((s) => [s.assignment_id, s]));
    return res.status(200).json(
      visible.map((a) => ({
        ...a,
        mySubmission: subByAssignment.get(a.id) || null,
      }))
    );
  } catch (err) {
    return next(err);
  }
});

router.post('/assignments', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const v = validateAssignmentBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('assignments')
      .insert({ ...v.data, created_by: req.user.id })
      .select(ASSIGNMENT_COLUMNS)
      .single();
    if (error) throw mapDbError(error, 'Failed to create assignment.', 'assignment');

    await logAuditEvent({
      user: req.user,
      action: 'assignment.create',
      entityType: 'assignment',
      entityId: data.id,
      summary: `Created assignment "${data.title}".`,
    });
    return res.status(201).json({ message: 'Assignment created successfully.', assignment: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/assignments/:id', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateAssignmentBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('assignments')
      .update(v.data)
      .eq('id', id)
      .select(ASSIGNMENT_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update assignment.', 'assignment');
    if (!data) return res.status(404).json({ message: 'Assignment not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'assignment.update',
      entityType: 'assignment',
      entityId: data.id,
      summary: `Updated assignment "${data.title}".`,
    });
    return res.status(200).json({ message: 'Assignment updated successfully.', assignment: data });
  } catch (err) {
    return next(err);
  }
});

router.post('/assignments/:id/archive', requireAuth, requireStaff, (req, res, next) =>
  handleArchiveToggle(req, res, next, {
    table: 'assignments',
    columns: ASSIGNMENT_COLUMNS,
    entityType: 'assignment',
    label: 'Assignment',
  })
);

router.get('/assignments/:id/submissions', requireAuth, async (req, res, next) => {
  try {
    const assignmentId = getIdParam(req, res);
    if (!assignmentId) return;

    const supabase = ensureConfigured();
    const { data: assignment, error: asgnErr } = await supabase
      .from('assignments')
      .select(ASSIGNMENT_COLUMNS)
      .eq('id', assignmentId)
      .maybeSingle();
    if (asgnErr) throw mapDbError(asgnErr, 'Failed to load assignment.', 'assignment');
    if (!assignment) return res.status(404).json({ message: 'Assignment not found.' });

    let query = supabase
      .from('assignment_submissions')
      .select(SUBMISSION_COLUMNS)
      .eq('assignment_id', assignmentId)
      .order('updated_at', { ascending: false });

    if (!isStaffUser(req.user)) {
      const ownIds = await resolveOwnStudentIds(req.user);
      if (ownIds.length === 0) return res.status(200).json({ assignment, submissions: [] });
      query = query.in('student_id', ownIds);
    }

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch submissions.', 'submission');
    return res.status(200).json({ assignment, submissions: data || [] });
  } catch (err) {
    return next(err);
  }
});

// Staff grades or records a student's submission.
router.post('/assignments/:id/submissions', requireAuth, requireStaff, async (req, res, next) => {
  try {
    const assignmentId = getIdParam(req, res);
    if (!assignmentId) return;
    if (!isPlainObject(req.body)) {
      return sendValidationError(res, { body: 'Request body must be a JSON object.' });
    }

    const supabase = ensureConfigured();
    const { data: assignment, error: asgnErr } = await supabase
      .from('assignments')
      .select(ASSIGNMENT_COLUMNS)
      .eq('id', assignmentId)
      .maybeSingle();
    if (asgnErr) throw mapDbError(asgnErr, 'Failed to load assignment.', 'assignment');
    if (!assignment) return res.status(404).json({ message: 'Assignment not found.' });

    const errors = {};
    const studentId = parseOptionalPositiveInt(req.body.student_id);
    if (!studentId.ok || !studentId.value) errors.student_id = 'Student ID must be a positive integer.';

    const marksObtained = readBoundedNumber(req.body.marks_obtained, {
      required: false,
      min: 0,
      max: Number(assignment.max_marks),
      label: `Marks obtained (0-${assignment.max_marks})`,
    });
    if (!marksObtained.ok) errors.marks_obtained = marksObtained.error;

    let status = typeof req.body.status === 'string' ? req.body.status.trim().toLowerCase() : '';
    if (!status) {
      status = marksObtained.value !== null ? 'graded' : 'submitted';
    } else if (!SUBMISSION_STATUSES.includes(status)) {
      errors.status = `Status must be one of: ${SUBMISSION_STATUSES.join(', ')}.`;
    }

    const feedback = readTrimmedString(req.body.feedback, { max: 1000, label: 'Feedback' });
    if (!feedback.ok) errors.feedback = feedback.error;

    const note = readTrimmedString(req.body.submission_note, { max: 2000, label: 'Submission note' });
    if (!note.ok) errors.submission_note = note.error;

    if (Object.keys(errors).length > 0) return sendValidationError(res, errors);

    const payload = {
      assignment_id: assignmentId,
      student_id: studentId.value,
      status,
      marks_obtained: marksObtained.value,
      feedback: feedback.value,
      graded_by: req.user.id,
    };
    if (Object.prototype.hasOwnProperty.call(req.body, 'submission_note')) {
      payload.submission_note = note.value;
    }
    if (status === 'submitted' || status === 'late') {
      payload.submitted_at = new Date().toISOString();
    }

    const { data: saved, error: upsertErr } = await supabase
      .from('assignment_submissions')
      .upsert(payload, { onConflict: 'assignment_id,student_id' })
      .select(SUBMISSION_COLUMNS)
      .single();
    if (upsertErr) throw mapDbError(upsertErr, 'Failed to save submission.', 'submission');

    await logAuditEvent({
      user: req.user,
      action: 'assignment_submission.grade',
      entityType: 'assignment_submission',
      entityId: saved.id,
      summary: `Recorded submission for student #${saved.student_id} on assignment #${assignmentId} (${saved.status}).`,
      changes: { status: saved.status, marks_obtained: saved.marks_obtained },
    });

    return res.status(200).json({ message: 'Submission saved successfully.', submission: saved });
  } catch (err) {
    return next(err);
  }
});

// Student submits a note on their own pending assignment; auto-flags 'late' if past due_date.
router.post('/assignments/:id/submit', requireAuth, async (req, res, next) => {
  try {
    const assignmentId = getIdParam(req, res);
    if (!assignmentId) return;
    if (!isPlainObject(req.body)) {
      return sendValidationError(res, { body: 'Request body must be a JSON object.' });
    }

    const note = readTrimmedString(req.body.submission_note, {
      required: true,
      min: 1,
      max: 2000,
      label: 'Submission note',
    });
    if (!note.ok) return sendValidationError(res, { submission_note: note.error });

    const ownStudents = await getStudentsForUser(req.user, { includeArchived: false });
    if (ownStudents.length === 0) {
      return res.status(403).json({ message: 'No active student record is linked to your account.' });
    }

    let targetStudent = ownStudents[0];
    if (req.body.student_id !== undefined && req.body.student_id !== null && req.body.student_id !== '') {
      const requestedId = parseOptionalPositiveInt(req.body.student_id);
      if (!requestedId.ok || !requestedId.value) {
        return sendValidationError(res, { student_id: 'Student ID must be a positive integer.' });
      }
      const match = ownStudents.find((s) => s.id === requestedId.value);
      if (!match) {
        return res.status(403).json({ message: 'You can only submit your own assignment.' });
      }
      targetStudent = match;
    }

    const supabase = ensureConfigured();
    const { data: assignment, error: asgnErr } = await supabase
      .from('assignments')
      .select(ASSIGNMENT_COLUMNS)
      .eq('id', assignmentId)
      .maybeSingle();
    if (asgnErr) throw mapDbError(asgnErr, 'Failed to load assignment.', 'assignment');
    if (!assignment || assignment.archived) {
      return res.status(404).json({ message: 'Active assignment not found.' });
    }

    if (
      assignment.section_id !== null &&
      targetStudent.section_id !== null &&
      assignment.section_id !== targetStudent.section_id
    ) {
      return res.status(403).json({ message: 'This assignment is not assigned to your section.' });
    }

    const { data: existing, error: exErr } = await supabase
      .from('assignment_submissions')
      .select(SUBMISSION_COLUMNS)
      .eq('assignment_id', assignmentId)
      .eq('student_id', targetStudent.id)
      .maybeSingle();
    if (exErr) throw mapDbError(exErr, 'Failed to check existing submission.', 'submission');
    if (existing?.status === 'graded') {
      return res.status(409).json({
        message: 'This assignment has already been graded and cannot be resubmitted.',
      });
    }

    const nowMs = Date.now();
    const dueMs = new Date(assignment.due_date).getTime();
    const status = Number.isFinite(dueMs) && nowMs > dueMs ? 'late' : 'submitted';

    const { data: saved, error: upsertErr } = await supabase
      .from('assignment_submissions')
      .upsert(
        {
          assignment_id: assignmentId,
          student_id: targetStudent.id,
          status,
          submission_note: note.value,
          submitted_at: new Date(nowMs).toISOString(),
        },
        { onConflict: 'assignment_id,student_id' }
      )
      .select(SUBMISSION_COLUMNS)
      .single();
    if (upsertErr) throw mapDbError(upsertErr, 'Failed to submit assignment.', 'submission');

    return res.status(200).json({
      message: status === 'late' ? 'Assignment submitted (marked late).' : 'Assignment submitted successfully.',
      submission: saved,
    });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 11. TIMETABLE (WITH OVERLAP CONFLICT DETECTION)
// ============================================================================
const TIMETABLE_COLUMNS =
  'id, section_id, subject_id, faculty_id, day_of_week, start_time, end_time, room, created_at';

function validateTimetableBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const sectionId = parseOptionalPositiveInt(body.section_id);
  if (!sectionId.ok) errors.section_id = 'Section ID must be a positive integer or null.';
  else data.section_id = sectionId.value;

  const subjectId = parseOptionalPositiveInt(body.subject_id);
  if (!subjectId.ok || !subjectId.value) errors.subject_id = 'Subject ID must be a positive integer.';
  else data.subject_id = subjectId.value;

  const facultyId = parseOptionalPositiveInt(body.faculty_id);
  if (!facultyId.ok) errors.faculty_id = 'Faculty ID must be a positive integer or null.';
  else data.faculty_id = facultyId.value;

  const dow = readBoundedNumber(body.day_of_week, {
    required: true,
    min: 1,
    max: 7,
    integer: true,
    label: 'Day of week (1-7)',
  });
  if (!dow.ok) errors.day_of_week = dow.error;
  else data.day_of_week = dow.value;

  const start = normalizeTime(body.start_time);
  if (!start.ok || !start.value) errors.start_time = 'Start time is required in HH:MM or HH:MM:SS format.';
  else data.start_time = start.value;

  const end = normalizeTime(body.end_time);
  if (!end.ok || !end.value) errors.end_time = 'End time is required in HH:MM or HH:MM:SS format.';
  else data.end_time = end.value;

  if (start.ok && end.ok && start.seconds !== null && end.seconds !== null && end.seconds <= start.seconds) {
    errors.end_time = 'End time must be after start time.';
  }

  const room = readTrimmedString(body.room, { max: 40, label: 'Room' });
  if (!room.ok) errors.room = room.error;
  else data.room = room.value;

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    data,
    startSeconds: start.seconds,
    endSeconds: end.seconds,
  };
}

// Detects overlapping section, faculty, or room bookings on the same day_of_week.
async function findTimetableConflicts(supabase, candidate, startSeconds, endSeconds, excludeId = null) {
  let query = supabase
    .from('timetable_entries')
    .select(TIMETABLE_COLUMNS)
    .eq('day_of_week', candidate.day_of_week);
  if (excludeId) query = query.neq('id', excludeId);

  const { data: sameDay, error } = await query;
  if (error) throw mapDbError(error, 'Failed to check timetable conflicts.', 'timetable entry');

  const candidateRoom = candidate.room ? candidate.room.trim().toLowerCase() : '';
  const conflicts = [];

  for (const row of sameDay || []) {
    const existingStart = normalizeTime(row.start_time);
    const existingEnd = normalizeTime(row.end_time);
    if (existingStart.seconds === null || existingEnd.seconds === null) continue;

    // Two intervals [a, b) and [c, d) overlap iff a < d && c < b.
    const overlaps = startSeconds < existingEnd.seconds && existingStart.seconds < endSeconds;
    if (!overlaps) continue;

    const reasons = [];
    if (candidate.section_id && row.section_id && candidate.section_id === row.section_id) {
      reasons.push('section');
    }
    if (candidate.faculty_id && row.faculty_id && candidate.faculty_id === row.faculty_id) {
      reasons.push('faculty');
    }
    const rowRoom = row.room ? row.room.trim().toLowerCase() : '';
    if (candidateRoom && rowRoom && candidateRoom === rowRoom) {
      reasons.push('room');
    }

    if (reasons.length > 0) {
      conflicts.push({
        conflictingEntryId: row.id,
        conflictTypes: reasons,
        day_of_week: row.day_of_week,
        start_time: row.start_time,
        end_time: row.end_time,
        section_id: row.section_id,
        faculty_id: row.faculty_id,
        subject_id: row.subject_id,
        room: row.room,
      });
    }
  }

  return conflicts;
}

router.get('/timetable', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase
      .from('timetable_entries')
      .select(TIMETABLE_COLUMNS)
      .order('day_of_week', { ascending: true })
      .order('start_time', { ascending: true });

    const sectionId = parseQueryPositiveId(req.query.section_id);
    if (sectionId) query = query.eq('section_id', sectionId);
    const subjectId = parseQueryPositiveId(req.query.subject_id);
    if (subjectId) query = query.eq('subject_id', subjectId);
    const facultyId = parseQueryPositiveId(req.query.faculty_id);
    if (facultyId) query = query.eq('faculty_id', facultyId);
    const dow = parseQueryPositiveId(req.query.day_of_week);
    if (dow && dow <= 7) query = query.eq('day_of_week', dow);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch timetable.', 'timetable entry');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/timetable', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const v = validateTimetableBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const conflicts = await findTimetableConflicts(supabase, v.data, v.startSeconds, v.endSeconds);
    if (conflicts.length > 0) {
      return res.status(409).json({
        message: 'Timetable conflict detected.',
        conflicts,
      });
    }

    const { data, error } = await supabase
      .from('timetable_entries')
      .insert(v.data)
      .select(TIMETABLE_COLUMNS)
      .single();
    if (error) throw mapDbError(error, 'Failed to create timetable entry.', 'timetable entry');

    await logAuditEvent({
      user: req.user,
      action: 'timetable.create',
      entityType: 'timetable_entry',
      entityId: data.id,
      summary: `Created timetable slot day ${data.day_of_week} (${data.start_time}-${data.end_time}).`,
    });
    return res.status(201).json({ message: 'Timetable entry created successfully.', entry: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/timetable/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateTimetableBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data: existing, error: findErr } = await supabase
      .from('timetable_entries')
      .select('id')
      .eq('id', id)
      .maybeSingle();
    if (findErr) throw mapDbError(findErr, 'Failed to load timetable entry.', 'timetable entry');
    if (!existing) return res.status(404).json({ message: 'Timetable entry not found.' });

    const conflicts = await findTimetableConflicts(supabase, v.data, v.startSeconds, v.endSeconds, id);
    if (conflicts.length > 0) {
      return res.status(409).json({
        message: 'Timetable conflict detected.',
        conflicts,
      });
    }

    const { data, error } = await supabase
      .from('timetable_entries')
      .update(v.data)
      .eq('id', id)
      .select(TIMETABLE_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update timetable entry.', 'timetable entry');

    await logAuditEvent({
      user: req.user,
      action: 'timetable.update',
      entityType: 'timetable_entry',
      entityId: data.id,
      summary: `Updated timetable slot #${data.id}.`,
    });
    return res.status(200).json({ message: 'Timetable entry updated successfully.', entry: data });
  } catch (err) {
    return next(err);
  }
});

router.delete('/timetable/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('timetable_entries')
      .delete()
      .eq('id', id)
      .select(TIMETABLE_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to delete timetable entry.', 'timetable entry');
    if (!data) return res.status(404).json({ message: 'Timetable entry not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'timetable.delete',
      entityType: 'timetable_entry',
      entityId: data.id,
      summary: `Deleted timetable slot #${data.id}.`,
    });
    return res.status(200).json({ message: 'Timetable entry deleted successfully.', entry: data });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// 12. ACADEMIC EVENTS
// ============================================================================
const EVENT_COLUMNS =
  'id, title, event_type, start_date, end_date, department_id, description, created_by, created_at';

function validateEventBody(body) {
  if (!isPlainObject(body)) return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  const errors = {};
  const data = {};

  const title = readTrimmedString(body.title, { required: true, min: 2, max: 160, label: 'Title' });
  if (!title.ok) errors.title = title.error;
  else data.title = title.value;

  const eventType = typeof body.event_type === 'string' ? body.event_type.trim().toLowerCase() : '';
  if (!EVENT_TYPES.includes(eventType)) {
    errors.event_type = `Event type must be one of: ${EVENT_TYPES.join(', ')}.`;
  } else {
    data.event_type = eventType;
  }

  const startDate = parseTimestamp(body.start_date);
  if (!startDate) errors.start_date = 'Start date must be a valid ISO date/time.';
  else data.start_date = startDate;

  if (body.end_date === undefined || body.end_date === null || body.end_date === '') {
    data.end_date = null;
  } else {
    const endDate = parseTimestamp(body.end_date);
    if (!endDate) {
      errors.end_date = 'End date must be a valid ISO date/time.';
    } else if (startDate && Date.parse(endDate) < Date.parse(startDate)) {
      errors.end_date = 'End date must be on or after start date.';
    } else {
      data.end_date = endDate;
    }
  }

  const deptId = parseOptionalPositiveInt(body.department_id);
  if (!deptId.ok) errors.department_id = 'Department ID must be a positive integer or null.';
  else data.department_id = deptId.value;

  const desc = readTrimmedString(body.description, { max: 1000, label: 'Description' });
  if (!desc.ok) errors.description = desc.error;
  else data.description = desc.value;

  return { ok: Object.keys(errors).length === 0, errors, data };
}

router.get('/events', requireAuth, async (req, res, next) => {
  try {
    const supabase = ensureConfigured();
    let query = supabase.from('academic_events').select(EVENT_COLUMNS).order('start_date', { ascending: true });

    const eventType =
      typeof req.query.event_type === 'string' ? req.query.event_type.trim().toLowerCase() : '';
    if (EVENT_TYPES.includes(eventType)) query = query.eq('event_type', eventType);
    const deptId = parseQueryPositiveId(req.query.department_id);
    if (deptId) query = query.eq('department_id', deptId);
    const fromTs = parseTimestamp(req.query.from);
    if (fromTs) query = query.gte('start_date', fromTs);
    const toTs = parseTimestamp(req.query.to);
    if (toTs) query = query.lte('start_date', toTs);

    const { data, error } = await query;
    if (error) throw mapDbError(error, 'Failed to fetch academic events.', 'event');
    return res.status(200).json(data || []);
  } catch (err) {
    return next(err);
  }
});

router.post('/events', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const v = validateEventBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('academic_events')
      .insert({ ...v.data, created_by: req.user.id })
      .select(EVENT_COLUMNS)
      .single();
    if (error) throw mapDbError(error, 'Failed to create event.', 'event');

    await logAuditEvent({
      user: req.user,
      action: 'event.create',
      entityType: 'academic_event',
      entityId: data.id,
      summary: `Created academic event "${data.title}" (${data.event_type}).`,
    });
    return res.status(201).json({ message: 'Event created successfully.', event: data });
  } catch (err) {
    return next(err);
  }
});

router.put('/events/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const v = validateEventBody(req.body);
    if (!v.ok) return sendValidationError(res, v.errors);

    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('academic_events')
      .update(v.data)
      .eq('id', id)
      .select(EVENT_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to update event.', 'event');
    if (!data) return res.status(404).json({ message: 'Event not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'event.update',
      entityType: 'academic_event',
      entityId: data.id,
      summary: `Updated academic event "${data.title}".`,
    });
    return res.status(200).json({ message: 'Event updated successfully.', event: data });
  } catch (err) {
    return next(err);
  }
});

router.delete('/events/:id', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = getIdParam(req, res);
    if (!id) return;
    const supabase = ensureConfigured();
    const { data, error } = await supabase
      .from('academic_events')
      .delete()
      .eq('id', id)
      .select(EVENT_COLUMNS)
      .maybeSingle();
    if (error) throw mapDbError(error, 'Failed to delete event.', 'event');
    if (!data) return res.status(404).json({ message: 'Event not found.' });

    await logAuditEvent({
      user: req.user,
      action: 'event.delete',
      entityType: 'academic_event',
      entityId: data.id,
      summary: `Deleted academic event "${data.title}".`,
    });
    return res.status(200).json({ message: 'Event deleted successfully.', event: data });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
