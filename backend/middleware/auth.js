const { getSupabaseClient, isSupabaseConfigured } = require('../config/supabase');
const { isUnavailableError, mapSupabaseError } = require('../services/studentService');

const BEARER_HEADER_PATTERN = /^Bearer\s+(\S+)$/i;

function isAuthUnavailable(error) {
  return (
    isUnavailableError(error) ||
    error?.name === 'AuthRetryableFetchError' ||
    Number(error?.status) >= 500
  );
}

// Express authentication middleware: verifies the Bearer JWT with Supabase on every request,
// checks email confirmation, and attaches the server-verified user + role to req.user.
// Returns 401 for missing/invalid tokens, 403 for unverified emails, and 503 if auth is down.
async function requireAuth(req, res, next) {
  if (!isSupabaseConfigured()) {
    return res.status(503).json({
      message: 'Authentication service is not configured.',
    });
  }

  const supabase = getSupabaseClient();
  if (!supabase) {
    return res.status(503).json({
      message: 'Authentication service is temporarily unavailable.',
    });
  }

  // Extract the token strictly from Authorization: Bearer <token>; never log the header value.
  const authHeader = req.headers.authorization;
  const match = typeof authHeader === 'string' ? authHeader.match(BEARER_HEADER_PATTERN) : null;
  if (!match) {
    return res.status(401).json({
      message: 'Authentication required. Please sign in.',
    });
  }

  const token = match[1];
  let userData;
  let authError;

  try {
    const result = await supabase.auth.getUser(token);
    userData = result.data;
    authError = result.error;
  } catch {
    return res.status(503).json({
      message: 'Authentication service is temporarily unavailable.',
    });
  }

  if (authError) {
    if (isAuthUnavailable(authError)) {
      return res.status(503).json({
        message: 'Authentication service is temporarily unavailable.',
      });
    }
    return res.status(401).json({
      message: 'Invalid or expired session. Please sign in again.',
    });
  }

  if (!userData?.user) {
    return res.status(401).json({
      message: 'Invalid or expired session. Please sign in again.',
    });
  }

  if (!userData.user.email_confirmed_at) {
    return res.status(403).json({
      message: 'Please verify your email address before accessing the dashboard.',
    });
  }

  // Fetch the authoritative role from public.profiles instead of user_metadata,
  // because user_metadata can be modified by the user during signup or profile updates.
  let profile;
  let profileError;

  try {
    const result = await supabase
      .from('profiles')
      .select('id, email, full_name, role')
      .eq('id', userData.user.id)
      .maybeSingle();
    profile = result.data;
    profileError = result.error;
  } catch (err) {
    return next(mapSupabaseError(err, 'Failed to load user profile.'));
  }

  if (profileError) {
    return next(mapSupabaseError(profileError, 'Failed to load user profile.'));
  }

  // Default strictly to the least-privileged role if the profile row is missing or invalid.
  const verifiedRole =
    profile?.role === 'admin'
      ? 'admin'
      : profile?.role === 'faculty'
        ? 'faculty'
        : 'student';

  req.user = {
    id: userData.user.id,
    email: userData.user.email || '',
    full_name: profile?.full_name || '',
    role: verifiedRole,
    email_verified: true,
  };

  // Attach the verified access token strictly in-memory for user-scoped RLS queries (never log it).
  req.accessToken = token;
  return next();
}

// Middleware factory for Role-Based Access Control (RBAC):
// runs after requireAuth and returns 403 Forbidden if req.user.role is not allowed.
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        message: 'You do not have permission to perform this action.',
      });
    }
    return next();
  };
}

module.exports = {
  requireAuth,
  requireRole,
};
