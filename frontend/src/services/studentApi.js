const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export const API_URL = `${API_BASE}/students`;
export const AUTH_ME_URL = `${API_BASE}/auth/me`;

let accessTokenGetter = null;

/**
 * Registers a getter function that provides the current Supabase access token.
 */
export function setAccessTokenGetter(getter) {
  accessTokenGetter = typeof getter === 'function' ? getter : null;
}

function resolveAccessToken(options) {
  if (typeof options?.accessToken === 'string' && options.accessToken.trim()) {
    return options.accessToken.trim();
  }
  if (typeof accessTokenGetter === 'function') {
    const token = accessTokenGetter();
    if (typeof token === 'string' && token.trim()) {
      return token.trim();
    }
  }
  return null;
}

function buildAuthHeaders(options, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  const token = resolveAccessToken(options);
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Converts a raw API student record into the normalized shape used by the UI.
 */
export function normalizeStudent(raw) {
  const department =
    typeof raw?.department === 'string' && raw.department.trim()
      ? raw.department.trim()
      : null;

  const city =
    typeof raw?.address?.city === 'string'
      ? raw.address.city.trim()
      : typeof raw?.city === 'string'
        ? raw.city.trim()
        : '';

  const created_at =
    typeof raw?.created_at === 'string' && raw.created_at.trim()
      ? raw.created_at.trim()
      : null;

  const updated_at =
    typeof raw?.updated_at === 'string' && raw.updated_at.trim()
      ? raw.updated_at.trim()
      : null;

  return {
    id: Number(raw?.id),
    name: typeof raw?.name === 'string' ? raw.name.trim() : '',
    email: typeof raw?.email === 'string' ? raw.email.trim() : '',
    department,
    phone: typeof raw?.phone === 'string' ? raw.phone.trim() : '',
    username: typeof raw?.username === 'string' ? raw.username.trim() : '',
    city,
    register_number: typeof raw?.register_number === 'string' ? raw.register_number.trim() : '',
    department_id: raw?.department_id ?? null,
    course_id: raw?.course_id ?? null,
    section_id: raw?.section_id ?? null,
    academic_year_id: raw?.academic_year_id ?? null,
    semester_number: raw?.semester_number ?? null,
    enrollment_date: typeof raw?.enrollment_date === 'string' ? raw.enrollment_date : '',
    status: typeof raw?.status === 'string' ? raw.status : 'active',
    archived_at: typeof raw?.archived_at === 'string' ? raw.archived_at : null,
    created_at,
    updated_at,
  };
}

function buildStudentBody(payload) {
  const body = {
    name: typeof payload?.name === 'string' ? payload.name.trim() : '',
    email: typeof payload?.email === 'string' ? payload.email.trim() : '',
    department: typeof payload?.department === 'string' ? payload.department.trim() : '',
    phone: typeof payload?.phone === 'string' ? payload.phone.trim() : '',
    username: typeof payload?.username === 'string' ? payload.username.trim() : '',
    city: typeof payload?.city === 'string' ? payload.city.trim() : '',
  };
  for (const key of [
    'register_number',
    'department_id',
    'course_id',
    'section_id',
    'academic_year_id',
    'semester_number',
    'enrollment_date',
    'status',
  ]) {
    if (payload && key in payload) {
      body[key] = payload[key];
    }
  }
  return body;
}

async function parseJsonSafely(response) {
  try {
    const text = await response.text();
    if (!text) {
      return null;
    }
    return JSON.parse(text);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw err;
    }
    return null;
  }
}

function getFallbackMessage(response, defaultMessage) {
  if (response.status === 401) {
    return 'Your session has expired. Please sign in again.';
  }
  if (response.status === 403) {
    return 'You do not have permission to perform this action.';
  }
  if (response.status === 404) {
    return defaultMessage || 'Student not found.';
  }
  if (response.status === 409) {
    return 'A student with this email already exists.';
  }
  if (response.status === 503) {
    return 'Database service is temporarily unavailable. Please try again.';
  }
  return defaultMessage || `Request failed (HTTP ${response.status}).`;
}

function createApiError(response, data, fallbackMessage) {
  const message =
    typeof data?.message === 'string' && data.message.trim()
      ? data.message.trim()
      : getFallbackMessage(response, fallbackMessage);

  const error = new Error(message);
  error.status = response.status;
  error.code = typeof data?.code === 'string' ? data.code : null;
  error.errors =
    data && typeof data.errors === 'object' && data.errors !== null ? data.errors : {};
  return error;
}

/**
 * Fetches the authenticated user's authoritative profile and role from the local Express backend.
 */
