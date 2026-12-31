const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export const CHAT_STATUS_URL = `${API_BASE}/chat/status`;
export const CHAT_STREAM_URL = `${API_BASE}/chat/stream`;

function buildHeaders(accessToken, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  const token = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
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

function parseRetryAfterSeconds(headerValue) {
  if (typeof headerValue !== 'string') {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return null;
  }
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diffSeconds = Math.ceil((dateMs - Date.now()) / 1000);
    return diffSeconds > 0 ? diffSeconds : null;
  }
  return null;
}

function getFallbackChatErrorMessage(status, retryAfterSeconds) {
  if (status === 400) {
    return 'Your message could not be processed. Please rephrase and try again.';
  }
  if (status === 401) {
    return 'Your session has expired. Please sign in again.';
  }
  if (status === 403) {
    return 'You do not have permission to use the assistant.';
  }
  if (status === 429) {
    return retryAfterSeconds
      ? `Rate limit reached. Please wait ${retryAfterSeconds} seconds and try again.`
      : 'Rate limit reached. Please wait a moment and try again.';
  }
  if (status === 503) {
    return 'The AI assistant service is currently unavailable. Please try again shortly.';
  }
  return `Assistant request failed (HTTP ${status}).`;
}

function createChatApiError(response, data, fallbackMessage) {
  const retryAfter = parseRetryAfterSeconds(response.headers?.get?.('Retry-After'));
  const serverMessage =
    typeof data?.message === 'string' && data.message.trim()
      ? data.message.trim()
      : typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : '';

  const message =
    response.status === 429 && retryAfter && !serverMessage
      ? getFallbackChatErrorMessage(429, retryAfter)
      : serverMessage || fallbackMessage || getFallbackChatErrorMessage(response.status, retryAfter);

  const error = new Error(message);
  error.status = response.status;
  error.code = typeof data?.code === 'string' ? data.code : null;
  error.retryAfter = retryAfter;
  error.retryable =
    typeof data?.retryable === 'boolean'
      ? data.retryable
      : response.status === 429 || response.status === 503 || response.status >= 500;
  return error;
}

function parseSseBlock(rawBlock) {
  const lines = rawBlock.split('\n');
  let eventName = 'message';
  const dataLines = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) {
      continue;
    }
    const colonIndex = line.indexOf(':');
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }

    if (field === 'event') {
      eventName = value.trim() || 'message';
    } else if (field === 'data') {
      dataLines.push(value);
    }
  }

  if (dataLines.length === 0) {
    return null;
  }

  const rawData = dataLines.join('\n');
  try {
    const parsed = JSON.parse(rawData);
    return {
      event: eventName,
      data: parsed && typeof parsed === 'object' ? parsed : {},
    };
  } catch {
    if (eventName === 'error') {
      return {
        event: 'error',
        data: { message: rawData || 'Streaming error received from server.', retryable: true },
      };
    }
    return null;
  }
}

/**
 * Fetches assistant availability and configuration metadata for the signed-in user.
 */
export async function fetchChatStatus(accessToken, options = {}) {
  const response = await fetch(CHAT_STATUS_URL, {
    method: 'GET',
    signal: options.signal,
    headers: buildHeaders(accessToken),
  });

  const data = await parseJsonSafely(response);
  if (!response.ok) {
    throw createChatApiError(
      response,
      data,
      getFallbackChatErrorMessage(response.status, parseRetryAfterSeconds(response.headers?.get?.('Retry-After')))
    );
  }

  return {
    configured: Boolean(data?.configured),
    model: typeof data?.model === 'string' ? data.model.trim() : '',
    tools: Array.isArray(data?.tools)
      ? data.tools.filter((tool) => typeof tool === 'string' && tool.trim())
      : [],
  };
}

/**
 * Streams an assistant response over Server-Sent Events (SSE).
 * Aborting via `signal` propagates AbortError directly to the caller.
 *
 * @param {object} params
 * @param {Array<{role: 'user' | 'assistant', content: string}>} params.messages
 * @param {string} params.accessToken
 * @param {AbortSignal} [params.signal]
 * @param {(event: string, data: Record<string, any>) => void} params.onEvent
 */
export async function streamChat({ messages, accessToken, signal, onEvent }) {
  const response = await fetch(CHAT_STREAM_URL, {
    method: 'POST',
    signal,
    headers: buildHeaders(accessToken, {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    }),
    body: JSON.stringify({ messages }),
  });

  if (!response.ok) {
    const data = await parseJsonSafely(response);
    throw createChatApiError(
      response,
      data,
      getFallbackChatErrorMessage(response.status, parseRetryAfterSeconds(response.headers?.get?.('Retry-After')))
    );
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const data = await parseJsonSafely(response);
    throw createChatApiError(
      response,
      data,
      'Unexpected response format received from the assistant stream.'
    );
  }

  if (!response.body) {
    throw new Error('Streaming is not supported in this browser environment.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const emitBlock = (block) => {
    const parsed = parseSseBlock(block);
    if (parsed && typeof onEvent === 'function') {
      onEvent(parsed.event, parsed.data);
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      // Normalize CRLF across chunk boundaries; leave a lone trailing CR for the next chunk.
      const hasTrailingCr = buffer.endsWith('\r');
      const normalized = (hasTrailingCr ? buffer.slice(0, -1) : buffer)
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n');

      const frames = normalized.split('\n\n');
      const remainder = frames.pop() ?? '';
      buffer = hasTrailingCr ? `${remainder}\r` : remainder;

      for (const frame of frames) {
        if (frame.trim()) {
          emitBlock(frame);
        }
      }
    }

    buffer += decoder.decode();
    const finalNormalized = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const finalFrames = finalNormalized.split('\n\n');
    for (const frame of finalFrames) {
      if (frame.trim()) {
        emitBlock(frame);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release errors after stream cancellation.
    }
  }
}
