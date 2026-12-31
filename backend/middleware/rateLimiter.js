const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_REQUESTS = 15;
const MAX_TRACKED_KEYS = 5000;

// Creates an in-memory per-user sliding-window rate limiter middleware.
// Returns 429 Too Many Requests with a Retry-After header when a user exceeds the window quota.
function createRateLimiter({
  windowMs = DEFAULT_WINDOW_MS,
  maxRequests = DEFAULT_MAX_REQUESTS,
  now = () => Date.now(),
} = {}) {
  const buckets = new Map();

  function pruneExpired(currentTime) {
    const cutoff = currentTime - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        buckets.delete(key);
      } else if (fresh.length !== timestamps.length) {
        buckets.set(key, fresh);
      }
    }
  }

  const cleanupTimer = setInterval(() => {
    pruneExpired(now());
  }, windowMs);

  // Allow Node.js processes and test runners to exit without waiting on the cleanup interval.
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  return function rateLimiterMiddleware(req, res, next) {
    const currentTime = now();
    const cutoff = currentTime - windowMs;
    const key = String(req.user?.id || req.ip || 'anonymous');

    if (buckets.size > MAX_TRACKED_KEYS) {
      pruneExpired(currentTime);
    }

    const existing = buckets.get(key) || [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((recent[0] + windowMs - currentTime) / 1000));
      res.set('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        message: 'Too many assistant requests. Please wait a moment and try again.',
      });
    }

    recent.push(currentTime);
    buckets.set(key, recent);
    return next();
  };
}

const chatRateLimiter = createRateLimiter();

module.exports = {
  createRateLimiter,
  chatRateLimiter,
};
