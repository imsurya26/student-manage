// Validation middleware runs before controllers so handlers only receive trusted data.
// Server-side validation is mandatory because clients can bypass frontend checks.

const FIELD_LIMITS = {
  name: 100,
  email: 150,
  department: 100,
  phone: 40,
  username: 50,
  city: 100,
  register_number: 40,
};

const VALID_STUDENT_STATUSES = Object.freeze(['active', 'inactive', 'archived', 'graduated']);
const MAX_BULK_IMPORT_ROWS = 500;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Accepts only plain JSON objects, rejecting null, arrays, and special built-in instances.
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseOptionalPositiveInt(value) {
  if (value === null || value === '') {
    return { ok: true, value: null };
  }
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value > 0) {
      return { ok: true, value };
    }
    return { ok: false };
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return { ok: true, value: null };
    }
    if (POSITIVE_INTEGER_PATTERN.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed)) {
        return { ok: true, value: parsed };
      }
    }
  }
  return { ok: false };
}

// Express middleware for routes with an :id parameter (GET, PUT, DELETE /students/:id).
// Strictly parses req.params.id as a positive safe integer and attaches req.studentId.
function validateStudentId(req, res, next) {
  const rawId = req.params.id;
  if (typeof rawId !== 'string' || !POSITIVE_INTEGER_PATTERN.test(rawId)) {
    return res.status(400).json({
      message: 'Invalid student ID. ID must be a positive integer.',
    });
  }

  const parsed = Number(rawId);
  if (!Number.isSafeInteger(parsed)) {
    return res.status(400).json({
      message: 'Invalid student ID. ID must be a positive integer.',
    });
  }

  req.studentId = parsed;
  return next();
}

// Validates and whitelists a single student payload object.
// Reused by both HTTP body middleware (POST/PUT) and bulk CSV/JSON import.
// Extended SIS fields are only included in `data` when explicitly provided so legacy PUT
// requests that only send core fields never wipe out existing academic assignments.
function validateStudentFields(rawBody) {
  if (!isPlainObject(rawBody)) {
    return {
      valid: false,
      message: 'Request body must be a JSON object',
      errors: {},
      data: null,
    };
  }

  const errors = {};
  const cleaned = {};

  // Required: name
  if (typeof rawBody.name !== 'string') {
    errors.name = 'Name must be a non-empty string.';
  } else {
    const trimmedName = rawBody.name.trim();
    if (!trimmedName) {
      errors.name = 'Name is required.';
    } else if (trimmedName.length > FIELD_LIMITS.name) {
      errors.name = `Name must be at most ${FIELD_LIMITS.name} characters.`;
    } else {
      cleaned.name = trimmedName;
    }
  }

  // Required: email (format check only; uniqueness is guaranteed by PostgreSQL)
  if (typeof rawBody.email !== 'string') {
    errors.email = 'Email must be a valid email string.';
  } else {
    const trimmedEmail = rawBody.email.trim();
    if (!trimmedEmail) {
      errors.email = 'Email is required.';
    } else if (trimmedEmail.length > FIELD_LIMITS.email) {
      errors.email = `Email must be at most ${FIELD_LIMITS.email} characters.`;
    } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
      errors.email = 'Email format is invalid.';
    } else {
      cleaned.email = trimmedEmail;
    }
  }

  // Required: department
  if (typeof rawBody.department !== 'string') {
    errors.department = 'Department must be a non-empty string.';
  } else {
    const trimmedDepartment = rawBody.department.trim();
    if (!trimmedDepartment) {
      errors.department = 'Department is required.';
    } else if (trimmedDepartment.length > FIELD_LIMITS.department) {
      errors.department = `Department must be at most ${FIELD_LIMITS.department} characters.`;
    } else {
      cleaned.department = trimmedDepartment;
    }
  }

  // Optional legacy fields: phone, username, city (default to '' when omitted or null)
  const optionalTextFields = [
    { key: 'phone', label: 'Phone', maxLength: FIELD_LIMITS.phone },
    { key: 'username', label: 'Username', maxLength: FIELD_LIMITS.username },
    { key: 'city', label: 'City', maxLength: FIELD_LIMITS.city },
  ];

  for (const field of optionalTextFields) {
    const value = rawBody[field.key];
    if (value === undefined || value === null) {
      cleaned[field.key] = '';
    } else if (typeof value !== 'string') {
      errors[field.key] = `${field.label} must be a string.`;
    } else {
      const trimmedValue = value.trim();
      if (trimmedValue.length > field.maxLength) {
        errors[field.key] = `${field.label} must be at most ${field.maxLength} characters.`;
      } else {
        cleaned[field.key] = trimmedValue;
      }
    }
  }

  // Extended optional SIS field: register_number (blank stored as null for partial unique index)
  if (
    Object.prototype.hasOwnProperty.call(rawBody, 'register_number') &&
    rawBody.register_number !== undefined
  ) {
    const regVal = rawBody.register_number;
    if (regVal === null || regVal === '') {
      cleaned.register_number = null;
    } else if (typeof regVal !== 'string') {
      errors.register_number = 'Register number must be a string.';
    } else {
      const trimmedReg = regVal.trim();
      if (!trimmedReg) {
        cleaned.register_number = null;
      } else if (trimmedReg.length > FIELD_LIMITS.register_number) {
        errors.register_number = `Register number must be at most ${FIELD_LIMITS.register_number} characters.`;
      } else {
        cleaned.register_number = trimmedReg;
      }
    }
  }

  // Extended optional foreign-key IDs
  const fkFields = [
    { key: 'department_id', label: 'Department ID' },
    { key: 'course_id', label: 'Course ID' },
    { key: 'section_id', label: 'Section ID' },
    { key: 'academic_year_id', label: 'Academic year ID' },
  ];

  for (const fk of fkFields) {
    if (Object.prototype.hasOwnProperty.call(rawBody, fk.key) && rawBody[fk.key] !== undefined) {
      const parsed = parseOptionalPositiveInt(rawBody[fk.key]);
      if (!parsed.ok) {
        errors[fk.key] = `${fk.label} must be a positive integer or null.`;
      } else {
        cleaned[fk.key] = parsed.value;
      }
    }
  }

  // Extended optional integer: semester_number (1..12 or null)
  if (
    Object.prototype.hasOwnProperty.call(rawBody, 'semester_number') &&
    rawBody.semester_number !== undefined
  ) {
    const parsed = parseOptionalPositiveInt(rawBody.semester_number);
    if (!parsed.ok || (parsed.value !== null && parsed.value > 12)) {
      errors.semester_number = 'Semester number must be an integer between 1 and 12 or null.';
    } else {
      cleaned.semester_number = parsed.value;
    }
  }

  // Extended optional ISO date: enrollment_date (YYYY-MM-DD or null)
  if (
    Object.prototype.hasOwnProperty.call(rawBody, 'enrollment_date') &&
    rawBody.enrollment_date !== undefined
  ) {
    const val = rawBody.enrollment_date;
    if (val === null || val === '') {
      cleaned.enrollment_date = null;
    } else if (typeof val !== 'string' || !isValidIsoDate(val.trim())) {
      errors.enrollment_date = 'Enrollment date must be a valid YYYY-MM-DD date.';
    } else {
      cleaned.enrollment_date = val.trim();
    }
  }

  // Extended optional enum: status
  if (Object.prototype.hasOwnProperty.call(rawBody, 'status') && rawBody.status !== undefined) {
    const val = rawBody.status;
    if (typeof val !== 'string' || !VALID_STUDENT_STATUSES.includes(val.trim().toLowerCase())) {
      errors.status = `Status must be one of: ${VALID_STUDENT_STATUSES.join(', ')}.`;
    } else {
      cleaned.status = val.trim().toLowerCase();
    }
  }

  if (Object.keys(errors).length > 0) {
    return {
      valid: false,
      message: 'Validation failed',
      errors,
      data: null,
    };
  }

  return {
    valid: true,
    message: null,
    errors: {},
    data: cleaned,
  };
}

