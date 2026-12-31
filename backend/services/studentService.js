const { getSupabaseClient, isSupabaseConfigured } = require('../config/supabase');
const {
  calculateAttendanceSummary,
  computeGrade,
  calculateGpa,
  roundMoney,
  logAuditEvent,
  createHttpError,
  DEFAULT_ATTENDANCE_SETTINGS,
  DEFAULT_GRADING_SCALE,
} = require('../utils/sisHelpers');
const { validateStudentFields } = require('../middleware/validateStudent');

// Explicit column list avoids SELECT * and documents the API's exact response shape.
// `user_id` is included so ownership checks can match a student row to its signed-in account.
const STUDENT_COLUMNS =
  'id, name, email, department, phone, username, city, user_id, register_number, department_id, course_id, section_id, academic_year_id, semester_number, enrollment_date, status, archived_at, created_at, updated_at';

const EXTENDED_OPTIONAL_KEYS = [
  'register_number',
  'department_id',
  'course_id',
  'section_id',
  'academic_year_id',
  'semester_number',
  'enrollment_date',
  'status',
];

const ALLOWED_SORT_COLUMNS = Object.freeze({
  id: 'id',
  name: 'name',
  email: 'email',
  department: 'department',
  city: 'city',
  register_number: 'register_number',
  semester_number: 'semester_number',
  enrollment_date: 'enrollment_date',
  status: 'status',
  created_at: 'created_at',
  updated_at: 'updated_at',
});

const UNAVAILABLE_CODES = new Set([
  'PGRST002',
  '57P03',
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ECONNRESET',
]);

// Detects network or temporary upstream outages without exposing raw error details.
function isUnavailableError(error) {
  const messageLower = typeof error?.message === 'string' ? error.message.toLowerCase() : '';
  return (
    UNAVAILABLE_CODES.has(error?.code) ||
    UNAVAILABLE_CODES.has(error?.cause?.code) ||
    messageLower.includes('fetch failed') ||
    messageLower.includes('econnrefused') ||
    messageLower.includes('enotfound') ||
    messageLower.includes('etimedout')
  );
}

// Translates PostgreSQL / Supabase errors into safe client-facing HTTP errors.
// Raw database errors and stack traces are never exposed to API callers.
function mapSupabaseError(error, fallbackMessage) {
  if (error?.code === '23505') {
    const detail = `${error?.message || ''} ${error?.details || ''}`.toLowerCase();
    if (detail.includes('register_number')) {
      const msg = 'A student with this register number already exists.';
      return createHttpError(409, msg, { register_number: msg });
    }
    const duplicateMessage = 'A student with this email already exists.';
    return createHttpError(409, duplicateMessage, { email: duplicateMessage });
  }

  if (error?.code === '23503') {
    return createHttpError(
      400,
      'Referenced department, course, section, or academic year does not exist.'
    );
  }

  if (error?.code === '23514' || error?.code === '22P02') {
    return createHttpError(400, 'Invalid student data.');
  }

  if (isUnavailableError(error)) {
    return createHttpError(503, 'Database is temporarily unavailable. Please try again.');
  }

  return createHttpError(500, fallbackMessage);
}

