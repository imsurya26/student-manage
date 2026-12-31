import { supabase } from '../lib/supabase';

export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

let customAccessTokenGetter = null;

/**
 * Registers an optional synchronous/async getter for the current Bearer access token.
 * When unset, apiFetch falls back to the active Supabase session token.
 */
export function setSisAccessTokenGetter(getter) {
  customAccessTokenGetter = typeof getter === 'function' ? getter : null;
}

async function resolveAccessToken(explicitToken) {
  if (typeof explicitToken === 'string' && explicitToken.trim()) {
    return explicitToken.trim();
  }

  if (typeof customAccessTokenGetter === 'function') {
    const token = await customAccessTokenGetter();
    if (typeof token === 'string' && token.trim()) {
      return token.trim();
    }
  }

  if (supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      const sessionToken = data?.session?.access_token;
      if (typeof sessionToken === 'string' && sessionToken.trim()) {
        return sessionToken.trim();
      }
    } catch {
      // Proceed without a token so the server returns an explicit 401 if auth is required.
    }
  }

  return null;
}

function buildUrl(path) {
  if (typeof path !== 'string' || !path.trim()) {
    throw new Error('A valid API path is required.');
  }
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE}${normalizedPath}`;
}

export function buildQueryString(params = {}) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') {
      return;
    }
    search.set(key, String(value));
  });
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

async function parseResponseBody(response) {
  if (response.status === 204) {
    return null;
  }

  const contentType = response.headers?.get?.('content-type') || '';
  const text = await response.text();
  if (!text) {
    return null;
  }

  if (contentType.includes('application/json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  return text;
}

function getFallbackStatusMessage(status) {
  if (status === 401) {
    return 'Your session has expired. Please sign in again.';
  }
  if (status === 403) {
    return 'You do not have permission to perform this action.';
  }
  if (status === 404) {
    return 'The requested resource was not found.';
  }
  if (status === 409) {
    return 'This record conflicts with an existing entry.';
  }
  if (status === 429) {
    return 'Too many requests. Please wait a moment and try again.';
  }
  if (status === 503) {
    return 'The service is temporarily unavailable. Please try again.';
  }
  return `Request failed (HTTP ${status}).`;
}

function createStructuredError(response, payload) {
  const serverMessage =
    typeof payload?.message === 'string' && payload.message.trim()
      ? payload.message.trim()
      : typeof payload?.error === 'string' && payload.error.trim()
        ? payload.error.trim()
        : '';

  const error = new Error(serverMessage || getFallbackStatusMessage(response.status));
  error.status = response.status;
  error.code = typeof payload?.code === 'string' ? payload.code : null;
  error.errors =
    payload && typeof payload.errors === 'object' && payload.errors !== null ? payload.errors : {};
  error.data = payload;
  return error;
}

/**
 * Bearer-authenticated fetch wrapper for all SIS API endpoints.
 * Automatically attaches the Supabase access token and throws structured Errors with .status & .errors.
 */
export async function apiFetch(
  path,
  { method = 'GET', body, signal, accessToken, isFormData = false } = {}
) {
  const token = await resolveAccessToken(accessToken);
  const headers = {
    Accept: 'application/json',
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const sendingFormData = isFormData || (typeof FormData !== 'undefined' && body instanceof FormData);
  let requestBody;

  if (body !== undefined && body !== null && method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD') {
    if (sendingFormData) {
      requestBody = body;
    } else if (typeof body === 'string') {
      headers['Content-Type'] = 'application/json';
      requestBody = body;
    } else {
      headers['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(body);
    }
  }

  const response = await fetch(buildUrl(path), {
    method,
    headers,
    body: requestBody,
    signal,
  });

  const data = await parseResponseBody(response);

  if (!response.ok) {
    throw createStructuredError(response, data);
  }

  return data;
}

/**
 * Downloads an authenticated CSV (or file blob) securely using Bearer auth headers.
 */
export async function downloadCsv(path, filename = 'export.csv', { accessToken, signal } = {}) {
  const token = await resolveAccessToken(accessToken);
  const headers = {
    Accept: 'text/csv, application/octet-stream, */*',
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(buildUrl(path), {
    method: 'GET',
    headers,
    signal,
  });

  if (!response.ok) {
    const errorPayload = await parseResponseBody(response);
    throw createStructuredError(response, errorPayload);
  }

  const blob = await response.blob();
  const objectUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // Release the temporary object URL after the browser queues the download.
  window.setTimeout(() => {
    window.URL.revokeObjectURL(objectUrl);
  }, 1000);

  return true;
}

/**
 * Triggers a local browser download for generated CSV text (e.g., sample import template).
 */
export function downloadTextFile(filename, content, mimeType = 'text/csv;charset=utf-8;') {
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    window.URL.revokeObjectURL(objectUrl);
  }, 1000);
}

/* ---------- Convenience helpers built on apiFetch ---------- */

export function getGlobalSearch(query, options = {}) {
  const qs = buildQueryString({ q: query });
  return apiFetch(`/api/search${qs}`, options);
}

export function getNotifications(options = {}) {
  return apiFetch('/api/notifications', options);
}

export function markNotificationRead(id, options = {}) {
  return apiFetch(`/api/notifications/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    ...options,
  });
}

