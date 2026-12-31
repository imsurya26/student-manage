const express = require('express');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// GET /auth/me -> returns the authenticated user's server-verified profile and role.
// Clients call this endpoint to know who is signed in without trusting client-side role claims.
router.get('/me', requireAuth, (req, res) => {
  return res.status(200).json({ user: req.user });
});

module.exports = router;