// Guards every database operation when backend/.env is missing Supabase credentials.
function ensureConfigured() {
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

// Whitelists writable columns again at the service boundary as defense-in-depth.
// Sensitive ownership/role fields (like user_id or role) are never accepted from client payloads.
// Extended optional fields are copied only when explicitly supplied so legacy PUT calls preserve them.
function toStudentPayload(data) {
  const payload = {
    name: data.name,
    email: data.email,
    department: data.department,
    phone: data.phone,
    username: data.username,
    city: data.city,
  };

  for (const key of EXTENDED_OPTIONAL_KEYS) {
    if (Object.prototype.hasOwnProperty.call(data, key) && data[key] !== undefined) {
      payload[key] = data[key];
    }
  }

  return payload;
}

// Escapes SQL LIKE wildcards so an exact email lookup treats %, _, and \ as literal characters.
function escapeLikePattern(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

function isStaffUser(user) {
  return user?.role === 'admin' || user?.role === 'faculty';
}

// Determines whether a student record belongs to the authenticated user by user_id or email.
function isStudentOwnedByUser(student, user) {
  if (!student || !user) {
    return false;
  }

  if (student.user_id && user.id && student.user_id === user.id) {
    return true;
  }

  const studentEmail = typeof student.email === 'string' ? student.email.trim().toLowerCase() : '';
  const userEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  return Boolean(studentEmail && userEmail && studentEmail === userEmail);
}

function applyStudentFiltersToQuery(query, filters = {}) {
  let nextQuery = query;

  if (filters.status) {
    nextQuery = nextQuery.eq('status', filters.status);
  } else if (!filters.includeArchived) {
    nextQuery = nextQuery.neq('status', 'archived');
  }

  if (filters.departmentId) {
    nextQuery = nextQuery.eq('department_id', filters.departmentId);
  }
  if (filters.courseId) {
    nextQuery = nextQuery.eq('course_id', filters.courseId);
  }
  if (filters.sectionId) {
    nextQuery = nextQuery.eq('section_id', filters.sectionId);
  }
  if (filters.semesterNumber) {
    nextQuery = nextQuery.eq('semester_number', filters.semesterNumber);
  }

  return nextQuery;
}

function matchesSearchTerm(row, searchLower) {
  if (!searchLower) {
    return true;
  }
  const fields = [
    row.name,
    row.email,
    row.register_number,
    row.department,
    row.city,
    row.username,
    row.phone,
  ];
  return fields.some((value) => typeof value === 'string' && value.toLowerCase().includes(searchLower));
}

function compareStudentRows(a, b, sortColumn, ascending) {
  const valA = a[sortColumn];
  const valB = b[sortColumn];
  let result = 0;

  if (valA === valB) {
    result = 0;
  } else if (valA === null || valA === undefined || valA === '') {
    result = 1;
  } else if (valB === null || valB === undefined || valB === '') {
    result = -1;
  } else if (typeof valA === 'number' && typeof valB === 'number') {
    result = valA - valB;
  } else {
    result = String(valA).localeCompare(String(valB), undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  }

  if (result === 0) {
    result = a.id - b.id;
  }

  return ascending ? result : -result;
}

async function getAllStudents(filters = {}) {
  const supabase = ensureConfigured();
  const sortColumn = ALLOWED_SORT_COLUMNS[filters.sort] || 'id';
  const ascending = filters.order !== 'desc';

  let query = supabase.from('students').select(STUDENT_COLUMNS);
  query = applyStudentFiltersToQuery(query, filters);
  query = query.order(sortColumn, { ascending });
  if (sortColumn !== 'id') {
    query = query.order('id', { ascending: true });
  }

  const { data, error } = await query;
  if (error) {
    throw mapSupabaseError(error, 'Failed to fetch students.');
  }

  return data || [];
}

// Returns all students for staff (admin/faculty), or only matching owned records for students.
// Uses two separate parameterized queries instead of string-interpolated .or(...) filters
// to prevent PostgREST filter injection, then deduplicates and re-verifies ownership in JS.
async function getStudentsForUser(user, filters = {}) {
  if (isStaffUser(user)) {
    return getAllStudents(filters);
  }

  const supabase = ensureConfigured();
  const queries = [];

  if (user?.id) {
    let q = supabase.from('students').select(STUDENT_COLUMNS).eq('user_id', user.id);
    q = applyStudentFiltersToQuery(q, filters).order('id', { ascending: true });
    queries.push(q);
  }

  const normalizedEmail = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (normalizedEmail) {
    let q = supabase
      .from('students')
      .select(STUDENT_COLUMNS)
      .ilike('email', escapeLikePattern(normalizedEmail));
    q = applyStudentFiltersToQuery(q, filters).order('id', { ascending: true });
    queries.push(q);
  }

  if (queries.length === 0) {
    return [];
  }

  const results = await Promise.all(queries);
  const byId = new Map();

  for (const { data, error } of results) {
    if (error) {
      throw mapSupabaseError(error, 'Failed to fetch students.');
    }

    for (const row of data || []) {
      if (isStudentOwnedByUser(row, user)) {
        byId.set(row.id, row);
      }
    }
  }

  const sortColumn = ALLOWED_SORT_COLUMNS[filters.sort] || 'id';
  const ascending = filters.order !== 'desc';
  return Array.from(byId.values()).sort((a, b) => compareStudentRows(a, b, sortColumn, ascending));
}

// Filters, searches, sorts, and optionally paginates students in a role-scoped way.
// Search runs in JavaScript across whitelisted fields to avoid unsafe PostgREST .or() strings.
async function queryStudentsForUser(user, options = {}) {
  const sortColumn = ALLOWED_SORT_COLUMNS[options.sort] || 'id';
  const ascending = options.order !== 'desc';

  const rows = await getStudentsForUser(user, {
    status: options.status || null,
    includeArchived: Boolean(options.includeArchived),
    departmentId: options.departmentId || null,
    courseId: options.courseId || null,
    sectionId: options.sectionId || null,
    semesterNumber: options.semesterNumber || null,
    sort: sortColumn,
    order: ascending ? 'asc' : 'desc',
  });

  const searchLower =
    typeof options.search === 'string' ? options.search.trim().toLowerCase() : '';
  const filtered = searchLower ? rows.filter((row) => matchesSearchTerm(row, searchLower)) : rows;

  const total = filtered.length;
  if (!options.paginated) {
    return {
      students: filtered,
      total,
      page: 1,
      limit: total || 1,
      totalPages: total === 0 ? 0 : 1,
    };
  }

  const limit = Math.min(Math.max(Number(options.limit) || 20, 1), 200);
  const page = Math.max(Number(options.page) || 1, 1);
  const start = (page - 1) * limit;
  const students = filtered.slice(start, start + limit);

  return {
    students,
    total,
    page,
    limit,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
  };
}

async function getStudentById(id) {
  const supabase = ensureConfigured();
  const { data, error } = await supabase
    .from('students')
    .select(STUDENT_COLUMNS)
    .eq('id', id)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, 'Failed to fetch student.');
  }

  return data || null;
}

async function createStudent(data) {
  const supabase = ensureConfigured();
  const { data: created, error } = await supabase
    .from('students')
    .insert(toStudentPayload(data))
    .select(STUDENT_COLUMNS)
    .single();

  if (error) {
    throw mapSupabaseError(error, 'Failed to create student.');
  }

  return created;
}

async function updateStudent(id, data) {
  const supabase = ensureConfigured();
  // Only writable fields are updated; id and created_at stay intact and DB trigger refreshes updated_at.
  const { data: updated, error } = await supabase
    .from('students')
    .update(toStudentPayload(data))
    .eq('id', id)
    .select(STUDENT_COLUMNS)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, 'Failed to update student.');
  }

  return updated || null;
}

