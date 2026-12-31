const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { chatRateLimiter } = require('../middleware/rateLimiter');
const { validateChatRequest } = require('../middleware/validateChat');
const { getChatStatus, streamChat } = require('../controllers/chatController');

const router = express.Router();

// Middleware runs left-to-right: verify JWT, enforce per-user quota, validate payload, then stream.
// GET /chat/status -> assistant configuration metadata for the authenticated dashboard user.
router.get('/status', requireAuth, getChatStatus);

// POST /chat/stream -> Server-Sent Events (SSE) endpoint for read-only database Q&A.
router.post('/stream', requireAuth, chatRateLimiter, validateChatRequest, streamChat);

module.exports = router;
