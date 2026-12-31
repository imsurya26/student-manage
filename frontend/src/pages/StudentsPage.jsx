import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
  RotateCcw,
  SearchX,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  apiFetch,
  archiveStudent,
  buildQueryString,
  bulkImportStudents,
  downloadCsv,
  downloadTextFile,
  getCourses,
  getDepartments,
  getSections,
  getStudentsPaginated,
  restoreStudent,
} from '../services/sisApi';
import {
  createStudent,
  deleteStudent,
  normalizeStudent,
  updateStudent,
} from '../services/studentApi';
import SearchBar from '../components/SearchBar';
import ViewToggle from '../components/ViewToggle';
import StudentCard from '../components/StudentCard';
import StudentList from '../components/StudentList';
import StudentForm from '../components/StudentForm';

const SAMPLE_CSV_HEADERS =
  'name,email,department,register_number,phone,username,city,semester_number,enrollment_date,status';
const SAMPLE_CSV_CONTENT = [
  SAMPLE_CSV_HEADERS,
  'Ada Lovelace,ada.lovelace@example.edu,Computer Science,REG2026-101,555-0101,alovelace,Krakow,3,2026-09-01,active',
  'Alan Turing,alan.turing@example.edu,Computer Science,REG2026-102,555-0102,aturing,Krakow,3,2026-09-01,active',
].join('\r\n');

const STATUS_TABS = [
  { id: 'active', label: 'Active' },
  { id: 'archived', label: 'Archived' },
  { id: 'all', label: 'All' },
];

const SORT_OPTIONS = [
  { value: 'name:asc', label: 'Name (A–Z)' },
  { value: 'name:desc', label: 'Name (Z–A)' },
  { value: 'id:asc', label: 'ID (Ascending)' },
  { value: 'id:desc', label: 'ID (Descending)' },
  { value: 'created_at:desc', label: 'Newest first' },
  { value: 'created_at:asc', label: 'Oldest first' },
  { value: 'register_number:asc', label: 'Register number' },
];

function extractArray(payload, keys = []) {
  if (Array.isArray(payload)) {
    return payload;
  }
  for (const key of keys) {
    if (Array.isArray(payload?.[key])) {
      return payload[key];
    }
  }
  return [];
}

function enrichStudentRecord(raw) {
  const base = normalizeStudent(raw);
  return {
    ...base,
    register_number: raw?.register_number || '',
    department_id: raw?.department_id ?? null,
    course_id: raw?.course_id ?? null,
    section_id: raw?.section_id ?? null,
    semester_number: raw?.semester_number ?? null,
    enrollment_date: raw?.enrollment_date || '',
    status: raw?.status || 'active',
    archived_at: raw?.archived_at || null,
  };
}

function parseCsvLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseCsvText(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return { headers: [], rows: [], error: 'Provide a header row plus at least one student row.' };
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().trim());
  const required = ['name', 'email', 'department'];
  const missing = required.filter((col) => !headers.includes(col));
  if (missing.length > 0) {
    return {
      headers,
      rows: [],
      error: `Missing required CSV column(s): ${missing.join(', ')}.`,
    };
  }

  const rows = lines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    const obj = {};
    headers.forEach((header, idx) => {
      obj[header] = values[idx] ?? '';
    });
    return obj;
  });

  return { headers, rows, error: '' };
}