async function archiveStudent(id) {
  const supabase = ensureConfigured();
  const { data: updated, error } = await supabase
    .from('students')
    .update({ status: 'archived', archived_at: new Date().toISOString() })
    .eq('id', id)
    .select(STUDENT_COLUMNS)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, 'Failed to archive student.');
  }

  return updated || null;
}

async function restoreStudent(id) {
  const supabase = ensureConfigured();
  const { data: updated, error } = await supabase
    .from('students')
    .update({ status: 'active', archived_at: null })
    .eq('id', id)
    .select(STUDENT_COLUMNS)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, 'Failed to restore student.');
  }

  return updated || null;
}

async function deleteStudent(id) {
  const supabase = ensureConfigured();
  const { data: deleted, error } = await supabase
    .from('students')
    .delete()
    .eq('id', id)
    .select(STUDENT_COLUMNS)
    .maybeSingle();

  if (error) {
    throw mapSupabaseError(error, 'Failed to delete student.');
  }

  return deleted || null;
}

// Validates each row, skips duplicate emails/register numbers (existing DB rows and in-batch dupes),
// inserts valid rows individually so partial errors never roll back good rows, and logs one audit event.
async function bulkImportStudents(rows, actor) {
  const supabase = ensureConfigured();

  // Fetch existing email and register_number keys once for fast case-insensitive dedupe.
  const { data: existingRows, error: existingError } = await supabase
    .from('students')
    .select('email, register_number');

  if (existingError) {
    throw mapSupabaseError(existingError, 'Failed to inspect existing students.');
  }

  const seenEmails = new Set();
  const seenRegs = new Set();

  for (const row of existingRows || []) {
    if (typeof row.email === 'string' && row.email.trim()) {
      seenEmails.add(row.email.trim().toLowerCase());
    }
    if (typeof row.register_number === 'string' && row.register_number.trim()) {
      seenRegs.add(row.register_number.trim().toUpperCase());
    }
  }

  const created = [];
  const skipped = [];
  const errors = [];

  for (let index = 0; index < rows.length; index += 1) {
    const rowNumber = index + 1;
    const rawRow = rows[index];
    const validation = validateStudentFields(rawRow);

    if (!validation.valid) {
      errors.push({
        row: rowNumber,
        email: typeof rawRow?.email === 'string' ? rawRow.email.trim() : null,
        message: validation.message,
        errors: validation.errors,
      });
      continue;
    }

    const payload = toStudentPayload(validation.data);
    const emailKey = payload.email.toLowerCase();
    const regKey =
      typeof payload.register_number === 'string' && payload.register_number.trim()
        ? payload.register_number.trim().toUpperCase()
        : null;

    if (seenEmails.has(emailKey)) {
      skipped.push({
        row: rowNumber,
        email: payload.email,
        reason: 'Duplicate email already exists.',
      });
      continue;
    }

    if (regKey && seenRegs.has(regKey)) {
      skipped.push({
        row: rowNumber,
        email: payload.email,
        register_number: payload.register_number,
        reason: 'Duplicate register number already exists.',
      });
      continue;
    }

    const { data: inserted, error: insertError } = await supabase
      .from('students')
      .insert(payload)
      .select(STUDENT_COLUMNS)
      .single();

    if (insertError) {
      if (insertError.code === '23505') {
        skipped.push({
          row: rowNumber,
          email: payload.email,
          reason: 'Duplicate email or register number already exists.',
        });
      } else {
        const mapped = mapSupabaseError(insertError, 'Failed to import student row.');
        errors.push({
          row: rowNumber,
          email: payload.email,
          message: mapped.message,
        });
      }
      continue;
    }

    seenEmails.add(emailKey);
    if (regKey) {
      seenRegs.add(regKey);
    }
    created.push(inserted);
  }

  await logAuditEvent({
    user: actor,
    action: 'student.bulk_import',
    entityType: 'student',
    summary: `Bulk import completed: ${created.length} created, ${skipped.length} skipped, ${errors.length} failed.`,
    changes: {
      createdCount: created.length,
      skippedCount: skipped.length,
      errorCount: errors.length,
    },
  });

  return { created, skipped, errors };
}

