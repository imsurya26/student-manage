const Groq = require('groq-sdk');

const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
const REQUEST_TIMEOUT_MS = 25000;
const MAX_BACKOFF_MS = 4000;

let cachedClient = null;
let cachedApiKey = '';

// Reads GROQ_API_KEY strictly from process.env (never VITE_* and never logged).
function getApiKey() {
  return (process.env.GROQ_API_KEY || '').trim();
}

function isGroqConfigured() {
  return Boolean(getApiKey());
}

function getConfiguredModel() {
  return (process.env.GROQ_MODEL || '').trim() || DEFAULT_GROQ_MODEL;
}

function createGroqError(status, code, message, retryable = false) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  err.retryable = retryable;
  return err;
}

// Reuses a single Groq client per API key. SDK retries are disabled (maxRetries: 0)
// so callWithRetry owns retry limits, backoff jitter, and AbortSignal cancellation.
function getGroqClient() {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw createGroqError(
      503,
      'ai_not_configured',
      'AI assistant is not configured. Set GROQ_API_KEY in backend/.env and restart the backend.',
      false
    );
  }

  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new Groq({
      apiKey,
      maxRetries: 0,
      timeout: REQUEST_TIMEOUT_MS,
    });
    cachedApiKey = apiKey;
  }

  return cachedClient;
}

function isAbortError(err) {
  return (
    err?.name === 'AbortError' ||
    err?.name === 'APIUserAbortError' ||
    err?.code === 'ABORT_ERR' ||
    err?.code === 'request_cancelled'
  );
}

// Maps SDK, network, and HTTP errors into safe client-facing metadata without leaking
// API keys, provider internals, or raw stack traces.
function classifyGroqError(err) {
  if (isAbortError(err)) {
    return {
      status: 499,
      code: 'request_cancelled',
      message: 'Assistant request was cancelled.',
      retryable: false,
    };
  }

  if (err?.code === 'ai_not_configured') {
    return {
      status: 503,
      code: 'ai_not_configured',
      message:
        'AI assistant is not configured. Set GROQ_API_KEY in backend/.env and restart the backend.',
      retryable: false,
    };
  }

  const httpStatus = Number(err?.status ?? err?.statusCode ?? err?.response?.status);
  const name = typeof err?.name === 'string' ? err.name : '';
  const code = typeof err?.code === 'string' ? err.code : '';
  const causeCode = typeof err?.cause?.code === 'string' ? err.cause.code : '';
  const messageLower = typeof err?.message === 'string' ? err.message.toLowerCase() : '';

  if (
    name === 'APIConnectionTimeoutError' ||
    code === 'ETIMEDOUT' ||
    causeCode === 'ETIMEDOUT' ||
    httpStatus === 408 ||
    httpStatus === 504 ||
    messageLower.includes('timed out') ||
    messageLower.includes('timeout')
  ) {
    return {
      status: 504,
      code: 'ai_timeout',
      message: 'The AI assistant timed out. Please try again.',
      retryable: true,
    };
  }

  if (httpStatus === 401 || httpStatus === 403) {
    return {
      status: 503,
      code: 'ai_auth_error',
      message: 'AI assistant authentication failed. Verify GROQ_API_KEY on the server.',
      retryable: false,
    };
  }

  if (httpStatus === 404) {
    return {
      status: 503,
      code: 'ai_model_unavailable',
      message: 'The configured AI model is currently unavailable.',
      retryable: false,
    };
  }

  if (httpStatus === 429) {
    return {
      status: 429,
      code: 'ai_rate_limit',
      message: 'The AI assistant is busy right now. Please wait a moment and try again.',
      retryable: true,
    };
  }

  if (messageLower.includes('tool call validation failed')) {
    return {
      status: 502,
      code: 'ai_tool_call_error',
      message: 'The AI assistant generated an invalid tool request. Please try rephrasing.',
      retryable: true,
    };
  }

  if (httpStatus === 400 || httpStatus === 422) {
    return {
      status: 502,
      code: 'ai_bad_request',
      message: 'The AI assistant could not process this request.',
      retryable: false,
    };
  }

  if (httpStatus >= 500 && httpStatus < 600) {
    return {
      status: 503,
      code: 'ai_upstream_error',
      message: 'The AI assistant service is temporarily unavailable. Please try again.',
      retryable: true,
    };
  }

  const networkCodes = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN']);
  if (
    name === 'APIConnectionError' ||
    networkCodes.has(code) ||
    networkCodes.has(causeCode) ||
    messageLower.includes('fetch failed') ||
    messageLower.includes('network')
  ) {
    return {
      status: 503,
      code: 'ai_network_error',
      message: 'Could not reach the AI assistant service. Please try again.',
      retryable: true,
    };
  }

  return {
    status: 503,
    code: 'ai_error',
    message: 'The AI assistant failed to respond. Please try again.',
    retryable: false,
  };
}

