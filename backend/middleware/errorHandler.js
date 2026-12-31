// Fallback 404 middleware for unmatched routes (Express 5 safe: avoids '*' wildcard syntax).
function notFoundHandler(req, res) {
  return res.status(404).json({ message: 'Route not found' });
}

// Centralized error-handling middleware (must declare 4 parameters for Express to recognize it).
// Never leak stack traces, SQL internals, or secret values to clients.
function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ message: 'Invalid JSON payload' });
  }

  if (err.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Request payload is too large' });
  }

  if (Number.isInteger(err.status) && err.status >= 400 && err.status < 600) {
    const body = { message: err.message };
    if (err.errors) {
      body.errors = err.errors;
    }
    return res.status(err.status).json(body);
  }

  console.error('Unhandled server error:', err.message);
  return res.status(500).json({ message: 'Internal server error' });
}

module.exports = {
  notFoundHandler,
  errorHandler,
};