async function readAppSettings(supabase, keys) {
  const { data } = await supabase.from('app_settings').select('key, value').in('key', keys);
  const map = new Map();
  for (const row of data || []) {
    map.set(row.key, row.value);
  }
  return map;
}

// Builds a rich, role-scoped profile summary for GET /students/:id/profile.
// Never invents GPA/CGPA (returns null when ungraded).
// Fee summary and document metadata are scoped to admin or the owning student (hidden from faculty).
// Audit activity is admin-only.
async function getStudentProfileSummary(student, user) {
  const supabase = ensureConfigured();
  const isAdmin = user?.role === 'admin';
  const canViewPrivateRecords = isAdmin || isStudentOwnedByUser(student, user);

  const [
    deptRes,
    courseRes,
    sectionRes,
    settingsMap,
    attRecordsRes,
    marksRes,
    assignmentsRes,
    submissionsRes,
    feesRes,
    docsRes,
    activityRes,
  ] = await Promise.all([
    student.department_id
      ? supabase
          .from('departments')
          .select('id, code, name, head_name')
          .eq('id', student.department_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    student.course_id
      ? supabase
          .from('courses')
          .select('id, code, name, department_id, duration_years, total_semesters')
          .eq('id', student.course_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    student.section_id
      ? supabase
          .from('class_sections')
          .select('id, course_id, semester_id, name, room, capacity')
          .eq('id', student.section_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    readAppSettings(supabase, ['low_attendance_threshold', 'grading_scale']),
    supabase
      .from('attendance_records')
      .select('id, session_id, status, remarks, updated_at')
      .eq('student_id', student.id)
      .order('updated_at', { ascending: false }),
    supabase
      .from('marks')
      .select('id, assessment_id, obtained_marks, remarks, updated_at')
      .eq('student_id', student.id),
    student.section_id
      ? supabase
          .from('assignments')
          .select('id, subject_id, section_id, title, description, due_date, max_marks, archived')
          .eq('archived', false)
          .order('due_date', { ascending: true })
      : supabase
          .from('assignments')
          .select('id, subject_id, section_id, title, description, due_date, max_marks, archived')
          .eq('archived', false)
          .is('section_id', null)
          .order('due_date', { ascending: true }),
    supabase
      .from('assignment_submissions')
      .select(
        'id, assignment_id, status, submission_note, submitted_at, marks_obtained, feedback, updated_at'
      )
      .eq('student_id', student.id),
    canViewPrivateRecords
      ? supabase
          .from('fee_records')
          .select('id, category, description, amount_due, due_date, academic_year_id')
          .eq('student_id', student.id)
          .order('due_date', { ascending: true })
      : Promise.resolve({ data: null, error: null }),
    canViewPrivateRecords
      ? supabase
          .from('student_documents')
          .select('id, category, filename, mime_type, file_size, created_at')
          .eq('student_id', student.id)
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
    isAdmin
      ? supabase
          .from('audit_logs')
          .select('id, actor_email, actor_role, action, summary, changes, created_at')
          .eq('entity_type', 'student')
          .eq('entity_id', String(student.id))
          .order('created_at', { ascending: false })
          .limit(25)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (deptRes.error) throw mapSupabaseError(deptRes.error, 'Failed to load department.');
  if (courseRes.error) throw mapSupabaseError(courseRes.error, 'Failed to load course.');
  if (sectionRes.error) throw mapSupabaseError(sectionRes.error, 'Failed to load section.');
  if (attRecordsRes.error) throw mapSupabaseError(attRecordsRes.error, 'Failed to load attendance.');
  if (marksRes.error) throw mapSupabaseError(marksRes.error, 'Failed to load marks.');
  if (assignmentsRes.error) throw mapSupabaseError(assignmentsRes.error, 'Failed to load assignments.');
  if (submissionsRes.error) throw mapSupabaseError(submissionsRes.error, 'Failed to load submissions.');
  if (feesRes.error) throw mapSupabaseError(feesRes.error, 'Failed to load fee summary.');
  if (docsRes.error) throw mapSupabaseError(docsRes.error, 'Failed to load documents.');
  if (activityRes.error) throw mapSupabaseError(activityRes.error, 'Failed to load activity.');

  const attendanceSettings = {
    ...DEFAULT_ATTENDANCE_SETTINGS,
    ...(settingsMap.get('low_attendance_threshold') || {}),
  };
  const gradingScale = {
    ...DEFAULT_GRADING_SCALE,
    ...(settingsMap.get('grading_scale') || {}),
  };

  // Load referenced sessions & assessments cleanly in parallel
  const attRecords = attRecordsRes.data || [];
  const sessionIds = [...new Set(attRecords.map((r) => r.session_id))];
  const markRows = marksRes.data || [];
  const assessmentIds = [...new Set(markRows.map((m) => m.assessment_id))];

  const [sessionsRes, assessmentsRes] = await Promise.all([
    sessionIds.length > 0
      ? supabase
          .from('attendance_sessions')
          .select('id, subject_id, session_date, start_time, end_time, topic')
          .in('id', sessionIds)
      : Promise.resolve({ data: [], error: null }),
    assessmentIds.length > 0
      ? supabase
          .from('assessments')
          .select('id, subject_id, title, exam_type, max_marks, weightage, assessment_date, semester_number')
          .in('id', assessmentIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (sessionsRes.error) throw mapSupabaseError(sessionsRes.error, 'Failed to load attendance sessions.');
  if (assessmentsRes.error) throw mapSupabaseError(assessmentsRes.error, 'Failed to load assessments.');

  const sessionMap = new Map((sessionsRes.data || []).map((s) => [s.id, s]));
  const assessmentMap = new Map((assessmentsRes.data || []).map((a) => [a.id, a]));

  // Scope visible assignments to the student's section or global (section_id IS NULL)
  const rawAssignments = (assignmentsRes.data || []).filter(
    (a) => a.section_id === null || (student.section_id && a.section_id === student.section_id)
  );

  // Gather all referenced subject IDs in a single lookup
  const subjectIds = [
    ...new Set(
      [
        ...(sessionsRes.data || []).map((s) => s.subject_id),
        ...(assessmentsRes.data || []).map((a) => a.subject_id),
        ...rawAssignments.map((a) => a.subject_id),
      ].filter(Boolean)
    ),
  ];

  const subjectsRes =
    subjectIds.length > 0
      ? await supabase.from('subjects').select('id, code, name, credits, semester_number').in('id', subjectIds)
      : { data: [], error: null };
  if (subjectsRes.error) throw mapSupabaseError(subjectsRes.error, 'Failed to load subjects.');
  const subjectMap = new Map((subjectsRes.data || []).map((s) => [s.id, s]));

  // --- Attendance summary ---
  const attBySubject = new Map();
  const recentAttendance = [];
  for (const rec of attRecords) {
    const sess = sessionMap.get(rec.session_id);
    const subj = sess ? subjectMap.get(sess.subject_id) : null;
    if (subj) {
      if (!attBySubject.has(subj.id)) {
        attBySubject.set(subj.id, { subject: subj, records: [] });
      }
      attBySubject.get(subj.id).records.push(rec);
    }
    if (recentAttendance.length < 10) {
      recentAttendance.push({
        id: rec.id,
        session_id: rec.session_id,
        subject_code: subj?.code || null,
        subject_name: subj?.name || null,
        session_date: sess?.session_date || null,
        topic: sess?.topic || '',
        status: rec.status,
        remarks: rec.remarks,
      });
    }
  }

  const attendance = {
    overall: calculateAttendanceSummary(attRecords, attendanceSettings),
    bySubject: Array.from(attBySubject.values()).map(({ subject, records }) => ({
      subject_id: subject.id,
      subject_code: subject.code,
      subject_name: subject.name,
      ...calculateAttendanceSummary(records, attendanceSettings),
    })),
    recent: recentAttendance,
    settings: attendanceSettings,
  };

  // --- Marks, GPA & CGPA (never invents values when ungraded) ---
  const subjectTotals = new Map();
  const enrichedMarks = [];

  for (const m of markRows) {
    const assess = assessmentMap.get(m.assessment_id);
    if (!assess) continue;
    const subj = subjectMap.get(assess.subject_id) || null;
    const obtained = Number(m.obtained_marks);
    const maxMarks = Number(assess.max_marks);
    const pct = maxMarks > 0 ? Math.round((obtained / maxMarks) * 10000) / 100 : null;
    const g = computeGrade(pct, gradingScale);

    enrichedMarks.push({
      id: m.id,
      assessment_id: m.assessment_id,
      subject_id: assess.subject_id,
      subject_code: subj?.code || null,
      subject_name: subj?.name || null,
      semester_number: assess.semester_number,
      title: assess.title,
      exam_type: assess.exam_type,
      assessment_date: assess.assessment_date,
      obtained_marks: obtained,
      max_marks: maxMarks,
      percentage: pct,
      grade: g.grade,
      passed: g.passed,
      remarks: m.remarks,
    });

    if (subj) {
      if (!subjectTotals.has(subj.id)) {
        subjectTotals.set(subj.id, {
          subject_id: subj.id,
          semester_number: assess.semester_number || subj.semester_number,
          credits: Number(subj.credits),
          obtained: 0,
          max: 0,
        });
      }
      const bucket = subjectTotals.get(subj.id);
      bucket.obtained += obtained;
      bucket.max += maxMarks;
    }
  }

  const subjectGradeItems = Array.from(subjectTotals.values()).map((b) => ({
    ...b,
    percentage: b.max > 0 ? Math.round((b.obtained / b.max) * 10000) / 100 : null,
  }));

  const currentSemNumber = student.semester_number;
  const currentSemSubjects = currentSemNumber
    ? subjectGradeItems.filter((item) => item.semester_number === currentSemNumber)
    : subjectGradeItems;

  const gpa = calculateGpa(currentSemSubjects, gradingScale);
  const cgpa = calculateGpa(subjectGradeItems, gradingScale);

  // --- Assignments summary ---
  const submissionByAssignment = new Map(
    (submissionsRes.data || []).map((s) => [s.assignment_id, s])
  );
  const assignmentItems = rawAssignments.map((a) => {
    const subj = subjectMap.get(a.subject_id) || null;
    const sub = submissionByAssignment.get(a.id) || null;
    return {
      id: a.id,
      subject_id: a.subject_id,
      subject_code: subj?.code || null,
      subject_name: subj?.name || null,
      title: a.title,
      due_date: a.due_date,
      max_marks: Number(a.max_marks),
      submission: sub
        ? {
            id: sub.id,
            status: sub.status,
            submission_note: sub.submission_note,
            submitted_at: sub.submitted_at,
            marks_obtained: sub.marks_obtained !== null ? Number(sub.marks_obtained) : null,
            feedback: sub.feedback,
          }
        : null,
      status: sub ? sub.status : 'pending',
    };
  });

  const assignments = {
    items: assignmentItems,
    summary: {
      total: assignmentItems.length,
      pending: assignmentItems.filter((a) => a.status === 'pending').length,
      submitted: assignmentItems.filter((a) => a.status === 'submitted').length,
      late: assignmentItems.filter((a) => a.status === 'late').length,
      graded: assignmentItems.filter((a) => a.status === 'graded').length,
    },
  };

  // --- Fees (admin or owning student only; hidden from faculty) ---
  let fees = null;
  if (canViewPrivateRecords) {
    const feeRows = feesRes.data || [];
    const feeIds = feeRows.map((f) => f.id);
    const paymentsRes =
      feeIds.length > 0
        ? await supabase
            .from('payment_records')
            .select('id, fee_record_id, amount_paid, payment_date, payment_mode, reference_code')
            .in('fee_record_id', feeIds)
        : { data: [], error: null };
    if (paymentsRes.error) throw mapSupabaseError(paymentsRes.error, 'Failed to load payment records.');

    const paidByFeeId = new Map();
    for (const p of paymentsRes.data || []) {
      paidByFeeId.set(
        p.fee_record_id,
        roundMoney((paidByFeeId.get(p.fee_record_id) || 0) + Number(p.amount_paid))
      );
    }

    let totalDue = 0;
    let totalPaid = 0;
    const records = feeRows.map((f) => {
      const due = roundMoney(f.amount_due);
      const paid = roundMoney(paidByFeeId.get(f.id) || 0);
      const balance = roundMoney(due - paid);
      totalDue = roundMoney(totalDue + due);
      totalPaid = roundMoney(totalPaid + paid);
      return {
        ...f,
        amount_due: due,
        amount_paid: paid,
        balance,
        status: balance <= 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid',
      };
    });

    fees = {
      totalDue,
      totalPaid,
      balance: roundMoney(totalDue - totalPaid),
      records,
    };
  }

  return {
    student,
    department: deptRes.data || null,
    course: courseRes.data || null,
    section: sectionRes.data || null,
    attendance,
    marks: enrichedMarks,
    gpa,
    cgpa,
    gradingScale: {
      label: gradingScale.label,
      passMin: gradingScale.passMin,
      bands: gradingScale.bands,
    },
    assignments,
    fees,
    documents: canViewPrivateRecords ? docsRes.data || [] : [],
    activity: isAdmin ? activityRes.data || [] : [],
  };
}

module.exports = {
  STUDENT_COLUMNS,
  ensureConfigured,
  isStaffUser,
  escapeLikePattern,
  getAllStudents,
  getStudentsForUser,
  queryStudentsForUser,
  getStudentById,
  isStudentOwnedByUser,
  createStudent,
  updateStudent,
  archiveStudent,
  restoreStudent,
  deleteStudent,
  bulkImportStudents,
  getStudentProfileSummary,
  mapSupabaseError,
  isUnavailableError,
};
