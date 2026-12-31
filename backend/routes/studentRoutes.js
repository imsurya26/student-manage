const express = require('express');
const {
  listStudents,
  exportStudents,
  bulkImportStudents,
  getStudent,
  getStudentProfile,
  addStudent,
  editStudent,
  archiveStudent,
  restoreStudent,
  removeStudent,
} = require('../controllers/studentController');
const { requireAuth, requireRole } = require('../middleware/auth');
const {
  validateStudentId,
  validateStudentBody,
  validateBulkImportBody,
} = require('../middleware/validateStudent');

// express.Router() groups related /students endpoints into a modular router
// that server.js mounts with app.use('/students', studentRoutes) and app.use('/api/students', studentRoutes).
// Middleware runs left-to-right: authentication -> role check -> input validation -> controller.
const router = express.Router();

// GET /students -> 200 OK (plain array by default; { students, total, page, limit, totalPages } when paginated=true)
router.get('/', requireAuth, listStudents);

// Static routes MUST be registered before /:id so Express never treats "export" or "bulk-import" as an ID.
// GET /students/export -> staff only; formula-injection-safe CSV download
router.get('/export', requireAuth, requireRole('admin', 'faculty'), exportStudents);

// POST /students/bulk-import -> admin only; validates each row and skips duplicate emails/register numbers
router.post(
  '/bulk-import',
  requireAuth,
  requireRole('admin'),
  validateBulkImportBody,
  bulkImportStudents
);

// GET /students/:id/profile -> staff or matching own student (fee summary hidden from faculty)
router.get('/:id/profile', requireAuth, validateStudentId, getStudentProfile);

// POST /students/:id/archive -> admin only; soft-archives a student record
router.post('/:id/archive', requireAuth, requireRole('admin'), validateStudentId, archiveStudent);

// POST /students/:id/restore -> admin only; restores an archived student to active status
router.post('/:id/restore', requireAuth, requireRole('admin'), validateStudentId, restoreStudent);

// GET /students/:id -> validates req.params.id and enforces ownership for students
router.get('/:id', requireAuth, validateStudentId, getStudent);

// POST /students -> admin only; validates and whitelists req.body before inserting a student
router.post('/', requireAuth, requireRole('admin'), validateStudentBody, addStudent);

// PUT /students/:id -> admin only; validates both :id and req.body before updating a student
router.put(
  '/:id',
  requireAuth,
  requireRole('admin'),
  validateStudentId,
  validateStudentBody,
  editStudent
);

// DELETE /students/:id -> admin only; validates req.params.id before deleting a student
router.delete('/:id', requireAuth, requireRole('admin'), validateStudentId, removeStudent);

module.exports = router;
