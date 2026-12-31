const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimiter');
const { handleUpload } = require('../middleware/uploadMiddleware');
const {
  getRagStatus,
  listRagDocuments,
  uploadRagDocuments,
  getRagDocument,
  deleteRagDocument,
  retryRagDocument,
  askRagChat,
} = require('../controllers/ragController');

const router = express.Router();

// Dedicated per-user sliding-window quotas keep heavy uploads and LLM calls bounded.
const ragChatRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 15 });
const ragUploadRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 10 });

// Every RAG endpoint runs requireAuth first so req.user and req.accessToken are always verified.
// GET /status -> embedding + Groq readiness and safe upload limits.
router.get('/status', requireAuth, getRagStatus);

// GET /documents -> list documents visible to the authenticated user under RLS.
router.get('/documents', requireAuth, listRagDocuments);

// POST /documents -> upload up to 10 files (multipart field "files") and queue indexing.
router.post('/documents', requireAuth, ragUploadRateLimiter, handleUpload, uploadRagDocuments);

// GET /documents/:id -> fetch document metadata and first 5 preview chunks.
router.get('/documents/:id', requireAuth, getRagDocument);

// DELETE /documents/:id -> delete document and cascaded chunks.
router.delete('/documents/:id', requireAuth, deleteRagDocument);

// POST /documents/:id/retry -> retry indexing a failed document while its temp file exists.
router.post('/documents/:id/retry', requireAuth, retryRagDocument);

// POST /chat -> ask a question grounded strictly in selected Ready documents.
router.post('/chat', requireAuth, ragChatRateLimiter, askRagChat);

module.exports = router;
