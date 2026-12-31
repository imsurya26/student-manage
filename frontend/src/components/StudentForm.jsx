import { useEffect, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { validateStudent } from '../utils/validation';

const INITIAL_VALUES = {
  name: '',
  email: '',
  department: '',
  phone: '',
  username: '',
  city: '',
  register_number: '',
  department_id: '',
  course_id: '',
  section_id: '',
  semester_number: '',
  enrollment_date: '',
  status: 'active',
};

const STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
  { value: 'archived', label: 'Archived' },
  { value: 'graduated', label: 'Graduated' },
];

function toIdString(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  return String(value);
}

function toNullableId(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) {
    return null;
  }
  const num = Number(trimmed);
  return Number.isInteger(num) && num > 0 ? num : null;
}

export default function StudentForm({
  isOpen,
  mode = 'create',
  initialStudent = null,
  existingStudents,
  departments = [],
  courses = [],
  sections = [],
  onSubmitStudent,
  onCancel,
  isSubmitting = false,
}) {
  const isEditMode = mode === 'edit' && Boolean(initialStudent);
  const initialStudentId = initialStudent?.id ?? null;
  const syncKey = isOpen ? `${mode}:${initialStudentId ?? 'new'}` : 'closed';

  const [prevSyncKey, setPrevSyncKey] = useState('closed');
  const [values, setValues] = useState(INITIAL_VALUES);
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState('');

  if (syncKey !== prevSyncKey) {
    setPrevSyncKey(syncKey);
    if (isOpen) {
      if (mode === 'edit' && initialStudent) {
        setValues({
          name: initialStudent.name ?? '',
          email: initialStudent.email ?? '',
          department: initialStudent.department ?? '',
          phone: initialStudent.phone ?? '',
          username: initialStudent.username ?? '',
          city: initialStudent.city ?? '',
          register_number: initialStudent.register_number ?? '',
          department_id: toIdString(initialStudent.department_id),
          course_id: toIdString(initialStudent.course_id),
          section_id: toIdString(initialStudent.section_id),
          semester_number: toIdString(initialStudent.semester_number),
          enrollment_date: initialStudent.enrollment_date
            ? String(initialStudent.enrollment_date).slice(0, 10)
            : '',
          status: initialStudent.status || 'active',
        });
      } else {
        setValues(INITIAL_VALUES);
      }
      setErrors({});
      setSubmitError('');
    }
  }

  const nameInputRef = useRef(null);
  const emailInputRef = useRef(null);
  const departmentInputRef = useRef(null);
  const phoneInputRef = useRef(null);
  const usernameInputRef = useRef(null);
  const cityInputRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      nameInputRef.current?.focus();
    }
  }, [isOpen, mode, initialStudentId]);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape' && !isSubmitting) {
        setValues(INITIAL_VALUES);
        setErrors({});
        setSubmitError('');
        onCancel();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, isSubmitting, onCancel]);

  if (!isOpen) {
    return null;
  }

  const activeDepartments = Array.isArray(departments)
    ? departments.filter((dept) => !dept?.archived || String(dept.id) === values.department_id)
    : [];

  const filteredCourses = Array.isArray(courses)
    ? courses.filter((course) => {
        if (course?.archived && String(course.id) !== values.course_id) {
          return false;
        }
        if (values.department_id && course?.department_id !== undefined && course?.department_id !== null) {
          return String(course.department_id) === values.department_id;
        }
        return true;
      })
    : [];

  const filteredSections = Array.isArray(sections)
    ? sections.filter((section) => {
        if (section?.archived && String(section.id) !== values.section_id) {
          return false;
        }
        if (values.course_id && section?.course_id !== undefined && section?.course_id !== null) {
          return String(section.course_id) === values.course_id;
        }
        return true;
      })
    : [];

  function focusFirstInvalidField(fieldErrors) {
    if (fieldErrors.name) {
      nameInputRef.current?.focus();
    } else if (fieldErrors.email) {
      emailInputRef.current?.focus();
    } else if (fieldErrors.department || fieldErrors.department_id) {
      departmentInputRef.current?.focus();
    } else if (fieldErrors.phone) {
      phoneInputRef.current?.focus();
    } else if (fieldErrors.username) {
      usernameInputRef.current?.focus();
    } else if (fieldErrors.city) {
      cityInputRef.current?.focus();
    }
  }

  function handleClose() {
    if (isSubmitting) {
      return;
    }
    setValues(INITIAL_VALUES);
    setErrors({});
    setSubmitError('');
    onCancel();
  }

  function handleBackdropClick(event) {
    if (!isSubmitting && event.target === event.currentTarget) {
      handleClose();
    }
  }

  function clearFieldError(name) {
    if (errors[name]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[name];
        return next;
      });
    }
    if (submitError) {
      setSubmitError('');
    }
  }

  function handleChange(event) {
    const { name, value } = event.target;
    setValues((prev) => {
      const next = { ...prev, [name]: value };
      if (name === 'department_id') {
        const matched = activeDepartments.find((dept) => String(dept.id) === value);
        if (matched) {
          next.department = matched.name || matched.code || '';
        }
        if (prev.course_id) {
          const courseStillValid = courses.some(
            (course) =>
              String(course.id) === prev.course_id &&
              (!value || String(course.department_id) === value)
          );
          if (!courseStillValid) {
            next.course_id = '';
            next.section_id = '';
          }
        }
      }
      if (name === 'course_id' && prev.section_id) {
        const sectionStillValid = sections.some(
          (section) =>
            String(section.id) === prev.section_id &&
            (!value || String(section.course_id) === value)
        );
        if (!sectionStillValid) {
          next.section_id = '';
        }
      }
      return next;
    });

    clearFieldError(name);
    if (name === 'department_id') {
      clearFieldError('department');
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();

    if (isSubmitting) {
      return;
    }

    setSubmitError('');

    const excludeId = isEditMode ? initialStudent.id : null;
    const { isValid, errors: validationErrors } = validateStudent(
      values,
      existingStudents,
      excludeId
    );
    if (!isValid) {
      setErrors(validationErrors);
      focusFirstInvalidField(validationErrors);
      return;
    }

    const payload = {
      name: values.name.trim(),
      email: values.email.trim(),
      department: values.department.trim(),
      phone: values.phone.trim(),
      username: values.username.trim(),
      city: values.city.trim(),
      register_number: values.register_number.trim() || null,
      department_id: toNullableId(values.department_id),
      course_id: toNullableId(values.course_id),
      section_id: toNullableId(values.section_id),
      semester_number: toNullableId(values.semester_number),
      enrollment_date: values.enrollment_date.trim() || null,
      status: values.status || 'active',
    };

    const result = await onSubmitStudent(payload);

    if (result?.ok) {
      setValues(INITIAL_VALUES);
      setErrors({});
      setSubmitError('');
      return;
    }

    const serverErrors =
      result?.errors && typeof result.errors === 'object' ? result.errors : {};
    if (Object.keys(serverErrors).length > 0) {
      setErrors(serverErrors);
      focusFirstInvalidField(serverErrors);
    }

    if (result?.message) {
      setSubmitError(result.message);
    }
  }

  const modalTitle = isEditMode ? 'Edit student' : 'Add student';
  const modalSubtitle = isEditMode
    ? 'Update student identity and academic placement details.'
    : 'Create a new student record in the Student Information System.';
  const submitLabel = isEditMode
    ? isSubmitting
      ? 'Saving…'
      : 'Save changes'
    : isSubmitting
      ? 'Adding…'
      : 'Add student';

  return (
    <div className="smd-modal-backdrop" onClick={handleBackdropClick}>
      <div
        className="smd-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="student-form-title"
      >
        <div className="smd-modal__header">
          <div>
            <h2 id="student-form-title" className="smd-modal__title">
              {modalTitle}
            </h2>
            <p className="smd-modal__subtitle">{modalSubtitle}</p>
          </div>
          <button
            type="button"
            className="smd-modal__close"
            onClick={handleClose}
            disabled={isSubmitting}
            aria-label="Close form"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form className="smd-form" onSubmit={handleSubmit} noValidate>
          <div className="smd-modal__body">
            {submitError && (
              <div className="smd-banner smd-banner--error smd-form__alert" role="alert">
                <div className="smd-banner__content">
                  <AlertCircle size={18} aria-hidden="true" />
                  <span>{submitError}</span>
                </div>
              </div>
            )}

            <div className="smd-form__grid">
              <div className="smd-field">
                <label htmlFor="student-name" className="smd-field__label">
                  Full name <span className="smd-field__required">(required)</span>
                </label>
                <input
                  ref={nameInputRef}
                  id="student-name"
                  name="name"
                  type="text"
                  autoComplete="name"
                  placeholder="e.g. Ada Lovelace"
                  value={values.name}
                  onChange={handleChange}
                  disabled={isSubmitting}
                  className={errors.name ? 'smd-input smd-input--error' : 'smd-input'}
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? 'student-name-error' : undefined}
                />
                {errors.name && (
                  <p id="student-name-error" className="smd-field__error" role="alert">
                    {errors.name}
                  </p>
                )}
              </div>

              <div className="smd-field">
                <label htmlFor="student-register-number" className="smd-field__label">
                  Register number <span className="smd-field__optional">(optional)</span>
                </label>
                <input
                  id="student-register-number"
                  name="register_number"
                  type="text"
                  placeholder="e.g. REG2026-001"
                  value={values.register_number}
                  onChange={handleChange}
                  disabled={isSubmitting}
                  className={errors.register_number ? 'smd-input smd-input--error' : 'smd-input'}
                  aria-invalid={Boolean(errors.register_number)}
                />
                {errors.register_number && (
                  <p className="smd-field__error" role="alert">
                    {errors.register_number}
                  </p>
                )}
              </div>
            </div>

            <div className="smd-field">
              <label htmlFor="student-email" className="smd-field__label">
                Email address <span className="smd-field__required">(required)</span>
              </label>
              <input
                ref={emailInputRef}
                id="student-email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="e.g. ada@university.edu"
                value={values.email}
                onChange={handleChange}
                disabled={isSubmitting}
                className={errors.email ? 'smd-input smd-input--error' : 'smd-input'}
                aria-invalid={Boolean(errors.email)}
                aria-describedby={errors.email ? 'student-email-error' : undefined}
              />
              {errors.email && (
                <p id="student-email-error" className="smd-field__error" role="alert">
                  {errors.email}
                </p>
              )}
            </div>

            {activeDepartments.length > 0 ? (
              <div className="smd-form__grid">
                <div className="smd-field">
                  <label htmlFor="student-department-id" className="smd-field__label">
                    Department <span className="smd-field__required">(required)</span>
                  </label>
                  <select
                    ref={departmentInputRef}
                    id="student-department-id"
                    name="department_id"
                    value={values.department_id}
                    onChange={handleChange}
                    disabled={isSubmitting}
                    className={
                      errors.department || errors.department_id
                        ? 'smd-input smd-input--error'
                        : 'smd-input'
                    }
                    aria-invalid={Boolean(errors.department || errors.department_id)}
                  >
                    <option value="">Select department</option>
                    {activeDepartments.map((dept) => (
                      <option key={dept.id} value={String(dept.id)}>
                        {dept.code ? `${dept.name} (${dept.code})` : dept.name}
                      </option>
                    ))}
                  </select>
                  {(errors.department || errors.department_id) && (
                    <p className="smd-field__error" role="alert">
                      {errors.department || errors.department_id}
                    </p>
                  )}
                </div>

                <div className="smd-field">
                  <label htmlFor="student-department" className="smd-field__label">
                    Department label <span className="smd-field__optional">(auto-filled)</span>
                  </label>
                  <input
                    id="student-department"
                    name="department"
                    type="text"
                    placeholder="e.g. CSE-AI"
                    value={values.department}
                    onChange={handleChange}
                    disabled={isSubmitting}
                    className={errors.department ? 'smd-input smd-input--error' : 'smd-input'}
                  />
                </div>
              </div>
            ) : (
              <div className="smd-field">
                <label htmlFor="student-department" className="smd-field__label">
                  Department <span className="smd-field__required">(required)</span>
                </label>
                <input
                  ref={departmentInputRef}
                  id="student-department"
                  name="department"
                  type="text"
                  placeholder="e.g., CSE-AI"
                  value={values.department}
                  onChange={handleChange}
                  disabled={isSubmitting}
                  className={errors.department ? 'smd-input smd-input--error' : 'smd-input'}
                  aria-invalid={Boolean(errors.department)}
                  aria-describedby={errors.department ? 'student-department-error' : undefined}
                />
                {errors.department && (
                  <p id="student-department-error" className="smd-field__error" role="alert">
                    {errors.department}
                  </p>
                )}
              </div>
            )}

            <div className="smd-form__grid">
              <div className="smd-field">
                <label htmlFor="student-course-id" className="smd-field__label">
                  Course <span className="smd-field__optional">(optional)</span>
                </label>
                <select
                  id="student-course-id"
                  name="course_id"
                  value={values.course_id}
                  onChange={handleChange}
                  disabled={isSubmitting || filteredCourses.length === 0}
                  className="smd-input"
                >
                  <option value="">
                    {filteredCourses.length === 0 ? 'No courses loaded' : 'Select course'}
                  </option>
                  {filteredCourses.map((course) => (
                    <option key={course.id} value={String(course.id)}>
                      {course.code ? `${course.name} (${course.code})` : course.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="smd-field">
                <label htmlFor="student-section-id" className="smd-field__label">
                  Section <span className="smd-field__optional">(optional)</span>
                </label>
                <select
                  id="student-section-id"
                  name="section_id"
                  value={values.section_id}
                  onChange={handleChange}
                  disabled={isSubmitting || filteredSections.length === 0}
                  className="smd-input"
                >
                  <option value="">
                    {filteredSections.length === 0 ? 'No sections loaded' : 'Select section'}
                  </option>
                  {filteredSections.map((section) => (
                    <option key={section.id} value={String(section.id)}>
                      {section.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="smd-form__grid">
              <div className="smd-field">
                <label htmlFor="student-semester-number" className="smd-field__label">
                  Semester <span className="smd-field__optional">(optional)</span>
                </label>
                <select
                  id="student-semester-number"
                  name="semester_number"
                  value={values.semester_number}
                  onChange={handleChange}
                  disabled={isSubmitting}
                  className="smd-input"
                >
                  <option value="">Not assigned</option>
                  {Array.from({ length: 12 }, (_, idx) => idx + 1).map((sem) => (
                    <option key={sem} value={String(sem)}>
                      Semester {sem}
                    </option>
                  ))}
                </select>
              </div>

              <div className="smd-field">
                <label htmlFor="student-enrollment-date" className="smd-field__label">
                  Enrollment date <span className="smd-field__optional">(optional)</span>
                </label>
                <input
                  id="student-enrollment-date"
                  name="enrollment_date"
                  type="date"
                  value={values.enrollment_date}
                  onChange={handleChange}
                  disabled={isSubmitting}
                  className="smd-input"
                />
              </div>
            </div>

            <div className="smd-form__grid">
              <div className="smd-field">
                <label htmlFor="student-status" className="smd-field__label">
                  Status
                </label>
                <select
                  id="student-status"
                  name="status"
                  value={values.status}
                  onChange={handleChange}
                  disabled={isSubmitting}
                  className="smd-input"
                >
                  {STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="smd-field">
                <label htmlFor="student-phone" className="smd-field__label">
                  Phone number <span className="smd-field__optional">(optional)</span>
                </label>
                <input
                  ref={phoneInputRef}
                  id="student-phone"
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  placeholder="e.g. 555-0142"
                  value={values.phone}
                  onChange={handleChange}
                  disabled={isSubmitting}
                  className={errors.phone ? 'smd-input smd-input--error' : 'smd-input'}
                  aria-invalid={Boolean(errors.phone)}
                  aria-describedby={errors.phone ? 'student-phone-error' : undefined}
                />
                {errors.phone && (
                  <p id="student-phone-error" className="smd-field__error" role="alert">
                    {errors.phone}
                  </p>
                )}
              </div>
            </div>

            <div className="smd-form__grid">
              <div className="smd-field">
                <label htmlFor="student-username" className="smd-field__label">
                  Username <span className="smd-field__optional">(optional)</span>
                </label>
                <input
                  ref={usernameInputRef}
                  id="student-username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  placeholder="e.g. alovelace"
                  value={values.username}
                  onChange={handleChange}
                  disabled={isSubmitting}
                  className={errors.username ? 'smd-input smd-input--error' : 'smd-input'}
                  aria-invalid={Boolean(errors.username)}
                  aria-describedby={errors.username ? 'student-username-error' : undefined}
                />
                {errors.username && (
                  <p id="student-username-error" className="smd-field__error" role="alert">
                    {errors.username}
                  </p>
                )}
              </div>

              <div className="smd-field">
                <label htmlFor="student-city" className="smd-field__label">
                  City <span className="smd-field__optional">(optional)</span>
                </label>
                <input
                  ref={cityInputRef}
                  id="student-city"
                  name="city"
                  type="text"
                  autoComplete="address-level2"
                  placeholder="e.g. Krakow"
                  value={values.city}
                  onChange={handleChange}
                  disabled={isSubmitting}
                  className={errors.city ? 'smd-input smd-input--error' : 'smd-input'}
                  aria-invalid={Boolean(errors.city)}
                  aria-describedby={errors.city ? 'student-city-error' : undefined}
                />
                {errors.city && (
                  <p id="student-city-error" className="smd-field__error" role="alert">
                    {errors.city}
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="smd-modal__footer">
            <button
              type="button"
              className="smd-btn smd-btn--secondary"
              onClick={handleClose}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="smd-btn smd-btn--primary"
              disabled={isSubmitting}
            >
              {submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
