const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { createClient } = require('@supabase/supabase-js');

// Load environment variables from backend/.env once when this config module is first imported.
// `quiet: true` suppresses dotenv's informational banner while still reporting errors.
dotenv.config({
  path: path.join(__dirname, '..', '.env'),
  quiet: true,
});

const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim();
// Prefer the modern SUPABASE_SECRET_KEY name; accept legacy SUPABASE_SERVICE_ROLE_KEY as fallback.
const SUPABASE_KEY = (
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  ''
).trim();

let supabaseClient = null;

// Reads only VITE_SUPABASE_PUBLISHABLE_KEY from the sibling frontend ../.env as a fallback
// when backend/.env omits the publishable/anon key. Never reads server secrets from ../.env.
function readFrontendPublishableKeyFallback() {
  try {
    const frontendEnvPath = path.join(__dirname, '..', '..', 'frontend', '.env');
    if (!fs.existsSync(frontendEnvPath)) {
      return '';
    }
    const parsed = dotenv.parse(fs.readFileSync(frontendEnvPath));
    return (parsed.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
  } catch {
    return '';
  }
}

const SUPABASE_PUBLISHABLE_KEY = (
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  readFrontendPublishableKeyFallback()
).trim();

function getPublishableKey() {
  return SUPABASE_PUBLISHABLE_KEY;
}

// Ensures a configured URL uses http:// or https:// without logging the value itself.
function isValidHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

// Reports only missing or invalid variable names so secrets are never printed to logs.
function getMissingEnvVars() {
  const missing = [];

  if (!SUPABASE_URL) {
    missing.push('SUPABASE_URL');
  } else if (!isValidHttpUrl(SUPABASE_URL)) {
    missing.push('SUPABASE_URL (must start with http:// or https://)');
  }

  if (!SUPABASE_KEY) {
    missing.push('SUPABASE_SECRET_KEY');
  }

  return missing;
}

function isSupabaseConfigured() {
  return getMissingEnvVars().length === 0;
}

// Lazily creates and reuses a single Supabase client instance for the Express server.
// Session persistence and token refresh are disabled because this backend uses a server key.
function getSupabaseClient() {
  if (!isSupabaseConfigured()) {
    return null;
  }

  if (!supabaseClient) {
    supabaseClient = createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }

  return supabaseClient;
}

function isUserScopedConfigured() {
  return isValidHttpUrl(SUPABASE_URL) && Boolean(getPublishableKey());
}

// Creates a short-lived Supabase client scoped strictly to the signed-in user's JWT
// so PostgreSQL Row Level Security (RLS) enforces data visibility automatically.
// Never falls back to the service-role/secret key.
function createUserScopedClient(accessToken) {
  if (!isUserScopedConfigured()) {
    const err = new Error(
      'User-scoped database access is not configured. Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in backend/.env.'
    );
    err.status = 503;
    throw err;
  }

  const trimmedToken = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (!trimmedToken) {
    const err = new Error('User-scoped database access requires a verified access token.');
    err.status = 503;
    throw err;
  }

  return createClient(SUPABASE_URL, getPublishableKey(), {
    global: {
      headers: {
        Authorization: `Bearer ${trimmedToken}`,
      },
    },
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

module.exports = {
  getSupabaseClient,
  isSupabaseConfigured,
  getMissingEnvVars,
  getPublishableKey,
  isUserScopedConfigured,
  createUserScopedClient,
};
