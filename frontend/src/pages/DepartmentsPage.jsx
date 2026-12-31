import { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  BookOpen,
  Building2,
  CalendarRange,
  GraduationCap,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../services/sisApi';

const TABS = [
  { id: 'departments', label: 'Departments', icon: Building2 },
  { id: 'courses', label: 'Courses', icon: GraduationCap },
  { id: 'subjects', label: 'Subjects', icon: BookOpen },
  { id: 'years', label: 'Academic Years & Semesters', icon: CalendarRange },
  { id: 'sections', label: 'Sections', icon: Layers },
  { id: 'faculty', label: 'Faculty & Assignments', icon: Users },
];

function extractList(data, ...keys) {
  if (Array.isArray(data)) {
    return data;
  }
  for (const key of keys) {
    if (Array.isArray(data?.[key])) {
      return data[key];
    }
  }
  return Array.isArray(data?.items) ? data.items : Array.isArray(data?.data) ? data.data : [];
}

function normalizeTab(tab) {
  if (TABS.some((item) => item.id === tab)) {
    return tab;
  }
  if (tab === 'academic-years' || tab === 'semesters') {
    return 'years';
  }
  return 'departments';
}

function formatDate(value) {
  if (!value) {
    return 'Not set';
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString();
}

export default function DepartmentsPage({ defaultTab = 'departments' }) {
  const { isAdmin, accessToken } = useAuth();
  const [activeTab, setActiveTab] = useState(() => normalizeTab(defaultTab));
  const [showArchived, setShowArchived] = useState(false);

  const [departments, setDepartments] = useState([]);
  const [courses, setCourses] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [years, setYears] = useState([]);
  const [semesters, setSemesters] = useState([]);
  const [sections, setSections] = useState([]);
  const [faculty, setFaculty] = useState([]);
  const [assignments, setAssignments] = useState([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalKind, setModalKind] = useState('department');
  const [editingItem, setEditingItem] = useState(null);
  const [formState, setFormState] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setActiveTab(normalizeTab(defaultTab));
  }, [defaultTab]);

  const loadAll = useCallback(
    async (signal) => {
      setLoading(true);
      setError('');
      try {
        const suffix = showArchived ? '?includeArchived=true' : '';
        const [dRes, cRes, subRes, yRes, semRes, secRes, fRes, aRes] = await Promise.all([
          apiFetch(`/api/departments${suffix}`, { accessToken, signal }),
          apiFetch(`/api/courses${suffix}`, { accessToken, signal }),
          apiFetch(`/api/subjects${suffix}`, { accessToken, signal }),
          apiFetch(`/api/academic-years${suffix}`, { accessToken, signal }),
          apiFetch('/api/semesters', { accessToken, signal }).catch(() => []),
          apiFetch(`/api/sections${suffix}`, { accessToken, signal }),
          apiFetch(`/api/faculty${suffix}`, { accessToken, signal }),
          apiFetch('/api/faculty-assignments', { accessToken, signal }).catch(() => []),
        ]);

        if (signal?.aborted) {
          return;
        }
        setDepartments(extractList(dRes, 'departments'));
        setCourses(extractList(cRes, 'courses'));
        setSubjects(extractList(subRes, 'subjects'));
        setYears(extractList(yRes, 'academicYears', 'academic_years', 'years'));
        setSemesters(extractList(semRes, 'semesters'));
        setSections(extractList(secRes, 'sections', 'class_sections'));
        setFaculty(extractList(fRes, 'faculty'));
        setAssignments(extractList(aRes, 'assignments', 'facultyAssignments', 'faculty_assignments'));
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          return;
        }
        setError(err?.message || 'Unable to load academic structure records.');
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [accessToken, showArchived]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  const deptMap = new Map(departments.map((d) => [Number(d.id), d]));
  const courseMap = new Map(courses.map((c) => [Number(c.id), c]));
  const yearMap = new Map(years.map((y) => [Number(y.id), y]));
  const semesterMap = new Map(semesters.map((s) => [Number(s.id), s]));
  const subjectMap = new Map(subjects.map((s) => [Number(s.id), s]));
  const sectionMap = new Map(sections.map((s) => [Number(s.id), s]));
  const facultyMap = new Map(faculty.map((f) => [Number(f.id), f]));

  function openCreateModal(kind) {
    setModalKind(kind);
    setEditingItem(null);
    setFormError('');

    const defaults = {
      department: { code: '', name: '', head_name: '', description: '' },
      course: {
        code: '',
        name: '',
        department_id: departments[0]?.id ? String(departments[0].id) : '',
        duration_years: '4',
        total_semesters: '8',
        description: '',
      },
      subject: {
        code: '',
        name: '',
        department_id: departments[0]?.id ? String(departments[0].id) : '',
        course_id: courses[0]?.id ? String(courses[0].id) : '',
        semester_number: '1',
        credits: '3',
        description: '',
      },
      year: { label: '', start_date: '', end_date: '', is_current: false },
      semester: {
        academic_year_id: years[0]?.id ? String(years[0].id) : '',
        number: '1',
        label: '',
        start_date: '',
        end_date: '',
        is_current: false,
      },
      section: {
        course_id: courses[0]?.id ? String(courses[0].id) : '',
        semester_id: semesters[0]?.id ? String(semesters[0].id) : '',
        name: '',
        room: '',
        capacity: '60',
      },
      faculty: {
        employee_code: '',
        name: '',
        email: '',
        department_id: departments[0]?.id ? String(departments[0].id) : '',
        designation: 'Assistant Professor',
        phone: '',
      },
      assignment: {
        faculty_id: faculty[0]?.id ? String(faculty[0].id) : '',
        subject_id: subjects[0]?.id ? String(subjects[0].id) : '',
        section_id: sections[0]?.id ? String(sections[0].id) : '',
        academic_year_id: years[0]?.id ? String(years[0].id) : '',
      },
    };

    setFormState(defaults[kind] || {});
    setModalOpen(true);
  }

  function openEditModal(kind, item) {
    setModalKind(kind);
    setEditingItem(item);
    setFormError('');

    if (kind === 'department') {
      setFormState({
        code: item.code || '',
        name: item.name || '',
        head_name: item.head_name || '',
        description: item.description || '',
      });
    } else if (kind === 'course') {
      setFormState({
        code: item.code || '',
        name: item.name || '',
        department_id: item.department_id ? String(item.department_id) : '',
        duration_years: String(item.duration_years ?? 4),
        total_semesters: String(item.total_semesters ?? 8),
        description: item.description || '',
      });
    } else if (kind === 'subject') {
      setFormState({
        code: item.code || '',
        name: item.name || '',
        department_id: item.department_id ? String(item.department_id) : '',
        course_id: item.course_id ? String(item.course_id) : '',
        semester_number: String(item.semester_number ?? 1),
        credits: String(item.credits ?? 3),
        description: item.description || '',
      });
    } else if (kind === 'year') {
      setFormState({
        label: item.label || '',
        start_date: item.start_date || '',
        end_date: item.end_date || '',
        is_current: Boolean(item.is_current),
      });
    } else if (kind === 'section') {
      setFormState({
        course_id: item.course_id ? String(item.course_id) : '',
        semester_id: item.semester_id ? String(item.semester_id) : '',
        name: item.name || '',
        room: item.room || '',
        capacity: String(item.capacity ?? 60),
      });
    } else if (kind === 'faculty') {
      setFormState({
        employee_code: item.employee_code || '',
        name: item.name || '',
        email: item.email || '',
        department_id: item.department_id ? String(item.department_id) : '',
        designation: item.designation || 'Assistant Professor',
        phone: item.phone || '',
      });
    }
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditingItem(null);
    setFormError('');
  }

  function getEndpointForKind(kind) {
    const map = {
      department: '/api/departments',
      course: '/api/courses',
      subject: '/api/subjects',
      year: '/api/academic-years',
      semester: '/api/semesters',
      section: '/api/sections',
      faculty: '/api/faculty',
      assignment: '/api/faculty-assignments',
    };
    return map[kind];
  }

  async function handleSave(event) {
    event.preventDefault();
    setFormError('');
    setSubmitting(true);

    try {
      const endpoint = getEndpointForKind(modalKind);
      let payload = { ...formState };

      if (modalKind === 'course') {
        payload = {
          code: formState.code?.trim(),
          name: formState.name?.trim(),
          department_id: Number(formState.department_id),
          duration_years: Number(formState.duration_years),
          total_semesters: Number(formState.total_semesters),
          description: formState.description?.trim() || '',
        };
      } else if (modalKind === 'subject') {
        payload = {
          code: formState.code?.trim(),
          name: formState.name?.trim(),
          department_id: Number(formState.department_id),
          course_id: formState.course_id ? Number(formState.course_id) : null,
          semester_number: Number(formState.semester_number),
          credits: Number(formState.credits),
          description: formState.description?.trim() || '',
        };
      } else if (modalKind === 'year') {
        payload = {
          label: formState.label?.trim(),
          start_date: formState.start_date,
          end_date: formState.end_date,
          is_current: Boolean(formState.is_current),
        };
      } else if (modalKind === 'semester') {
        payload = {
          academic_year_id: Number(formState.academic_year_id),
          number: Number(formState.number),
          label: formState.label?.trim(),
          start_date: formState.start_date,
          end_date: formState.end_date,
          is_current: Boolean(formState.is_current),
        };
      } else if (modalKind === 'section') {
        payload = {
          course_id: Number(formState.course_id),
          semester_id: formState.semester_id ? Number(formState.semester_id) : null,
          name: formState.name?.trim(),
          room: formState.room?.trim() || '',
          capacity: Number(formState.capacity),
        };
      } else if (modalKind === 'faculty') {
        payload = {
          employee_code: formState.employee_code?.trim(),
          name: formState.name?.trim(),
          email: formState.email?.trim(),
          department_id: formState.department_id ? Number(formState.department_id) : null,
          designation: formState.designation?.trim() || 'Assistant Professor',
          phone: formState.phone?.trim() || '',
        };
      } else if (modalKind === 'assignment') {
        payload = {
          faculty_id: Number(formState.faculty_id),
          subject_id: Number(formState.subject_id),
          section_id: formState.section_id ? Number(formState.section_id) : null,
          academic_year_id: formState.academic_year_id ? Number(formState.academic_year_id) : null,
        };
      }

      const url = editingItem ? `${endpoint}/${editingItem.id}` : endpoint;
      await apiFetch(url, {
        method: editingItem ? 'PUT' : 'POST',
        body: payload,
        accessToken,
      });

      setFeedback({
        type: 'success',
        message: editingItem ? 'Record updated.' : 'Record created.',
      });
      closeModal();
      await loadAll();
    } catch (err) {
      setFormError(err?.message || 'Unable to save record. Check all fields and try again.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleArchive(kind, item) {
    const endpoint = getEndpointForKind(kind);
    const nextArchived = !item.archived;
    try {
      await apiFetch(`${endpoint}/${item.id}`, {
        method: 'PUT',
        body: { archived: nextArchived },
        accessToken,
      });
      setFeedback({
        type: 'success',
        message: nextArchived ? 'Record archived.' : 'Record restored.',
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to update archive status.',
      });
    }
  }

  async function handleDeleteAssignment(assignmentId) {
    try {
      await apiFetch(`/api/faculty-assignments/${assignmentId}`, {
        method: 'DELETE',
        accessToken,
      });
      setFeedback({ type: 'success', message: 'Faculty assignment removed.' });
      await loadAll();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Unable to remove faculty assignment.',
      });
    }
  }

  function renderPrimaryAction() {
    if (!isAdmin) {
      return null;
    }
    const actionMap = {
      departments: { kind: 'department', label: 'Add Department' },
      courses: { kind: 'course', label: 'Add Course' },
      subjects: { kind: 'subject', label: 'Add Subject' },
      years: { kind: 'year', label: 'Add Academic Year' },
      sections: { kind: 'section', label: 'Add Section' },
      faculty: { kind: 'faculty', label: 'Add Faculty' },
    };
    const cfg = actionMap[activeTab];
    return (
      <div className="sis-page-head__actions">
        {activeTab === 'years' && (
          <button
            type="button"
            className="smd-btn smd-btn--secondary smd-btn--sm"
            onClick={() => openCreateModal('semester')}
            disabled={years.length === 0}
          >
            <Plus size={15} aria-hidden="true" />
            <span>Add Semester</span>
          </button>
        )}
        {activeTab === 'faculty' && (
          <button
            type="button"
            className="smd-btn smd-btn--secondary smd-btn--sm"
            onClick={() => openCreateModal('assignment')}
            disabled={faculty.length === 0 || subjects.length === 0}
          >
            <Plus size={15} aria-hidden="true" />
            <span>Assign Subject</span>
          </button>
        )}
        <button
          type="button"
          className="smd-btn smd-btn--primary smd-btn--sm"
          onClick={() => openCreateModal(cfg.kind)}
        >
          <Plus size={15} aria-hidden="true" />
          <span>{cfg.label}</span>
        </button>
      </div>
    );
  }

  function renderStatusBadge(item) {
    return item.archived ? (
      <span className="sis-badge sis-badge--warning">Archived</span>
    ) : (
      <span className="sis-badge sis-badge--success">Active</span>
    );
  }

  function renderRowActions(kind, item) {
    if (!isAdmin) {
      return null;
    }
    return (
      <td className="sis-table__actions-col">
        <div className="sis-table__actions">
          <button
            type="button"
            className="smd-btn smd-btn--secondary smd-btn--sm"
            onClick={() => openEditModal(kind, item)}
            aria-label={`Edit ${item.name || item.label}`}
          >
            <Pencil size={13} aria-hidden="true" />
            <span>Edit</span>
          </button>
          <button
            type="button"
            className="smd-btn smd-btn--secondary smd-btn--sm"
            onClick={() => handleToggleArchive(kind, item)}
            aria-label={item.archived ? 'Restore record' : 'Archive record'}
          >
            {item.archived ? (
              <RotateCcw size={13} aria-hidden="true" />
            ) : (
              <Archive size={13} aria-hidden="true" />
            )}
            <span>{item.archived ? 'Restore' : 'Archive'}</span>
          </button>
        </div>
      </td>
    );
  }

  function renderTabContent() {
    if (loading) {
      return (
        <div className="sis-empty" role="status">
          <span className="smd-spinner smd-spinner--lg" aria-hidden="true" />
          <p className="sis-empty__copy">Loading academic structure records…</p>
        </div>
      );
    }

    if (error) {
      return (
        <div className="smd-banner smd-banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="smd-btn smd-btn--secondary smd-btn--sm" onClick={() => loadAll()}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      );
    }

    if (activeTab === 'departments') {
      const visible = showArchived ? departments : departments.filter((d) => !d.archived);
      if (visible.length === 0) {
        return (
          <div className="sis-empty">
            <h2 className="sis-empty__title">No departments found</h2>
            <p className="sis-empty__copy">
              {isAdmin ? 'Create your first department to organize courses and subjects.' : 'No active departments are listed yet.'}
            </p>
          </div>
        );
      }
      return (
        <div className="sis-table-wrap">
          <table className="sis-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th>Head</th>
                <th>Status</th>
                {isAdmin && <th className="sis-table__actions-col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((dept) => (
                <tr key={dept.id}>
                  <td><span className="sis-code-chip">{dept.code}</span></td>
                  <td>
                    <strong>{dept.name}</strong>
                    {dept.description && <div className="sis-table__muted">{dept.description}</div>}
                  </td>
                  <td>{dept.head_name || 'Unassigned'}</td>
                  <td>{renderStatusBadge(dept)}</td>
                  {renderRowActions('department', dept)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    if (activeTab === 'courses') {
      const visible = showArchived ? courses : courses.filter((c) => !c.archived);
      if (visible.length === 0) {
        return (
          <div className="sis-empty">
            <h2 className="sis-empty__title">No courses found</h2>
            <p className="sis-empty__copy">Courses link departments to class sections and subjects.</p>
          </div>
        );
      }
      return (
        <div className="sis-table-wrap">
          <table className="sis-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Course</th>
                <th>Department</th>
                <th className="sis-table__num">Duration</th>
                <th className="sis-table__num">Semesters</th>
                <th>Status</th>
                {isAdmin && <th className="sis-table__actions-col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((course) => (
                <tr key={course.id}>
                  <td><span className="sis-code-chip">{course.code}</span></td>
                  <td><strong>{course.name}</strong></td>
                  <td>{course.department_name || deptMap.get(Number(course.department_id))?.name || 'Unknown'}</td>
                  <td className="sis-table__num">{course.duration_years} yrs</td>
                  <td className="sis-table__num">{course.total_semesters}</td>
                  <td>{renderStatusBadge(course)}</td>
                  {renderRowActions('course', course)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    if (activeTab === 'subjects') {
      const visible = showArchived ? subjects : subjects.filter((s) => !s.archived);
      if (visible.length === 0) {
        return (
          <div className="sis-empty">
            <h2 className="sis-empty__title">No subjects found</h2>
            <p className="sis-empty__copy">Add subjects to enable attendance, assessments, and timetable scheduling.</p>
          </div>
        );
      }
      return (
        <div className="sis-table-wrap">
          <table className="sis-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Subject</th>
                <th>Department</th>
                <th>Course</th>
                <th className="sis-table__num">Semester</th>
                <th className="sis-table__num">Credits</th>
                <th>Status</th>
                {isAdmin && <th className="sis-table__actions-col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((sub) => (
                <tr key={sub.id}>
                  <td><span className="sis-code-chip">{sub.code}</span></td>
                  <td><strong>{sub.name}</strong></td>
                  <td>{sub.department_name || deptMap.get(Number(sub.department_id))?.name || 'Unknown'}</td>
                  <td>{sub.course_name || courseMap.get(Number(sub.course_id))?.name || 'Shared'}</td>
                  <td className="sis-table__num">Sem {sub.semester_number}</td>
                  <td className="sis-table__num">{sub.credits}</td>
                  <td>{renderStatusBadge(sub)}</td>
                  {renderRowActions('subject', sub)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    if (activeTab === 'years') {
      const visibleYears = showArchived ? years : years.filter((y) => !y.archived);
      return (
        <div className="sis-page">
          <section className="sis-panel" aria-labelledby="sis-years-heading">
            <div className="sis-panel__head">
              <div>
                <h2 id="sis-years-heading" className="sis-panel__title">Academic Years</h2>
                <p className="sis-panel__subtitle">Defines the active term range used across attendance, marks, and fees.</p>
              </div>
            </div>
            {visibleYears.length === 0 ? (
              <p className="sis-muted">No academic years configured yet.</p>
            ) : (
              <div className="sis-table-wrap">
                <table className="sis-table">
                  <thead>
                    <tr>
                      <th>Label</th>
                      <th>Start Date</th>
                      <th>End Date</th>
                      <th>Current</th>
                      <th>Status</th>
                      {isAdmin && <th className="sis-table__actions-col">Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleYears.map((yr) => (
                      <tr key={yr.id}>
                        <td><strong>{yr.label}</strong></td>
                        <td>{formatDate(yr.start_date)}</td>
                        <td>{formatDate(yr.end_date)}</td>
                        <td>
                          {yr.is_current ? (
                            <span className="sis-badge sis-badge--accent">Current</span>
                          ) : (
                            <span className="sis-table__muted">No</span>
                          )}
                        </td>
                        <td>{renderStatusBadge(yr)}</td>
                        {renderRowActions('year', yr)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="sis-panel" aria-labelledby="sis-semesters-heading">
            <div className="sis-panel__head">
              <div>
                <h2 id="sis-semesters-heading" className="sis-panel__title">Semesters</h2>
                <p className="sis-panel__subtitle">Semester schedules attached to academic years.</p>
              </div>
            </div>
            {semesters.length === 0 ? (
              <p className="sis-muted">No semesters recorded yet.</p>
            ) : (
              <div className="sis-table-wrap">
                <table className="sis-table">
                  <thead>
                    <tr>
                      <th>Label</th>
                      <th>Academic Year</th>
                      <th className="sis-table__num">Number</th>
                      <th>Start Date</th>
                      <th>End Date</th>
                      <th>Current</th>
                    </tr>
                  </thead>
                  <tbody>
                    {semesters.map((sem) => (
                      <tr key={sem.id}>
                        <td><strong>{sem.label}</strong></td>
                        <td>{yearMap.get(Number(sem.academic_year_id))?.label || `Year #${sem.academic_year_id}`}</td>
                        <td className="sis-table__num">{sem.number}</td>
                        <td>{formatDate(sem.start_date)}</td>
                        <td>{formatDate(sem.end_date)}</td>
                        <td>
                          {sem.is_current ? (
                            <span className="sis-badge sis-badge--accent">Current</span>
                          ) : (
                            <span className="sis-table__muted">No</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      );
    }

    if (activeTab === 'sections') {
      const visible = showArchived ? sections : sections.filter((s) => !s.archived);
      if (visible.length === 0) {
        return (
          <div className="sis-empty">
            <h2 className="sis-empty__title">No class sections found</h2>
            <p className="sis-empty__copy">Sections group students by course, semester, room, and capacity.</p>
          </div>
        );
      }
      return (
        <div className="sis-table-wrap">
          <table className="sis-table">
            <thead>
              <tr>
                <th>Section</th>
                <th>Course</th>
                <th>Semester</th>
                <th>Room</th>
                <th className="sis-table__num">Capacity</th>
                <th>Status</th>
                {isAdmin && <th className="sis-table__actions-col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((sec) => (
                <tr key={sec.id}>
                  <td><strong>{sec.name}</strong></td>
                  <td>{sec.course_name || courseMap.get(Number(sec.course_id))?.name || 'Unknown'}</td>
                  <td>{semesterMap.get(Number(sec.semester_id))?.label || 'General'}</td>
                  <td>{sec.room || 'TBA'}</td>
                  <td className="sis-table__num">{sec.capacity}</td>
                  <td>{renderStatusBadge(sec)}</td>
                  {renderRowActions('section', sec)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    const visibleFaculty = showArchived ? faculty : faculty.filter((f) => !f.archived);
    return (
      <div className="sis-page">
        <section className="sis-panel" aria-labelledby="sis-faculty-list-heading">
          <div className="sis-panel__head">
            <div>
              <h2 id="sis-faculty-list-heading" className="sis-panel__title">Faculty Directory</h2>
              <p className="sis-panel__subtitle">Teaching staff profiles linked to departments.</p>
            </div>
          </div>
          {visibleFaculty.length === 0 ? (
            <p className="sis-muted">No faculty profiles listed yet.</p>
          ) : (
            <div className="sis-table-wrap">
              <table className="sis-table">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Department</th>
                    <th>Designation</th>
                    <th>Email</th>
                    <th>Status</th>
                    {isAdmin && <th className="sis-table__actions-col">Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {visibleFaculty.map((f) => (
                    <tr key={f.id}>
                      <td><span className="sis-code-chip">{f.employee_code}</span></td>
                      <td><strong>{f.name}</strong></td>
                      <td>{f.department_name || deptMap.get(Number(f.department_id))?.name || 'Unassigned'}</td>
                      <td>{f.designation}</td>
                      <td>{f.email}</td>
                      <td>{renderStatusBadge(f)}</td>
                      {renderRowActions('faculty', f)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="sis-panel" aria-labelledby="sis-assignments-heading">
          <div className="sis-panel__head">
            <div>
              <h2 id="sis-assignments-heading" className="sis-panel__title">Faculty Subject Assignments</h2>
              <p className="sis-panel__subtitle">Maps faculty members to subjects and class sections.</p>
            </div>
          </div>
          {assignments.length === 0 ? (
            <p className="sis-muted">No faculty subject assignments recorded yet.</p>
          ) : (
            <div className="sis-table-wrap">
              <table className="sis-table">
                <thead>
                  <tr>
                    <th>Faculty</th>
                    <th>Subject</th>
                    <th>Section</th>
                    <th>Academic Year</th>
                    {isAdmin && <th className="sis-table__actions-col">Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {assignments.map((a) => (
                    <tr key={a.id}>
                      <td>{a.faculty_name || facultyMap.get(Number(a.faculty_id))?.name || `Faculty #${a.faculty_id}`}</td>
                      <td>{a.subject_name || subjectMap.get(Number(a.subject_id))?.name || `Subject #${a.subject_id}`}</td>
                      <td>{a.section_name || sectionMap.get(Number(a.section_id))?.name || 'All sections'}</td>
                      <td>{yearMap.get(Number(a.academic_year_id))?.label || 'Not specified'}</td>
                      {isAdmin && (
                        <td className="sis-table__actions-col">
                          <button
                            type="button"
                            className="smd-btn smd-btn--danger-ghost smd-btn--sm"
                            onClick={() => handleDeleteAssignment(a.id)}
                          >
                            Remove
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  function renderModalFields() {
    const setField = (key) => (e) => {
      const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      setFormState((prev) => ({ ...prev, [key]: value }));
    };

    if (modalKind === 'department') {
      return (
        <div className="sis-form-grid">
          <div className="smd-field">
            <label htmlFor="dept-code" className="sis-label">Code</label>
            <input id="dept-code" className="sis-input" required maxLength={20} value={formState.code || ''} onChange={setField('code')} />
          </div>
          <div className="smd-field">
            <label htmlFor="dept-name" className="sis-label">Department Name</label>
            <input id="dept-name" className="sis-input" required maxLength={120} value={formState.name || ''} onChange={setField('name')} />
          </div>
          <div className="smd-field sis-form-span-2">
            <label htmlFor="dept-head" className="sis-label">Head of Department</label>
            <input id="dept-head" className="sis-input" maxLength={120} value={formState.head_name || ''} onChange={setField('head_name')} />
          </div>
          <div className="smd-field sis-form-span-2">
            <label htmlFor="dept-desc" className="sis-label">Description</label>
            <textarea id="dept-desc" className="sis-textarea" maxLength={500} value={formState.description || ''} onChange={setField('description')} />
          </div>
        </div>
      );
    }

    if (modalKind === 'course') {
      return (
        <div className="sis-form-grid">
          <div className="smd-field">
            <label htmlFor="course-code" className="sis-label">Code</label>
            <input id="course-code" className="sis-input" required maxLength={20} value={formState.code || ''} onChange={setField('code')} />
          </div>
          <div className="smd-field">
            <label htmlFor="course-name" className="sis-label">Course Name</label>
            <input id="course-name" className="sis-input" required maxLength={120} value={formState.name || ''} onChange={setField('name')} />
          </div>
          <div className="smd-field sis-form-span-2">
            <label htmlFor="course-dept" className="sis-label">Department</label>
            <select id="course-dept" className="sis-select" required value={formState.department_id || ''} onChange={setField('department_id')}>
              <option value="">Select department</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div className="smd-field">
            <label htmlFor="course-years" className="sis-label">Duration (Years)</label>
            <input id="course-years" className="sis-input" type="number" min={1} max={6} required value={formState.duration_years || ''} onChange={setField('duration_years')} />
          </div>
          <div className="smd-field">
            <label htmlFor="course-sems" className="sis-label">Total Semesters</label>
            <input id="course-sems" className="sis-input" type="number" min={1} max={12} required value={formState.total_semesters || ''} onChange={setField('total_semesters')} />
          </div>
        </div>
      );
    }

    if (modalKind === 'subject') {
      return (
        <div className="sis-form-grid">
          <div className="smd-field">
            <label htmlFor="sub-code" className="sis-label">Code</label>
            <input id="sub-code" className="sis-input" required maxLength={24} value={formState.code || ''} onChange={setField('code')} />
          </div>
          <div className="smd-field">
            <label htmlFor="sub-name" className="sis-label">Subject Name</label>
            <input id="sub-name" className="sis-input" required maxLength={120} value={formState.name || ''} onChange={setField('name')} />
          </div>
          <div className="smd-field">
            <label htmlFor="sub-dept" className="sis-label">Department</label>
            <select id="sub-dept" className="sis-select" required value={formState.department_id || ''} onChange={setField('department_id')}>
              <option value="">Select department</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div className="smd-field">
            <label htmlFor="sub-course" className="sis-label">Course</label>
            <select id="sub-course" className="sis-select" value={formState.course_id || ''} onChange={setField('course_id')}>
              <option value="">Shared across courses</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="smd-field">
            <label htmlFor="sub-sem" className="sis-label">Semester Number</label>
            <input id="sub-sem" className="sis-input" type="number" min={1} max={12} required value={formState.semester_number || ''} onChange={setField('semester_number')} />
          </div>
          <div className="smd-field">
            <label htmlFor="sub-credits" className="sis-label">Credits</label>
            <input id="sub-credits" className="sis-input" type="number" step="0.5" min={0.5} max={12} required value={formState.credits || ''} onChange={setField('credits')} />
          </div>
        </div>
      );
    }

    if (modalKind === 'year') {
      return (
        <div className="sis-form-grid">
          <div className="smd-field sis-form-span-2">
            <label htmlFor="yr-label" className="sis-label">Label (e.g. 2026-2027)</label>
            <input id="yr-label" className="sis-input" required maxLength={40} value={formState.label || ''} onChange={setField('label')} />
          </div>
          <div className="smd-field">
            <label htmlFor="yr-start" className="sis-label">Start Date</label>
            <input id="yr-start" className="sis-input" type="date" required value={formState.start_date || ''} onChange={setField('start_date')} />
          </div>
          <div className="smd-field">
            <label htmlFor="yr-end" className="sis-label">End Date</label>
            <input id="yr-end" className="sis-input" type="date" required value={formState.end_date || ''} onChange={setField('end_date')} />
          </div>
          <label className="sis-checkbox-row sis-form-span-2">
            <input type="checkbox" checked={Boolean(formState.is_current)} onChange={setField('is_current')} />
            <span>Mark as current academic year</span>
          </label>
        </div>
      );
    }

    if (modalKind === 'semester') {
      return (
        <div className="sis-form-grid">
          <div className="smd-field">
            <label htmlFor="sem-yr" className="sis-label">Academic Year</label>
            <select id="sem-yr" className="sis-select" required value={formState.academic_year_id || ''} onChange={setField('academic_year_id')}>
              <option value="">Select year</option>
              {years.map((y) => <option key={y.id} value={y.id}>{y.label}</option>)}
            </select>
          </div>
          <div className="smd-field">
            <label htmlFor="sem-num" className="sis-label">Semester Number</label>
            <input id="sem-num" className="sis-input" type="number" min={1} max={12} required value={formState.number || ''} onChange={setField('number')} />
          </div>
          <div className="smd-field sis-form-span-2">
            <label htmlFor="sem-label" className="sis-label">Label</label>
            <input id="sem-label" className="sis-input" required maxLength={60} value={formState.label || ''} onChange={setField('label')} />
          </div>
          <div className="smd-field">
            <label htmlFor="sem-start" className="sis-label">Start Date</label>
            <input id="sem-start" className="sis-input" type="date" required value={formState.start_date || ''} onChange={setField('start_date')} />
          </div>
          <div className="smd-field">
            <label htmlFor="sem-end" className="sis-label">End Date</label>
            <input id="sem-end" className="sis-input" type="date" required value={formState.end_date || ''} onChange={setField('end_date')} />
          </div>
          <label className="sis-checkbox-row sis-form-span-2">
            <input type="checkbox" checked={Boolean(formState.is_current)} onChange={setField('is_current')} />
            <span>Mark as current semester</span>
          </label>
        </div>
      );
    }

    if (modalKind === 'section') {
      return (
        <div className="sis-form-grid">
          <div className="smd-field">
            <label htmlFor="sec-course" className="sis-label">Course</label>
            <select id="sec-course" className="sis-select" required value={formState.course_id || ''} onChange={setField('course_id')}>
              <option value="">Select course</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="smd-field">
            <label htmlFor="sec-sem" className="sis-label">Semester</label>
            <select id="sec-sem" className="sis-select" value={formState.semester_id || ''} onChange={setField('semester_id')}>
              <option value="">General</option>
              {semesters.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>
          <div className="smd-field">
            <label htmlFor="sec-name" className="sis-label">Section Name</label>
            <input id="sec-name" className="sis-input" required maxLength={40} value={formState.name || ''} onChange={setField('name')} />
          </div>
          <div className="smd-field">
            <label htmlFor="sec-room" className="sis-label">Room</label>
            <input id="sec-room" className="sis-input" maxLength={40} value={formState.room || ''} onChange={setField('room')} />
          </div>
          <div className="smd-field">
            <label htmlFor="sec-cap" className="sis-label">Capacity</label>
            <input id="sec-cap" className="sis-input" type="number" min={1} max={500} required value={formState.capacity || ''} onChange={setField('capacity')} />
          </div>
        </div>
      );
    }

    if (modalKind === 'faculty') {
      return (
        <div className="sis-form-grid">
          <div className="smd-field">
            <label htmlFor="fac-code" className="sis-label">Employee Code</label>
            <input id="fac-code" className="sis-input" required maxLength={30} value={formState.employee_code || ''} onChange={setField('employee_code')} />
          </div>
          <div className="smd-field">
            <label htmlFor="fac-name" className="sis-label">Full Name</label>
            <input id="fac-name" className="sis-input" required maxLength={120} value={formState.name || ''} onChange={setField('name')} />
          </div>
          <div className="smd-field">
            <label htmlFor="fac-email" className="sis-label">Email</label>
            <input id="fac-email" className="sis-input" type="email" required maxLength={150} value={formState.email || ''} onChange={setField('email')} />
          </div>
          <div className="smd-field">
            <label htmlFor="fac-dept" className="sis-label">Department</label>
            <select id="fac-dept" className="sis-select" value={formState.department_id || ''} onChange={setField('department_id')}>
              <option value="">Unassigned</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div className="smd-field">
            <label htmlFor="fac-desig" className="sis-label">Designation</label>
            <input id="fac-desig" className="sis-input" maxLength={80} value={formState.designation || ''} onChange={setField('designation')} />
          </div>
          <div className="smd-field">
            <label htmlFor="fac-phone" className="sis-label">Phone</label>
            <input id="fac-phone" className="sis-input" maxLength={40} value={formState.phone || ''} onChange={setField('phone')} />
          </div>
        </div>
      );
    }

    return (
      <div className="sis-form-grid">
        <div className="smd-field">
          <label htmlFor="asgn-fac" className="sis-label">Faculty</label>
          <select id="asgn-fac" className="sis-select" required value={formState.faculty_id || ''} onChange={setField('faculty_id')}>
            <option value="">Select faculty</option>
            {faculty.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </div>
        <div className="smd-field">
          <label htmlFor="asgn-sub" className="sis-label">Subject</label>
          <select id="asgn-sub" className="sis-select" required value={formState.subject_id || ''} onChange={setField('subject_id')}>
            <option value="">Select subject</option>
            {subjects.map((s) => <option key={s.id} value={s.id}>{s.code} - {s.name}</option>)}
          </select>
        </div>
        <div className="smd-field">
          <label htmlFor="asgn-sec" className="sis-label">Section (optional)</label>
          <select id="asgn-sec" className="sis-select" value={formState.section_id || ''} onChange={setField('section_id')}>
            <option value="">All sections</option>
            {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div className="smd-field">
          <label htmlFor="asgn-yr" className="sis-label">Academic Year (optional)</label>
          <select id="asgn-yr" className="sis-select" value={formState.academic_year_id || ''} onChange={setField('academic_year_id')}>
            <option value="">Not specified</option>
            {years.map((y) => <option key={y.id} value={y.id}>{y.label}</option>)}
          </select>
        </div>
      </div>
    );
  }

  return (
    <div className="sis-page">
      <header className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">Academic Structure</h1>
          <p className="sis-page-head__subtitle">
            {isAdmin
              ? 'Manage departments, courses, subjects, academic years, semesters, sections, and faculty assignments.'
              : 'Read-only view of departments, courses, subjects, schedules, and faculty assignments.'}
          </p>
        </div>
        {renderPrimaryAction()}
      </header>

      {feedback && (
        <div
          className={`smd-banner ${feedback.type === 'error' ? 'smd-banner--error' : 'smd-banner--success'}`}
          role={feedback.type === 'error' ? 'alert' : 'status'}
        >
          <span>{feedback.message}</span>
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

      <div className="sis-toolbar">
        <div className="sis-tabs" role="tablist" aria-label="Academic structure sections">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                className={selected ? 'sis-tab sis-tab--active' : 'sis-tab'}
                onClick={() => setActiveTab(tab.id)}
              >
                <Icon size={15} aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <label className="sis-checkbox-row sis-no-print">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          <span>Show archived</span>
        </label>
      </div>

      {renderTabContent()}

      {modalOpen && (
        <div className="smd-modal-backdrop" role="presentation" onClick={closeModal}>
          <div
            className="smd-modal sis-modal-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sis-acad-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="smd-modal__header">
              <h2 id="sis-acad-modal-title" className="smd-modal__title">
                {editingItem ? `Edit ${modalKind}` : `Add ${modalKind}`}
              </h2>
              <button
                type="button"
                className="smd-icon-btn"
                onClick={closeModal}
                aria-label="Close dialog"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <form className="smd-modal__body" onSubmit={handleSave}>
              {formError && (
                <div className="smd-banner smd-banner--error" role="alert">
                  <span>{formError}</span>
                </div>
              )}
              {renderModalFields()}
              <div className="smd-modal__footer">
                <button type="button" className="smd-btn smd-btn--secondary" onClick={closeModal}>
                  Cancel
                </button>
                <button type="submit" className="smd-btn smd-btn--primary" disabled={submitting}>
                  {submitting ? 'Saving…' : editingItem ? 'Save changes' : 'Create'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
