const studentService = require('../services/studentService');
const { rowsToCsv, logAuditEvent, parsePositiveId } = require('../utils/sisHelpers');
const { VALID_STUDENT_STATUSES } = require('../middleware/validateStudent');

// Controllers stay thin: they read validated inputs, call the service layer,
// send the HTTP status code/JSON response, and forward errors to next(err).
// Explicit try/catch keeps async error forwarding clear for learners (Express 5 also catches rejections).

function parseStudentFilterQuery(query = {}) {
  const statusRaw = typeof query.status === 'string' ? query.status.trim().toLowerCase() : '';
  const status = VALID_STUDENT_STATUSES.includes(statusRaw) ? statusRaw : null;

  const departmentId =
    typeof query.department_id === 'string' ? parsePositiveId(query.department_id) : null;
  const courseId = typeof query.course_id === 'string' ? parsePositiveId(query.course_id) : null;
  const sectionId = typeof query.section_id === 'string' ? parsePositiveId(query.section_id) : null;
  const semRaw =
    typeof query.semester_number === 'string' ? parsePositiveId(query.semester_number) : null;
  const semesterNumber = semRaw && semRaw <= 12 ? semRaw : null;

  const sort = typeof query.sort === 'string' ? query.sort.trim() : 'id';
  const order =
    typeof query.order === 'string' && query.order.trim().toLowerCase() === 'desc' ? 'desc' : 'asc';
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 120) : '';
  const includeArchived = String(query.include_archived || '').toLowerCase() === 'true';

  const paginated = String(query.paginated || '').toLowerCase() === 'true';
  const page = typeof query.page === 'string' ? parsePositiveId(query.page) || 1 : 1;
  const limitRaw = typeof query.limit === 'string' ? parsePositiveId(query.limit) || 20 : 20;
  const limit = Math.min(Math.max(limitRaw, 1), 200);

  return {
    search,
    status,
    departmentId,
    courseId,
    sectionId,
    semesterNumber,
    sort,
    order,
    includeArchived,
    paginated,
    page,
    limit,
  };
}

async function listStudents(req, res, next) {
  try {
    const options = parseStudentFilterQuery(req.query);
    // Staff receive all matching records; students only receive records linked to their account.
    const result = await studentService.queryStudentsForUser(req.user, options);

    // CRITICAL backward compatibility: return a plain array unless paginated=true is requested.
    if (options.paginated) {
      return res.status(200).json(result);
    }
    return res.status(200).json(result.students);
  } catch (err) {
    return next(err);
  }
}

async function exportStudents(req, res, next) {
  try {
    const options = parseStudentFilterQuery(req.query);
    options.paginated = false;
    const result = await studentService.queryStudentsForUser(req.user, options);

    const headers = [
      { key: 'id', label: 'ID' },
      { key: 'register_number', label: 'Register Number' },
      { key: 'name', label: 'Name' },
      { key: 'email', label: 'Email' },
      { key: 'department', label: 'Department' },
      { key: 'semester_number', label: 'Semester' },
      { key: 'status', label: 'Status' },
      { key: 'phone', label: 'Phone' },
      { key: 'username', label: 'Username' },
      { key: 'city', label: 'City' },
      { key: 'enrollment_date', label: 'Enrollment Date' },
    ];

    const csv = rowsToCsv(headers, result.students);
    await logAuditEvent({
      user: req.user,
      action: 'student.export',
      entityType: 'student',
      summary: `Exported ${result.students.length} student rows to CSV.`,
      changes: { count: result.students.length },
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="students-export.csv"');
    return res.status(200).send(csv);
  } catch (err) {
    return next(err);
  }
}

async function bulkImportStudents(req, res, next) {
  try {
    const result = await studentService.bulkImportStudents(req.body.rows, req.user);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

async function getStudent(req, res, next) {
  try {
    const student = await studentService.getStudentById(req.studentId);
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }
    // Enforce record-level access control (403) when a student requests someone else's ID.
    if (
      !studentService.isStaffUser(req.user) &&
      !studentService.isStudentOwnedByUser(student, req.user)
    ) {
      return res.status(403).json({ message: 'You can only view your own student record.' });
    }
    return res.status(200).json(student);
  } catch (err) {
    return next(err);
  }
}

async function getStudentProfile(req, res, next) {
  try {
    const student = await studentService.getStudentById(req.studentId);
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }
    if (
      !studentService.isStaffUser(req.user) &&
      !studentService.isStudentOwnedByUser(student, req.user)
    ) {
      return res.status(403).json({ message: 'You can only view your own student profile.' });
    }

    const profile = await studentService.getStudentProfileSummary(student, req.user);
    return res.status(200).json(profile);
  } catch (err) {
    return next(err);
  }
}

async function addStudent(req, res, next) {
  try {
    const student = await studentService.createStudent(req.validatedStudent);
    await logAuditEvent({
      user: req.user,
      action: 'student.create',
      entityType: 'student',
      entityId: student.id,
      summary: `Created student record for ${student.name}.`,
      changes: {
        register_number: student.register_number || null,
        department: student.department,
        status: student.status,
      },
    });
    return res.status(201).json({
      message: 'Student created successfully',
      student,
    });
  } catch (err) {
    return next(err);
  }
}

async function editStudent(req, res, next) {
  try {
    const student = await studentService.updateStudent(req.studentId, req.validatedStudent);
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }
    await logAuditEvent({
      user: req.user,
      action: 'student.update',
      entityType: 'student',
      entityId: student.id,
      summary: `Updated student record for ${student.name}.`,
      changes: {
        department: student.department,
        semester_number: student.semester_number,
        status: student.status,
      },
    });
    return res.status(200).json({
      message: 'Student updated successfully',
      student,
    });
  } catch (err) {
    return next(err);
  }
}

async function archiveStudent(req, res, next) {
  try {
    const student = await studentService.archiveStudent(req.studentId);
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }
    await logAuditEvent({
      user: req.user,
      action: 'student.archive',
      entityType: 'student',
      entityId: student.id,
      summary: `Archived student record for ${student.name}.`,
      changes: { status: 'archived' },
    });
    return res.status(200).json({
      message: 'Student archived successfully',
      student,
    });
  } catch (err) {
    return next(err);
  }
}

async function restoreStudent(req, res, next) {
  try {
    const student = await studentService.restoreStudent(req.studentId);
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }
    await logAuditEvent({
      user: req.user,
      action: 'student.restore',
      entityType: 'student',
      entityId: student.id,
      summary: `Restored student record for ${student.name}.`,
      changes: { status: 'active' },
    });
    return res.status(200).json({
      message: 'Student restored successfully',
      student,
    });
  } catch (err) {
    return next(err);
  }
}

async function removeStudent(req, res, next) {
  try {
    const student = await studentService.deleteStudent(req.studentId);
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }
    await logAuditEvent({
      user: req.user,
      action: 'student.delete',
      entityType: 'student',
      entityId: student.id,
      summary: `Deleted student record for ${student.name}.`,
      changes: { deletedId: student.id },
    });
    return res.status(200).json({
      message: 'Student deleted successfully',
      student,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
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
};