function makeAbortError() {
  const err = new Error('Request aborted');
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

// Waits for `ms` milliseconds while allowing immediate cancellation via AbortSignal.
function abortableDelay(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(makeAbortError());
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };

    const timer = setTimeout(() => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, ms);

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

// Extracts a bounded Retry-After delay in milliseconds when provided on a 429 response.
function getRetryAfterMs(err) {
  const headers = err?.headers;
  const raw =
    typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(MAX_BACKOFF_MS, Math.max(200, Math.round(seconds * 1000)));
  }
  return null;
}

// Runs a Groq API operation with bounded exponential backoff + jitter on retryable errors.
// Stops immediately when the caller's AbortSignal fires.
async function callWithRetry(fn, { signal, maxRetries = 2, baseDelayMs = 400 } = {}) {
  const safeMaxRetries = Math.max(0, Math.min(3, Math.trunc(maxRetries)));

  for (let attempt = 0; attempt <= safeMaxRetries; attempt += 1) {
    if (signal?.aborted) {
      throw makeAbortError();
    }

    try {
      return await fn();
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw err;
      }

      const classified = classifyGroqError(err);
      if (!classified.retryable || attempt >= safeMaxRetries) {
        throw err;
      }

      const retryAfterMs = classified.code === 'ai_rate_limit' ? getRetryAfterMs(err) : null;
      const exponentialMs = Math.min(MAX_BACKOFF_MS, baseDelayMs * 2 ** attempt);
      const jitterMs = Math.floor(Math.random() * 150);
      const delayMs = retryAfterMs ?? Math.min(MAX_BACKOFF_MS, exponentialMs + jitterMs);

      await abortableDelay(delayMs, signal);
    }
  }

  throw createGroqError(503, 'ai_error', 'The AI assistant failed to respond. Please try again.');
}

// Used only by diagnostics/setup checks to inspect available Groq model IDs.
async function listSupportedModels({ signal } = {}) {
  const client = getGroqClient();
  return client.models.list({ signal, timeout: REQUEST_TIMEOUT_MS, maxRetries: 0 });
}

// Wraps client.chat.completions.create with explicit timeouts, AbortSignal support,
// and conservative token/temperature defaults for grounded database answers.
async function createChatCompletion({
  messages,
  tools,
  toolChoice,
  stream = false,
  maxTokens,
  temperature,
  signal,
}) {
  const client = getGroqClient();
  const body = {
    model: getConfiguredModel(),
    messages,
    max_completion_tokens: maxTokens || 1000,
    temperature: temperature ?? 0.1,
    stream: Boolean(stream),
  };

  if (Array.isArray(tools) && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = toolChoice || 'auto';
  }

  return client.chat.completions.create(body, {
    signal,
    timeout: REQUEST_TIMEOUT_MS,
    maxRetries: 0,
  });
}

module.exports = {
  DEFAULT_GROQ_MODEL,
  REQUEST_TIMEOUT_MS,
  isGroqConfigured,
  getConfiguredModel,
  listSupportedModels,
  classifyGroqError,
  callWithRetry,
  createChatCompletion,
};