// Express middleware for POST /students and PUT /students/:id.
// Whitelists only allowed student fields from req.body (ignoring id, user_id, timestamps, extras).
function validateStudentBody(req, res, next) {
  const result = validateStudentFields(req.body);
  if (!result.valid) {
    return res.status(400).json({
      message: result.message,
      errors: result.errors,
    });
  }

  req.validatedStudent = result.data;
  return next();
}

// Express middleware for POST /students/bulk-import.
// Verifies req.body.rows is a bounded array before per-row validation in the service layer.
function validateBulkImportBody(req, res, next) {
  if (!isPlainObject(req.body) || !Array.isArray(req.body.rows)) {
    return res.status(400).json({
      message: 'Request body must include a rows array.',
      errors: { rows: 'rows must be an array of student objects.' },
    });
  }

  if (req.body.rows.length === 0) {
    return res.status(400).json({
      message: 'rows array cannot be empty.',
      errors: { rows: 'Provide at least one student row.' },
    });
  }

  if (req.body.rows.length > MAX_BULK_IMPORT_ROWS) {
    return res.status(400).json({
      message: `Bulk import supports at most ${MAX_BULK_IMPORT_ROWS} rows per request.`,
      errors: { rows: `Maximum ${MAX_BULK_IMPORT_ROWS} rows allowed.` },
    });
  }

  return next();
}

module.exports = {
  FIELD_LIMITS,
  VALID_STUDENT_STATUSES,
  MAX_BULK_IMPORT_ROWS,
  isPlainObject,
  isValidIsoDate,
  parseOptionalPositiveInt,
  validateStudentId,
  validateStudentFields,
  validateStudentBody,
  validateBulkImportBody,
};