export function markAllNotificationsRead(options = {}) {
  return apiFetch('/api/notifications/read-all', {
    method: 'POST',
    ...options,
  });
}

export function getAnalyticsOverview(params = {}, options = {}) {
  const qs = buildQueryString(params);
  return apiFetch(`/api/analytics/overview${qs}`, options);
}

export function getAnalyticsInsights(params = {}, options = {}) {
  const qs = buildQueryString(params);
  return apiFetch(`/api/analytics/insights${qs}`, options);
}

export function getDepartments(params = {}, options = {}) {
  return apiFetch(`/api/departments${buildQueryString(params)}`, options);
}

export function getCourses(params = {}, options = {}) {
  return apiFetch(`/api/courses${buildQueryString(params)}`, options);
}

export function getSections(params = {}, options = {}) {
  return apiFetch(`/api/sections${buildQueryString(params)}`, options);
}

export function getSubjects(params = {}, options = {}) {
  return apiFetch(`/api/subjects${buildQueryString(params)}`, options);
}

export function getFaculty(params = {}, options = {}) {
  return apiFetch(`/api/faculty${buildQueryString(params)}`, options);
}

export function getStudentsPaginated(params = {}, options = {}) {
  const qs = buildQueryString({ paginated: 'true', ...params });
  return apiFetch(`/students${qs}`, options);
}

export function getStudentDetail(id, options = {}) {
  return apiFetch(`/students/${encodeURIComponent(id)}`, options);
}

export function getStudentFullProfile(id, options = {}) {
  return apiFetch(`/students/${encodeURIComponent(id)}/profile`, options);
}

export function archiveStudent(id, options = {}) {
  return apiFetch(`/students/${encodeURIComponent(id)}/archive`, {
    method: 'POST',
    ...options,
  });
}

export function restoreStudent(id, options = {}) {
  return apiFetch(`/students/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
    ...options,
  });
}

export function bulkImportStudents(rows, options = {}) {
  return apiFetch('/students/bulk-import', {
    method: 'POST',
    body: { rows },
    ...options,
  });
}

export function getAnnouncements(params = {}, options = {}) {
  return apiFetch(`/api/announcements${buildQueryString(params)}`, options);
}

export function getEvents(params = {}, options = {}) {
  return apiFetch(`/api/events${buildQueryString(params)}`, options);
}

export function getAttendanceSummary(params = {}, options = {}) {
  return apiFetch(`/api/attendance/summary${buildQueryString(params)}`, options);
}

export function getMarksSummary(params = {}, options = {}) {
  return apiFetch(`/api/marks/summary${buildQueryString(params)}`, options);
}

export function getAssignments(params = {}, options = {}) {
  return apiFetch(`/api/assignments${buildQueryString(params)}`, options);
}

export function getFeeRecords(params = {}, options = {}) {
  return apiFetch(`/api/fees${buildQueryString(params)}`, options);
}

export function getStudentDocuments(params = {}, options = {}) {
  return apiFetch(`/api/documents${buildQueryString(params)}`, options);
}

export function getAuditLogs(params = {}, options = {}) {
  return apiFetch(`/api/audit${buildQueryString(params)}`, options);
}