export async function fetchMyProfile(accessToken, options = {}) {
  const token =
    typeof accessToken === 'string' && accessToken.trim()
      ? accessToken.trim()
      : resolveAccessToken(options);

  if (!token) {
    const error = new Error('Your session has expired. Please sign in again.');
    error.status = 401;
    throw error;
  }

  const response = await fetch(AUTH_ME_URL, {
    signal: options.signal,
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  const data = await parseJsonSafely(response);

  if (!response.ok) {
    throw createApiError(
      response,
      data,
      `Failed to verify user profile (HTTP ${response.status}).`
    );
  }

  const rawProfile =
    data && typeof data === 'object' && !Array.isArray(data)
      ? 'profile' in data
        ? data.profile
        : 'user' in data
          ? data.user
          : data
      : null;

  if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) {
    throw new Error('Unexpected profile format received from the server.');
  }

  return {
    id: rawProfile.id ?? null,
    email: typeof rawProfile.email === 'string' ? rawProfile.email.trim() : '',
    full_name: typeof rawProfile.full_name === 'string' ? rawProfile.full_name.trim() : '',
    role:
      rawProfile.role === 'admin'
        ? 'admin'
        : rawProfile.role === 'faculty'
          ? 'faculty'
          : rawProfile.role === 'student'
            ? 'student'
            : null,
    email_verified: Boolean(rawProfile.email_verified),
  };
}

/**
 * Fetches all student records from the local Express backend.
 * Accepts an optional AbortSignal so unmounted components can cancel requests cleanly.
 */
export async function fetchStudents(options = {}) {
  const response = await fetch(API_URL, {
    signal: options.signal,
    headers: buildAuthHeaders(options),
  });
  const data = await parseJsonSafely(response);

  if (!response.ok) {
    throw createApiError(response, data, `Failed to load students (HTTP ${response.status}).`);
  }

  if (!Array.isArray(data)) {
    throw new Error('Unexpected data format received from the student directory API.');
  }

  return data.map(normalizeStudent);
}

/**
 * Fetches a single student record by ID from the local Express backend.
 */
export async function fetchStudentById(id, options = {}) {
  const response = await fetch(`${API_URL}/${encodeURIComponent(id)}`, {
    signal: options.signal,
    headers: buildAuthHeaders(options),
  });
  const data = await parseJsonSafely(response);

  if (!response.ok) {
    const fallback =
      response.status === 404
        ? 'Student not found.'
        : `Failed to load student details (HTTP ${response.status}).`;
    throw createApiError(response, data, fallback);
  }

  const rawStudent =
    data && typeof data === 'object' && !Array.isArray(data) && 'student' in data
      ? data.student
      : data;

  if (!rawStudent || typeof rawStudent !== 'object' || Array.isArray(rawStudent)) {
    throw new Error('Unexpected student details format received from the server.');
  }

  return normalizeStudent(rawStudent);
}

/**
 * Creates a new student record on the local Express backend.
 */
export async function createStudent(payload, options = {}) {
  const body = buildStudentBody(payload);

  const response = await fetch(API_URL, {
    method: 'POST',
    signal: options.signal,
    headers: buildAuthHeaders(options, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify(body),
  });

  const data = await parseJsonSafely(response);

  if (!response.ok) {
    throw createApiError(response, data, `Failed to add student (HTTP ${response.status}).`);
  }

  const rawStudent =
    data && typeof data === 'object' && !Array.isArray(data) && 'student' in data
      ? data.student
      : data;
  if (!rawStudent || typeof rawStudent !== 'object' || Array.isArray(rawStudent)) {
    throw new Error('Unexpected response format received after creating student.');
  }

  return normalizeStudent(rawStudent);
}

/**
 * Updates an existing student record by ID on the local Express backend.
 */
export async function updateStudent(id, payload, options = {}) {
  const body = buildStudentBody(payload);

  const response = await fetch(`${API_URL}/${encodeURIComponent(id)}`, {
    method: 'PUT',
    signal: options.signal,
    headers: buildAuthHeaders(options, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify(body),
  });

  const data = await parseJsonSafely(response);

  if (!response.ok) {
    const fallback =
      response.status === 404
        ? 'Student not found.'
        : `Failed to update student (HTTP ${response.status}).`;
    throw createApiError(response, data, fallback);
  }

  const rawStudent =
    data && typeof data === 'object' && !Array.isArray(data) && 'student' in data
      ? data.student
      : data;
  if (!rawStudent || typeof rawStudent !== 'object' || Array.isArray(rawStudent)) {
    throw new Error('Unexpected response format received after updating student.');
  }

  return normalizeStudent(rawStudent);
}

/**
 * Deletes a student record by ID on the local Express backend.
 */
export async function deleteStudent(id, options = {}) {
  const response = await fetch(`${API_URL}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal: options.signal,
    headers: buildAuthHeaders(options),
  });
  const data = await parseJsonSafely(response);

  if (!response.ok) {
    const fallback =
      response.status === 404
        ? 'Student not found.'
        : `Failed to delete student (HTTP ${response.status}).`;
    throw createApiError(response, data, fallback);
  }

  return data;
}
