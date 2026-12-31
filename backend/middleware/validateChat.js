const MAX_MESSAGES = 12;
const MAX_USER_CHARS = 1000;
const MAX_ASSISTANT_CHARS = 4000;
const MAX_TOTAL_CHARS = 12000;
const ALLOWED_ROLES = new Set(['user', 'assistant']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Express validation middleware for POST /chat/stream.
// Whitelists { role, content }, rejects client-supplied system/tool/function roles,
// enforces length budgets, and attaches the clean array to req.chatMessages.
function validateChatRequest(req, res, next) {
  if (!isPlainObject(req.body)) {
    return res.status(400).json({ message: 'Request body must be a JSON object.' });
  }

  const { messages } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ message: 'messages must be a non-empty array.' });
  }

  if (messages.length > MAX_MESSAGES) {
    return res.status(400).json({
      message: `messages must contain at most ${MAX_MESSAGES} entries.`,
    });
  }

  const sanitized = [];
  let totalChars = 0;

  for (const item of messages) {
    if (!isPlainObject(item)) {
      return res.status(400).json({ message: 'Each message must be a JSON object.' });
    }

    if (typeof item.role !== 'string' || !ALLOWED_ROLES.has(item.role)) {
      return res.status(400).json({ message: 'Invalid message role.' });
    }

    if (typeof item.content !== 'string') {
      return res.status(400).json({ message: 'Message content must be a string.' });
    }

    const trimmed = item.content.trim();
    if (!trimmed) {
      return res.status(400).json({ message: 'Message content cannot be empty.' });
    }

    if (item.role === 'user' && trimmed.length > MAX_USER_CHARS) {
      return res.status(400).json({
        message: `User message must be ${MAX_USER_CHARS} characters or fewer.`,
      });
    }

    if (item.role === 'assistant' && trimmed.length > MAX_ASSISTANT_CHARS) {
      return res.status(400).json({
        message: `Assistant message must be ${MAX_ASSISTANT_CHARS} characters or fewer.`,
      });
    }

    totalChars += trimmed.length;
    if (totalChars > MAX_TOTAL_CHARS) {
      return res.status(400).json({ message: 'Conversation history is too long.' });
    }

    sanitized.push({ role: item.role, content: trimmed });
  }

  if (sanitized[sanitized.length - 1].role !== 'user') {
    return res.status(400).json({ message: 'The last message must have role "user".' });
  }

  req.chatMessages = sanitized;
  return next();
}

module.exports = {
  MAX_MESSAGES,
  MAX_USER_CHARS,
  MAX_ASSISTANT_CHARS,
  MAX_TOTAL_CHARS,
  validateChatRequest,
};
