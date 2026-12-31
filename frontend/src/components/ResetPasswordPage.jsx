import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import AuthLayout from './AuthLayout';

const MIN_PASSWORD_LENGTH = 8;

export default function ResetPasswordPage() {
  const {
    isRecoveryMode,
    isAuthenticated,
    updatePassword,
    clearRecoveryMode,
    isSupabaseAuthConfigured,
  } = useAuth();
  const navigate = useNavigate();

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isUpdated, setIsUpdated] = useState(false);

  const passwordRef = useRef(null);
  const confirmPasswordRef = useRef(null);

  useEffect(() => {
    if (!isUpdated) {
      return;
    }

    const timerId = setTimeout(() => {
      navigate('/dashboard', { replace: true });
    }, 1800);

    return () => {
      clearTimeout(timerId);
    };
  }, [isUpdated, navigate]);

  function validate() {
    const nextErrors = {};

    if (!password) {
      nextErrors.password = 'New password is required.';
    } else if (password.length < MIN_PASSWORD_LENGTH) {
      nextErrors.password = `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
    }

    if (!confirmPassword) {
      nextErrors.confirmPassword = 'Confirm your new password.';
    } else if (confirmPassword !== password) {
      nextErrors.confirmPassword = 'Passwords do not match.';
    }

    return nextErrors;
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
      if (validationErrors.password) {
        passwordRef.current?.focus();
      } else {
        confirmPasswordRef.current?.focus();
      }
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await updatePassword(password);
      if (result?.ok) {
        if (clearRecoveryMode) {
          clearRecoveryMode();
        }
        setIsUpdated(true);
        return;
      }

      setSubmitError(result?.error || 'Unable to update your password. Please try again.');
    } catch (err) {
      setSubmitError(err?.message || 'Unable to update your password. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  if (isUpdated) {
    return (
      <AuthLayout
        title="Password updated"
        subtitle="Your new password has been saved."
      >
        <div className="smd-auth-status" role="status" aria-live="polite">
          <div className="smd-auth-status__icon smd-auth-status__icon--success">
            <CheckCircle2 size={24} aria-hidden="true" />
          </div>
          <p className="smd-auth-status__text">
            Your password has been updated. Redirecting you to the dashboard…
          </p>
          <Link to="/dashboard" className="smd-btn smd-btn--primary smd-btn--block">
            Go to dashboard
          </Link>
        </div>
      </AuthLayout>
    );
  }

  if (!isRecoveryMode && !isAuthenticated) {
    return (
      <AuthLayout
        title="Reset link expired"
        subtitle="This password reset link is invalid or has expired."
        footer={
          <p className="smd-auth-footer-text">
            Ready to try again?{' '}
            <Link to="/login" className="smd-auth-link">
              Sign in
            </Link>
          </p>
        }
      >
        <div className="smd-auth-status" role="alert">
          <div className="smd-auth-status__icon smd-auth-status__icon--danger">
            <AlertCircle size={24} aria-hidden="true" />
          </div>
          <p className="smd-auth-status__text">
            Request a new password reset email and open the latest link sent to your inbox.
          </p>
          <Link to="/forgot-password" className="smd-btn smd-btn--primary smd-btn--block">
            Request a new reset link
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Set a new password"
      subtitle="Choose a new password with at least 8 characters."
      footer={
        <p className="smd-auth-footer-text">
          <Link to="/dashboard" className="smd-auth-link">
            Return to dashboard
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
              update your password.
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
          <label htmlFor="reset-password" className="smd-field__label">
            New password
          </label>
          <div className="smd-password-wrap">
            <input
              ref={passwordRef}
              id="reset-password"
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
              aria-describedby={errors.password ? 'reset-password-error' : undefined}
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
            <p id="reset-password-error" className="smd-field__error" role="alert">
              {errors.password}
            </p>
          )}
        </div>

        <div className="smd-field">
          <label htmlFor="reset-confirm-password" className="smd-field__label">
            Confirm new password
          </label>
          <div className="smd-password-wrap">
            <input
              ref={confirmPasswordRef}
              id="reset-confirm-password"
              name="confirmPassword"
              type={showConfirmPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Re-enter your new password"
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
                errors.confirmPassword ? 'reset-confirm-password-error' : undefined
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
            <p id="reset-confirm-password-error" className="smd-field__error" role="alert">
              {errors.confirmPassword}
            </p>
          )}
        </div>

        <button
          type="submit"
          className="smd-btn smd-btn--primary smd-btn--block"
          disabled={isSubmitting || !isSupabaseAuthConfigured}
        >
          {isSubmitting && <span className="smd-spinner" aria-hidden="true" />}
          <span>{isSubmitting ? 'Updating password…' : 'Update password'}</span>
        </button>
      </form>
    </AuthLayout>
  );
}
