const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Validates Student form input against required fields, max lengths, and duplicate emails.
 * When editing an existing student, pass excludeId so their own email does not fail uniqueness.
 */
export function validateStudent(values = {}, existingStudents = [], excludeId = null) {
  const errors = {};
  const name = typeof values.name === 'string' ? values.name.trim() : '';
  const email = typeof values.email === 'string' ? values.email.trim() : '';
  const department = typeof values.department === 'string' ? values.department.trim() : '';
  const phone = typeof values.phone === 'string' ? values.phone.trim() : '';
  const username = typeof values.username === 'string' ? values.username.trim() : '';
  const city = typeof values.city === 'string' ? values.city.trim() : '';

  if (!name) {
    errors.name = 'Full name is required.';
  } else if (name.length > 100) {
    errors.name = 'Full name must be 100 characters or fewer.';
  }

  if (!email) {
    errors.email = 'Email address is required.';
  } else if (email.length > 150) {
    errors.email = 'Email address must be 150 characters or fewer.';
  } else if (!EMAIL_REGEX.test(email)) {
    errors.email = 'Enter a valid email address.';
  } else {
    const normalizedEmail = email.toLowerCase();
    const hasExcludeId =
      excludeId !== null &&
      excludeId !== undefined &&
      excludeId !== '' &&
      Number.isFinite(Number(excludeId));

    const isDuplicate =
      Array.isArray(existingStudents) &&
      existingStudents.some((student) => {
        if (hasExcludeId && Number(student?.id) === Number(excludeId)) {
          return false;
        }
        return (
          typeof student?.email === 'string' &&
          student.email.trim().toLowerCase() === normalizedEmail
        );
      });

    if (isDuplicate) {
      errors.email = 'A student with this email already exists.';
    }
  }

  if (!department) {
    errors.department = 'Department is required.';
  } else if (department.length > 100) {
    errors.department = 'Department must be 100 characters or fewer.';
  }

  if (phone.length > 40) {
    errors.phone = 'Phone number must be 40 characters or fewer.';
  }

  if (username.length > 50) {
    errors.username = 'Username must be 50 characters or fewer.';
  }

  if (city.length > 100) {
    errors.city = 'City must be 100 characters or fewer.';
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
  };
}

/**
 * Returns up to two uppercase initials from a student's name for avatar badges.
 */
export function getInitials(name = '') {
  if (typeof name !== 'string') {
    return '?';
  }

  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return '?';
  }

  return words
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join('');
}
