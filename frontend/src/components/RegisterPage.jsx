import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import AuthLayout from './AuthLayout';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD_LENGTH = 8;

function getFriendlyRegisterError(message) {
  const text = typeof message === 'string' ? message.trim() : '';

  if (/already registered|already exists/i.test(text)) {
    return 'An account with this email already exists. Try signing in instead.';
  }

  if (/failed to fetch|network/i.test(text)) {
    return 'Unable to reach the authentication service. Check your connection and try again.';
  }

  return text || 'Unable to create your account. Please try again.';
}

export default function RegisterPage() {
  const { signUp, isSupabaseAuthConfigured } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [verificationEmail, setVerificationEmail] = useState('');

  const fullNameRef = useRef(null);
  const emailRef = useRef(null);
  const passwordRef = useRef(null);
  const confirmPasswordRef = useRef(null);

  function validate() {
    const nextErrors = {};
    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();

    if (!trimmedName) {
      nextErrors.fullName = 'Full name is required.';
    } else if (trimmedName.length > 100) {
      nextErrors.fullName = 'Full name must be 100 characters or fewer.';
    }

    if (!trimmedEmail) {
      nextErrors.email = 'Email address is required.';
    } else if (trimmedEmail.length > 150) {
      nextErrors.email = 'Email address must be 150 characters or fewer.';
    } else if (!EMAIL_REGEX.test(trimmedEmail)) {
      nextErrors.email = 'Enter a valid email address.';
    }

    if (!password) {
      nextErrors.password = 'Password is required.';
    } else if (password.length < MIN_PASSWORD_LENGTH) {
      nextErrors.password = `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
    }

    if (!confirmPassword) {
      nextErrors.confirmPassword = 'Confirm your password.';
    } else if (confirmPassword !== password) {
      nextErrors.confirmPassword = 'Passwords do not match.';
    }

    return nextErrors;
  }

  function focusFirstInvalid(fieldErrors) {
    if (fieldErrors.fullName) {
      fullNameRef.current?.focus();
    } else if (fieldErrors.email) {
      emailRef.current?.focus();
    } else if (fieldErrors.password) {
      passwordRef.current?.focus();
    } else if (fieldErrors.confirmPassword) {
      confirmPasswordRef.current?.focus();
    }
  }

  function clearFieldError(field) {
    if (errors[field]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    if (submitError) {
      setSubmitError('');
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();

    if (isSubmitting || !isSupabaseAuthConfigured) {
      return;
    }

    setSubmitError('');

    const validationErrors = validate();
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      focusFirstInvalid(validationErrors);
      return;
    }

    setIsSubmitting(true);
    try {
      const trimmedEmail = email.trim();
      const result = await signUp({
        fullName: fullName.trim(),
        email: trimmedEmail,
        password,
      });

      if (result?.ok) {
        if (result.needsVerification) {
          setVerificationEmail(trimmedEmail);
          return;
        }
        navigate('/dashboard', { replace: true });
        return;
      }

      setSubmitError(getFriendlyRegisterError(result?.error));
    } catch (err) {
      setSubmitError(getFriendlyRegisterError(err?.message));
    } finally {
      setIsSubmitting(false);
    }
  }

  if (verificationEmail) {
    return (
      <AuthLayout
        title="Check your email"
        subtitle="Confirm your email address to activate your account."
      >
        <div className="smd-auth-status" role="status" aria-live="polite">
          <div className="smd-auth-status__icon smd-auth-status__icon--success">
            <CheckCircle2 size={24} aria-hidden="true" />
          </div>
          <p className="smd-auth-status__text">
            We sent a verification link to <strong>{verificationEmail}</strong>. Open the link in
            that message, then return here to sign in.
          </p>
          <p className="smd-field__hint">
            If you do not see the email after a few minutes, check your spam folder.
          </p>
          <Link to="/login" className="smd-btn smd-btn--primary smd-btn--block">
            Back to sign in
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Create account"
      subtitle="Register to view your student record."
      footer={
        <p className="smd-auth-footer-text">
          Already have an account?{' '}
          <Link to="/login" className="smd-auth-link">
            Sign in
          </Link>
        </p>
      }
    >
      {!isSupabaseAuthConfigured && (
        <div className="smd-banner smd-banner--error" role="alert">
          <div className="smd-banner__content">
            <AlertCircle size={18} aria-hidden="true" />
            <span>
              Supabase authentication is not configured. Set the required environment variables to
              create an account.
            </span>
          </div>
        </div>
      )}

      {submitError && (
        <div className="smd-banner smd-banner--error" role="alert">
          <div className="smd-banner__content">
            <AlertCircle size={18} aria-hidden="true" />
            <span>{submitError}</span>
          </div>
        </div>
      )}

      <form className="smd-auth-form" onSubmit={handleSubmit} noValidate>
        <div className="smd-field">
          <label htmlFor="register-full-name" className="smd-field__label">
            Full name
          </label>
          <input
            ref={fullNameRef}
            id="register-full-name"
            name="fullName"
            type="text"
            autoComplete="name"
            placeholder="Ada Lovelace"
            value={fullName}
            onChange={(event) => {
              setFullName(event.target.value);
              clearFieldError('fullName');
            }}
            disabled={isSubmitting || !isSupabaseAuthConfigured}
            className={errors.fullName ? 'smd-input smd-input--error' : 'smd-input'}
            aria-invalid={Boolean(errors.fullName)}
            aria-describedby={errors.fullName ? 'register-full-name-error' : undefined}
          />
          {errors.fullName && (
            <p id="register-full-name-error" className="smd-field__error" role="alert">
              {errors.fullName}
            </p>
          )}
        </div>

        <div className="smd-field">
          <label htmlFor="register-email" className="smd-field__label">
            Email address
          </label>
          <input
            ref={emailRef}
            id="register-email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="name@university.edu"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              clearFieldError('email');
            }}
            disabled={isSubmitting || !isSupabaseAuthConfigured}
            className={errors.email ? 'smd-input smd-input--error' : 'smd-input'}
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? 'register-email-error' : undefined}
          />
          {errors.email && (
            <p id="register-email-error" className="smd-field__error" role="alert">
              {errors.email}
            </p>
          )}
        </div>

        <div className="smd-field">
          <label htmlFor="register-password" className="smd-field__label">
            Password
          </label>
          <div className="smd-password-wrap">
            <input
              ref={passwordRef}
              id="register-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="At least 8 characters"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                clearFieldError('password');
              }}
              disabled={isSubmitting || !isSupabaseAuthConfigured}
              className={
                errors.password
                  ? 'smd-input smd-input--password smd-input--error'
                  : 'smd-input smd-input--password'
              }
              aria-invalid={Boolean(errors.password)}
              aria-describedby={errors.password ? 'register-password-error' : undefined}
            />
            <button
              type="button"
              className="smd-password-toggle"
              onClick={() => setShowPassword((prev) => !prev)}
              disabled={isSubmitting || !isSupabaseAuthConfigured}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
            >
              {showPassword ? (
                <EyeOff size={18} strokeWidth={1.85} aria-hidden="true" />
              ) : (
                <Eye size={18} strokeWidth={1.85} aria-hidden="true" />
              )}
            </button>
          </div>
          {errors.password && (
            <p id="register-password-error" className="smd-field__error" role="alert">
              {errors.password}
            </p>
          )}
        </div>

        <div className="smd-field">
          <label htmlFor="register-confirm-password" className="smd-field__label">
            Confirm password
          </label>
          <div className="smd-password-wrap">
            <input
              ref={confirmPasswordRef}
              id="register-confirm-password"
              name="confirmPassword"
              type={showConfirmPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Re-enter your password"
              value={confirmPassword}
              onChange={(event) => {
                setConfirmPassword(event.target.value);
                clearFieldError('confirmPassword');
              }}
              disabled={isSubmitting || !isSupabaseAuthConfigured}
              className={
                errors.confirmPassword
                  ? 'smd-input smd-input--password smd-input--error'
                  : 'smd-input smd-input--password'
              }
              aria-invalid={Boolean(errors.confirmPassword)}
              aria-describedby={
                errors.confirmPassword ? 'register-confirm-password-error' : undefined
              }
            />
            <button
              type="button"
              className="smd-password-toggle"
              onClick={() => setShowConfirmPassword((prev) => !prev)}
              disabled={isSubmitting || !isSupabaseAuthConfigured}
              aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
              aria-pressed={showConfirmPassword}
            >
              {showConfirmPassword ? (
                <EyeOff size={18} strokeWidth={1.85} aria-hidden="true" />
              ) : (
                <Eye size={18} strokeWidth={1.85} aria-hidden="true" />
              )}
            </button>
          </div>
          {errors.confirmPassword && (
            <p id="register-confirm-password-error" className="smd-field__error" role="alert">
              {errors.confirmPassword}
            </p>
          )}
        </div>

        <p className="smd-field__hint">
          New accounts receive Student (read-only) access by default.
        </p>

        <button
          type="submit"
          className="smd-btn smd-btn--primary smd-btn--block"
          disabled={isSubmitting || !isSupabaseAuthConfigured}
        >
          {isSubmitting && <span className="smd-spinner" aria-hidden="true" />}
          <span>{isSubmitting ? 'Creating account…' : 'Create account'}</span>
        </button>
      </form>
    </AuthLayout>
  );
}
