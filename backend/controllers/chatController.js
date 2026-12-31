const { isGroqConfigured, getConfiguredModel, classifyGroqError } = require('../ai/groqClient');
const { ALLOWED_TOOL_NAMES } = require('../ai/studentTools');
const { runChatStream } = require('../ai/chatService');

// GET /chat/status -> reports whether the Groq assistant is configured without exposing secrets.
function getChatStatus(req, res) {
  return res.status(200).json({
    configured: isGroqConfigured(),
    model: getConfiguredModel(),
    tools: ALLOWED_TOOL_NAMES,
  });
}

// POST /chat/stream -> streams Server-Sent Events (SSE) for grounded database answers.
// Returns 503 immediately if GROQ_API_KEY is missing (never fabricates fallback answers).
async function streamChat(req, res) {
  if (!isGroqConfigured()) {
    return res.status(503).json({
      message:
        'AI assistant is not configured. Set GROQ_API_KEY in backend/.env and restart the backend.',
    });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const abortController = new AbortController();
  let streamFinished = false;

  const cancelIfActive = () => {
    if (!streamFinished && !res.writableEnded && !abortController.signal.aborted) {
      abortController.abort();
    }
  };

  // Track client disconnects on res.close (and req.aborted) because on Node 18+ POST requests
  // req.close can fire as soon as express.json() finishes consuming the request body.
  res.on('close', cancelIfActive);
  req.on('aborted', cancelIfActive);

  function emit(eventName, payload) {
    if (streamFinished || res.writableEnded || res.destroyed) {
      return;
    }
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  }

  try {
    await runChatStream({
      messages: req.chatMessages,
      user: req.user,
      accessToken: req.accessToken,
      signal: abortController.signal,
      emit,
    });
  } catch (err) {
    const classified = classifyGroqError(err);
    if (!abortController.signal.aborted && classified.code !== 'request_cancelled') {
      // Log only safe error metadata — never user prompts, tool outputs, PII, or API keys.
      console.error(`Chat stream error: ${classified.code} (${classified.status})`);
      emit('error', {
        status: classified.status,
        code: classified.code,
        message: classified.message,
        retryable: classified.retryable,
      });
      emit('done', {});
    }
  } finally {
    streamFinished = true;
    res.removeListener('close', cancelIfActive);
    req.removeListener('aborted', cancelIfActive);
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
}

module.exports = {
  getChatStatus,
  streamChat,
};