function escapeCsvExport(value) {
  const str = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export default function StudentsPage() {
  const { isAdmin, isFaculty, isStaff, role } = useAuth();
  const effectiveIsStaff = Boolean(isStaff || isAdmin || isFaculty || role === 'faculty');
  const navigate = useNavigate();

  // Catalog filters
  const [departments, setDepartments] = useState([]);
  const [courses, setCourses] = useState([]);
  const [sections, setSections] = useState([]);

  // Query state
  const [statusTab, setStatusTab] = useState('active');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [courseFilter, setCourseFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [sortValue, setSortValue] = useState('name:asc');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(12);
  const [viewMode, setViewMode] = useState('grid');

  // Data state
  const [students, setStudents] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [reloadToken, setReloadToken] = useState(0);

  // Selection state
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Create / Edit form
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [studentToEdit, setStudentToEdit] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Delete confirmation
  const [studentToDelete, setStudentToDelete] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Bulk CSV Import modal
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [importBusy, setImportBusy] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.allSettled([
      getDepartments({}, { signal: controller.signal }),
      getCourses({}, { signal: controller.signal }),
      getSections({}, { signal: controller.signal }),
    ]).then(([deptRes, courseRes, secRes]) => {
      if (controller.signal.aborted) {
        return;
      }
      if (deptRes.status === 'fulfilled') {
        setDepartments(extractArray(deptRes.value, ['departments', 'items']));
      }
      if (courseRes.status === 'fulfilled') {
        setCourses(extractArray(courseRes.value, ['courses', 'items']));
      }
      if (secRes.status === 'fulfilled') {
        setSections(extractArray(secRes.value, ['sections', 'items']));
      }
    });
    return () => controller.abort();
  }, []);

  const loadStudents = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');

      const [sortBy, sortDir] = sortValue.split(':');
      const params = {
        page,
        limit,
        search: debouncedQuery,
        department_id: departmentFilter,
        course_id: courseFilter,
        semester_number: semesterFilter,
        sort: sortBy,
        order: sortDir,
      };
      if (statusTab === 'active') {
        params.status = 'active';
      } else if (statusTab === 'archived') {
        params.status = 'archived';
        params.include_archived = 'true';
      } else {
        params.include_archived = 'true';
      }

      try {
        const res = await getStudentsPaginated(params, { signal });
        if (signal?.aborted) {
          return;
        }

        if (Array.isArray(res)) {
          // Graceful client-side filter/sort/paginate when legacy array response is returned.
          let list = res.map(enrichStudentRecord);
          if (statusTab === 'active') {
            list = list.filter((s) => s.status !== 'archived');
          } else if (statusTab === 'archived') {
            list = list.filter((s) => s.status === 'archived');
          }
          if (departmentFilter) {
            list = list.filter((s) => String(s.department_id) === departmentFilter);
          }
          if (courseFilter) {
            list = list.filter((s) => String(s.course_id) === courseFilter);
          }
          if (semesterFilter) {
            list = list.filter((s) => String(s.semester_number) === semesterFilter);
          }
          if (debouncedQuery) {
            const q = debouncedQuery.toLowerCase();
            list = list.filter((s) =>
              [s.name, s.email, s.department, s.register_number, s.username, s.city, String(s.id)]
                .some((field) => String(field || '').toLowerCase().includes(q))
            );
          }
          list.sort((a, b) => {
            const av = a[sortBy] ?? '';
            const bv = b[sortBy] ?? '';
            const cmp =
              sortBy === 'id'
                ? Number(av) - Number(bv)
                : String(av).localeCompare(String(bv), undefined, { numeric: true });
            return sortDir === 'desc' ? -cmp : cmp;
          });
          const total = list.length;
          const pages = Math.max(1, Math.ceil(total / limit));
          const safePage = Math.min(page, pages);
          const start = (safePage - 1) * limit;
          setStudents(list.slice(start, start + limit));
          setTotalCount(total);
          setTotalPages(pages);
        } else {
          const rows = extractArray(res, ['students', 'items', 'data']).map(enrichStudentRecord);
          const total = Number(res?.total ?? res?.pagination?.total ?? rows.length);
          const pages = Math.max(
            1,
            Number(res?.totalPages ?? res?.pagination?.totalPages ?? Math.ceil(total / limit))
          );
          setStudents(rows);
          setTotalCount(total);
          setTotalPages(pages);
        }
        setSelectedIds([]);
      } catch (err) {
        if (signal?.aborted || err?.name === 'AbortError') {
          return;
        }
        setStudents([]);
        setTotalCount(0);
        setTotalPages(1);
        setError(err?.message || 'Unable to load students directory.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [page, limit, statusTab, debouncedQuery, departmentFilter, courseFilter, semesterFilter, sortValue]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadStudents(controller.signal);
    return () => controller.abort();
  }, [loadStudents, reloadToken]);

  useEffect(() => {
    if (!feedback) {
      return undefined;
    }
    const timer = window.setTimeout(() => setFeedback(null), 4500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const parsedImport = useMemo(() => {
    if (!importText.trim()) {
      return { headers: [], rows: [], error: '' };
    }
    return parseCsvText(importText);
  }, [importText]);

  const allOnPageSelected =
    students.length > 0 && students.every((s) => selectedIds.includes(s.id));

  function toggleSelectAll() {
    if (allOnPageSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(students.map((s) => s.id));
    }
  }

  function toggleSelectOne(id) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  function handleOpenProfile(student) {
    navigate(`/students/${student.id}`);
  }

  function handleOpenCreate() {
    setStudentToEdit(null);
    setIsFormOpen(true);
  }

  function handleOpenEdit(student) {
    setStudentToEdit(student);
    setIsFormOpen(true);
  }

  async function handleSubmitStudent(payload) {
    if (!isAdmin) {
      return { ok: false, message: 'Administrator access is required.' };
    }
    setIsSubmitting(true);
    try {
      if (studentToEdit) {
        const updated = await updateStudent(studentToEdit.id, payload);
        setIsFormOpen(false);
        setStudentToEdit(null);
        setFeedback({ type: 'success', message: `Updated ${updated.name}.` });
      } else {
        const created = await createStudent(payload);
        setIsFormOpen(false);
        setFeedback({ type: 'success', message: `Added ${created.name}.` });
      }
      setReloadToken((prev) => prev + 1);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        message: err?.message || 'Unable to save student record.',
        errors: err?.errors || {},
      };
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleArchiveToggle(student) {
    if (!isAdmin) {
      return;
    }
    const isArchived = student.status === 'archived';
    setBulkBusy(true);
    try {
      if (isArchived) {
        await restoreStudent(student.id);
        setFeedback({ type: 'success', message: `Restored ${student.name} to active status.` });
      } else {
        await archiveStudent(student.id);
        setFeedback({ type: 'success', message: `Archived ${student.name}.` });
      }
      setReloadToken((prev) => prev + 1);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || `Could not ${isArchived ? 'restore' : 'archive'} ${student.name}.`,
      });
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkArchive() {
    if (!isAdmin || selectedIds.length === 0) {
      return;
    }
    setBulkBusy(true);
    try {
      const results = await Promise.allSettled(selectedIds.map((id) => archiveStudent(id)));
      const okCount = results.filter((r) => r.status === 'fulfilled').length;
      setFeedback({
        type: okCount === selectedIds.length ? 'success' : 'error',
        message: `Archived ${okCount} of ${selectedIds.length} selected student(s).`,
      });
      setSelectedIds([]);
      setReloadToken((prev) => prev + 1);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkRestore() {
    if (!isAdmin || selectedIds.length === 0) {
      return;
    }
    setBulkBusy(true);
    try {
      const results = await Promise.allSettled(selectedIds.map((id) => restoreStudent(id)));
      const okCount = results.filter((r) => r.status === 'fulfilled').length;
      setFeedback({
        type: okCount === selectedIds.length ? 'success' : 'error',
        message: `Restored ${okCount} of ${selectedIds.length} selected student(s).`,
      });
      setSelectedIds([]);
      setReloadToken((prev) => prev + 1);
    } finally {
      setBulkBusy(false);
    }
  }

  function handleExportSelected() {
    const selectedRows = students.filter((s) => selectedIds.includes(s.id));
    if (selectedRows.length === 0) {
      return;
    }
    const header = 'id,register_number,name,email,department,semester_number,status,phone,city';
    const lines = selectedRows.map((s) =>
      [
        s.id,
        s.register_number,
        s.name,
        s.email,
        s.department,
        s.semester_number,
        s.status,
        s.phone,
        s.city,
      ]
        .map(escapeCsvExport)
        .join(',')
    );
    downloadTextFile('selected-students.csv', [header, ...lines].join('\r\n'));
  }

  async function handleExportAllCsv() {
    const params = {
      search: debouncedQuery,
      department_id: departmentFilter,
      course_id: courseFilter,
      semester_number: semesterFilter,
    };
    if (statusTab === 'active') {
      params.status = 'active';
    } else if (statusTab === 'archived') {
      params.status = 'archived';
      params.include_archived = 'true';
    } else {
      params.include_archived = 'true';
    }
    try {
      await downloadCsv(`/students/export${buildQueryString(params)}`, 'students-export.csv');
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to export CSV from the server.',
      });
    }
  }

  async function handleConfirmDelete() {
    if (!isAdmin || !studentToDelete || isDeleting) {
      return;
    }
    setIsDeleting(true);
    setDeleteError('');
    try {
      await deleteStudent(studentToDelete.id);
      setFeedback({
        type: 'success',
        message: `Deleted ${studentToDelete.name} permanently.`,
      });
      setStudentToDelete(null);
      setReloadToken((prev) => prev + 1);
    } catch (err) {
      setDeleteError(err?.message || 'Unable to delete student.');
    } finally {
      setIsDeleting(false);
    }
  }

  async function handleImportFile(event) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    const text = await file.text();
    setImportText(text);
    setImportError('');
  }

  async function handleImportSubmit() {
    if (parsedImport.error || parsedImport.rows.length === 0) {
      setImportError(parsedImport.error || 'Add at least one valid CSV row.');
      return;
    }
    setImportBusy(true);
    setImportError('');
    try {
      const res = await bulkImportStudents(parsedImport.rows);
      const createdCount = Number(res?.created ?? res?.inserted ?? parsedImport.rows.length);
      setImportOpen(false);
      setImportText('');
      setFeedback({
        type: 'success',
        message: `Imported ${createdCount} student record(s) from CSV.`,
      });
      setReloadToken((prev) => prev + 1);
    } catch (err) {
      if (err?.status === 404) {
        // Fallback: submit sequentially through POST /students.
        let okCount = 0;
        for (const row of parsedImport.rows) {
          try {
            await apiFetch('/students', { method: 'POST', body: row });
            okCount += 1;
          } catch {
            // Skip invalid/duplicate row and report final count.
          }
        }
        setImportOpen(false);
        setImportText('');
        setFeedback({
          type: okCount > 0 ? 'success' : 'error',
          message: `Imported ${okCount} of ${parsedImport.rows.length} student row(s).`,
        });
        setReloadToken((prev) => prev + 1);
      } else {
        setImportError(err?.message || 'Bulk import failed. Check CSV formatting and duplicates.');
      }
    } finally {
      setImportBusy(false);
    }
  }

  const hasFilters = Boolean(debouncedQuery || departmentFilter || courseFilter || semesterFilter);

  return (
    <section className="sis-page">
      <div className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Students Directory</h1>
          <p className="sis-page-head__subtitle">
            {effectiveIsStaff
              ? 'Search, filter, import, export, archive, and open detailed student profiles.'
              : 'View your authorized student directory record.'}
          </p>
        </div>

        <div className="sis-page-head__actions sis-no-print">
          {effectiveIsStaff && (
            <button
              type="button"
              className="smd-btn smd-btn--secondary smd-btn--sm"
              onClick={handleExportAllCsv}
            >
              <Download size={15} aria-hidden="true" />
              <span>Export CSV</span>
            </button>
          )}
          {isAdmin && (
            <>
              <button
                type="button"
                className="smd-btn smd-btn--secondary smd-btn--sm"
                onClick={() => {
                  setImportError('');
                  setImportOpen(true);
                }}
              >
                <Upload size={15} aria-hidden="true" />
                <span>Import CSV</span>
              </button>
              <button
                type="button"
                className="smd-btn smd-btn--primary smd-btn--sm"
                onClick={handleOpenCreate}
              >
                <UserPlus size={15} aria-hidden="true" />
                <span>Add student</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Status Tabs */}
      <div className="sis-tabs sis-no-print" role="tablist" aria-label="Student status filter">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={statusTab === tab.id}
            className={statusTab === tab.id ? 'sis-tab sis-tab--active' : 'sis-tab'}
            onClick={() => {
              setStatusTab(tab.id);
              setPage(1);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {feedback && (
        <div
          className={`smd-banner smd-banner--${feedback.type}`}
          role="status"
          aria-live="polite"
        >
          <div className="smd-banner__content">
            {feedback.type === 'success' ? (
              <CheckCircle2 size={18} aria-hidden="true" />
            ) : (
              <AlertCircle size={18} aria-hidden="true" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            className="smd-banner__close"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="sis-panel sis-no-print">
        <div className="sis-toolbar">
          <div className="sis-filters">
            <div className="sis-field-inline sis-field-inline--grow">
              <label htmlFor="student-search" className="sis-label">
                Search
              </label>
              <SearchBar
                value={searchInput}
                onChange={setSearchInput}
                onClear={() => setSearchInput('')}
              />
            </div>

            <div className="sis-field-inline">
              <label htmlFor="students-dept-filter" className="sis-label">
                Department
              </label>
              <select
                id="students-dept-filter"
                className="sis-select"
                value={departmentFilter}
                onChange={(event) => {
                  setDepartmentFilter(event.target.value);
                  setCourseFilter('');
                  setPage(1);
                }}
              >
                <option value="">All departments</option>
                {departments.map((dept) => (
                  <option key={dept.id} value={String(dept.id)}>
                    {dept.code ? `${dept.name} (${dept.code})` : dept.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="sis-field-inline">
              <label htmlFor="students-course-filter" className="sis-label">
                Course
              </label>
              <select
                id="students-course-filter"
                className="sis-select"
                value={courseFilter}
                onChange={(event) => {
                  setCourseFilter(event.target.value);
                  setPage(1);
                }}
              >
                <option value="">All courses</option>
                {courses
                  .filter((c) => !departmentFilter || String(c.department_id) === departmentFilter)
                  .map((course) => (
                    <option key={course.id} value={String(course.id)}>
                      {course.code ? `${course.name} (${course.code})` : course.name}
                    </option>
                  ))}
              </select>
            </div>

            <div className="sis-field-inline">
              <label htmlFor="students-sem-filter" className="sis-label">
                Semester
              </label>
              <select
                id="students-sem-filter"
                className="sis-select"
                value={semesterFilter}
                onChange={(event) => {
                  setSemesterFilter(event.target.value);
                  setPage(1);
                }}
              >
                <option value="">All semesters</option>
                {Array.from({ length: 12 }, (_, idx) => idx + 1).map((sem) => (
                  <option key={sem} value={String(sem)}>
                    Semester {sem}
                  </option>
                ))}
              </select>
            </div>

            <div className="sis-field-inline">
              <label htmlFor="students-sort" className="sis-label">
                Sort by
              </label>
              <select
                id="students-sort"
                className="sis-select"
                value={sortValue}
                onChange={(event) => {
                  setSortValue(event.target.value);
                  setPage(1);
                }}
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <ViewToggle viewMode={viewMode} onChange={setViewMode} />
        </div>

        {/* Bulk Select Bar */}
        {isAdmin && students.length > 0 && (
          <div className="sis-pagination" style={{ borderTop: '1px solid var(--color-border)', paddingTop: 'var(--space-3)' }}>
            <label className="sis-checkbox-row">
              <input
                type="checkbox"
                checked={allOnPageSelected}
                onChange={toggleSelectAll}
              />
              <span>
                Select all on page ({selectedIds.length} selected)
              </span>
            </label>

            {selectedIds.length > 0 && (
              <div className="sis-tag-row">
                <button
                  type="button"
                  className="smd-btn smd-btn--secondary smd-btn--sm"
                  disabled={bulkBusy}
                  onClick={handleExportSelected}
                >
                  <Download size={14} aria-hidden="true" />
                  <span>Export selected</span>
                </button>
                {statusTab === 'archived' ? (
                  <button
                    type="button"
                    className="smd-btn smd-btn--secondary smd-btn--sm"
                    disabled={bulkBusy}
                    onClick={handleBulkRestore}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    <span>Restore selected</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="smd-btn smd-btn--secondary smd-btn--sm"
                    disabled={bulkBusy}
                    onClick={handleBulkArchive}
                  >
                    <Archive size={14} aria-hidden="true" />
                    <span>Archive selected</span>
                  </button>
                )}
                <button
                  type="button"
                  className="smd-btn smd-btn--secondary smd-btn--sm"
                  onClick={() => setSelectedIds([])}
                >
                  Clear
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Results */}
      {loading ? (
        <div className="sis-empty" role="status">
          Loading students…
        </div>
      ) : error ? (
        <div className="sis-empty" role="alert">
          <AlertCircle size={28} aria-hidden="true" />
          <p className="sis-empty__title">Could not load students</p>
          <p className="sis-empty__copy">{error}</p>
          <button
            type="button"
            className="smd-btn smd-btn--primary smd-btn--sm"
            onClick={() => setReloadToken((prev) => prev + 1)}
          >
            <RefreshCw size={15} aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      ) : students.length === 0 ? (
        <div className="sis-empty">
          {hasFilters ? (
            <>
              <SearchX size={28} aria-hidden="true" />
              <p className="sis-empty__title">No matching students</p>
              <p className="sis-empty__copy">Adjust your search or filter selections.</p>
              <button
                type="button"
                className="smd-btn smd-btn--secondary smd-btn--sm"
                onClick={() => {
                  setSearchInput('');
                  setDepartmentFilter('');
                  setCourseFilter('');
                  setSemesterFilter('');
                }}
              >
                Clear filters
              </button>
            </>
          ) : (
            <>
              <Users size={28} aria-hidden="true" />
              <p className="sis-empty__title">
                No {statusTab === 'all' ? '' : statusTab} students found
              </p>
              <p className="sis-empty__copy">
                {isAdmin
                  ? 'Add a student record or import a CSV batch to populate the directory.'
                  : 'No student records match this status filter yet.'}
              </p>
            </>
          )}
        </div>
      ) : viewMode === 'grid' ? (
        <div className="smd-grid">
          {students.map((student) => {
            const isSelected = selectedIds.includes(student.id);
            return (
              <div key={student.id} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                {isAdmin && (
                  <div className="sis-pagination">
                    <label className="sis-checkbox-row">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectOne(student.id)}
                        aria-label={`Select ${student.name}`}
                      />
                      <span className="sis-muted" style={{ fontSize: 'var(--text-xs)' }}>
                        {student.register_number || `ID ${student.id}`}
                      </span>
                    </label>
                    <button
                      type="button"
                      className="smd-btn smd-btn--secondary smd-btn--sm"
                      disabled={bulkBusy}
                      onClick={() => handleArchiveToggle(student)}
                    >
                      {student.status === 'archived' ? (
                        <>
                          <RotateCcw size={13} aria-hidden="true" />
                          <span>Restore</span>
                        </>
                      ) : (
                        <>
                          <Archive size={13} aria-hidden="true" />
                          <span>Archive</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
                <StudentCard
                  student={student}
                  canManage={isAdmin}
                  onViewDetails={handleOpenProfile}
                  onEditRequest={isAdmin ? handleOpenEdit : undefined}
                  onDeleteRequest={isAdmin ? (s) => { setDeleteError(''); setStudentToDelete(s); } : undefined}
                />
              </div>
            );
          })}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <StudentList
            students={students}
            canManage={isAdmin}
            onViewDetails={handleOpenProfile}
            onEditRequest={isAdmin ? handleOpenEdit : undefined}
            onDeleteRequest={isAdmin ? (s) => { setDeleteError(''); setStudentToDelete(s); } : undefined}
          />
          {isAdmin && (
            <div className="sis-panel" style={{ padding: 'var(--space-3) var(--space-4)' }}>
              <p className="sis-kpi-card__note">
                Tip: Switch to Grid view for bulk checkboxes and one-click Archive/Restore, or open
                any student profile to archive/restore and inspect attendance, marks, fees, and documents.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Pagination */}
      {!loading && !error && totalCount > 0 && (
        <div className="sis-pagination sis-no-print">
          <span>
            Showing page {page} of {totalPages} ({totalCount} total)
          </span>

          <div className="sis-tag-row">
            <label htmlFor="students-limit" className="sis-label">
              Per page
            </label>
            <select
              id="students-limit"
              className="sis-select"
              style={{ width: 'auto', minHeight: '36px' }}
              value={String(limit)}
              onChange={(event) => {
                setLimit(Number(event.target.value));
                setPage(1);
              }}
            >
              <option value="12">12</option>
              <option value="24">24</option>
              <option value="48">48</option>
            </select>

            <button
              type="button"
              className="smd-btn smd-btn--secondary smd-btn--sm"
              disabled={page <= 1}
              onClick={() => setPage((prev) => Math.max(1, prev - 1))}
            >
              <ChevronLeft size={15} aria-hidden="true" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              className="smd-btn smd-btn--secondary smd-btn--sm"
              disabled={page >= totalPages}
              onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
            >
              <span>Next</span>
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Student Create / Edit Modal */}
      {isAdmin && (
        <StudentForm
          isOpen={isFormOpen}
          mode={studentToEdit ? 'edit' : 'create'}
          initialStudent={studentToEdit}
          existingStudents={students}
          departments={departments}
          courses={courses}
          sections={sections}
          onSubmitStudent={handleSubmitStudent}
          onCancel={() => {
            if (!isSubmitting) {
              setIsFormOpen(false);
              setStudentToEdit(null);
            }
          }}
          isSubmitting={isSubmitting}
        />
      )}

      {/* Bulk CSV Import Modal */}
      {isAdmin && importOpen && (
        <div
          className="smd-modal-backdrop"
          onClick={(event) => {
            if (!importBusy && event.target === event.currentTarget) {
              setImportOpen(false);
            }
          }}
        >
          <div
            className="smd-modal sis-modal-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="csv-import-title"
          >
            <div className="smd-modal__header">
              <div>
                <h2 id="csv-import-title" className="smd-modal__title">
                  Bulk CSV Import
                </h2>
                <p className="smd-modal__subtitle">
                  Upload or paste student records matching the required header columns.
                </p>
              </div>
              <button
                type="button"
                className="smd-modal__close"
                disabled={importBusy}
                onClick={() => setImportOpen(false)}
                aria-label="Close CSV import dialog"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="smd-modal__body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <div className="sis-insight-card">
                <p className="sis-insight-card__title">Expected CSV header</p>
                <code className="sis-code-chip" style={{ overflowWrap: 'anywhere' }}>
                  {SAMPLE_CSV_HEADERS}
                </code>
                <div>
                  <button
                    type="button"
                    className="smd-btn smd-btn--secondary smd-btn--sm"
                    onClick={() => downloadTextFile('students-sample.csv', SAMPLE_CSV_CONTENT)}
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>Download sample CSV</span>
                  </button>
                </div>
              </div>

              <div className="smd-field">
                <label htmlFor="csv-file-input" className="smd-field__label">
                  Choose CSV file
                </label>
                <input
                  id="csv-file-input"
                  type="file"
                  accept=".csv,text/csv"
                  className="sis-input"
                  onChange={handleImportFile}
                  disabled={importBusy}
                />
              </div>

              <div className="smd-field">
                <label htmlFor="csv-paste-input" className="smd-field__label">
                  Or paste CSV rows
                </label>
                <textarea
                  id="csv-paste-input"
                  className="sis-textarea"
                  rows={6}
                  placeholder={SAMPLE_CSV_CONTENT}
                  value={importText}
                  onChange={(event) => {
                    setImportText(event.target.value);
                    setImportError('');
                  }}
                  disabled={importBusy}
                />
              </div>

              {(importError || parsedImport.error) && (
                <div className="smd-banner smd-banner--error" role="alert">
                  <div className="smd-banner__content">
                    <AlertCircle size={17} aria-hidden="true" />
                    <span>{importError || parsedImport.error}</span>
                  </div>
                </div>
              )}

              {parsedImport.rows.length > 0 && !parsedImport.error && (
                <div>
                  <p className="sis-label" style={{ marginBottom: 'var(--space-2)' }}>
                    Preview ({parsedImport.rows.length} row(s) detected, showing up to 5)
                  </p>
                  <div className="sis-table-wrap">
                    <table className="sis-table">
                      <thead>
                        <tr>
                          <th scope="col">Name</th>
                          <th scope="col">Email</th>
                          <th scope="col">Department</th>
                          <th scope="col">Register No</th>
                        </tr>
                      </thead>
                      <tbody>
                        {parsedImport.rows.slice(0, 5).map((row, idx) => (
                          <tr key={idx}>
                            <td>{row.name || '—'}</td>
                            <td>{row.email || '—'}</td>
                            <td>{row.department || '—'}</td>
                            <td>{row.register_number || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            <div className="smd-modal__footer">
              <button
                type="button"
                className="smd-btn smd-btn--secondary"
                disabled={importBusy}
                onClick={() => setImportOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="smd-btn smd-btn--primary"
                disabled={importBusy || parsedImport.rows.length === 0 || Boolean(parsedImport.error)}
                onClick={handleImportSubmit}
              >
                {importBusy ? 'Importing…' : `Import ${parsedImport.rows.length} row(s)`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {isAdmin && studentToDelete && (
        <div
          className="smd-modal-backdrop"
          onClick={(event) => {
            if (!isDeleting && event.target === event.currentTarget) {
              setStudentToDelete(null);
            }
          }}
        >
          <div className="smd-modal" role="dialog" aria-modal="true" aria-labelledby="delete-student-title">
            <div className="smd-modal__header">
              <h2 id="delete-student-title" className="smd-modal__title">
                Delete student permanently
              </h2>
              <button
                type="button"
                className="smd-modal__close"
                disabled={isDeleting}
                onClick={() => setStudentToDelete(null)}
                aria-label="Cancel deletion"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="smd-modal__body">
              <p className="smd-modal__description">
                Permanently remove <strong>{studentToDelete.name}</strong>? To keep historical
                attendance and marks intact, use Archive instead.
              </p>
              {deleteError && (
                <div className="smd-banner smd-banner--error" role="alert" style={{ marginTop: 'var(--space-3)' }}>
                  <div className="smd-banner__content">
                    <AlertCircle size={17} aria-hidden="true" />
                    <span>{deleteError}</span>
                  </div>
                </div>
              )}
            </div>
            <div className="smd-modal__footer">
              <button
                type="button"
                className="smd-btn smd-btn--secondary"
                disabled={isDeleting}
                onClick={() => setStudentToDelete(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="smd-btn smd-btn--danger"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
              >
                {isDeleting ? 'Deleting…' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
