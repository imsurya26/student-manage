import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import AuthLayout from './AuthLayout';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function getFriendlyLoginError(result) {
  const message = typeof result?.error === 'string' ? result.error.trim() : '';

  if (result?.needsVerification || /email not confirmed/i.test(message)) {
    return (
      message ||
      'Please verify your email address before signing in. Check your inbox for the confirmation link.'
    );
  }

  if (/invalid login credentials|invalid credentials/i.test(message)) {
    return 'Incorrect email or password. Check your details and try again.';
  }

  if (/failed to fetch|network/i.test(message)) {
    return 'Unable to reach the authentication service. Check your connection and try again.';
  }

  return message || 'Unable to sign in. Please try again.';
}

export default function LoginPage() {
  const { signIn, authError, clearAuthError, isSupabaseAuthConfigured } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const emailRef = useRef(null);
  const passwordRef = useRef(null);

  const rawFrom = location.state?.from?.pathname;
  const redirectTo =
    typeof rawFrom === 'string' && rawFrom.startsWith('/') && !rawFrom.startsWith('//')
      ? rawFrom
      : '/dashboard';

  const stateNotice =
    typeof location.state?.message === 'string' ? location.state.message.trim() : '';

  const bannerMessage = submitError || authError || stateNotice;

  function validate() {
    const nextErrors = {};
    const trimmedEmail = email.trim();

    if (!trimmedEmail) {
      nextErrors.email = 'Email address is required.';
    } else if (!EMAIL_REGEX.test(trimmedEmail)) {
      nextErrors.email = 'Enter a valid email address.';
    }

    if (!password) {
      nextErrors.password = 'Password is required.';
    }

    return nextErrors;
  }

  function handleFieldChange(field, value) {
    if (field === 'email') {
      setEmail(value);
    } else {
      setPassword(value);
    }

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

  function handleDismissError() {
    setSubmitError('');
    if (authError && clearAuthError) {
      clearAuthError();
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();

    if (isSubmitting || !isSupabaseAuthConfigured) {
      return;
    }

    setSubmitError('');
    if (authError && clearAuthError) {
      clearAuthError();
    }

    const validationErrors = validate();
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      if (validationErrors.email) {
        emailRef.current?.focus();
      } else {
        passwordRef.current?.focus();
      }
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await signIn(email.trim(), password);
      if (result?.ok) {
        navigate(redirectTo, { replace: true });
        return;
      }

      setSubmitError(getFriendlyLoginError(result));
    } catch (err) {
      setSubmitError(getFriendlyLoginError({ error: err?.message }));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Access the student directory with your account."
      footer={
        <p className="smd-auth-footer-text">
          New here?{' '}
          <Link to="/register" className="smd-auth-link">
            Create account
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
              sign in.
            </span>
          </div>
        </div>
      )}

      {bannerMessage && (
        <div className="smd-banner smd-banner--error" role="alert">
          <div className="smd-banner__content">
            <AlertCircle size={18} aria-hidden="true" />
            <span>{bannerMessage}</span>
          </div>
          {(submitError || authError) && (
            <button
              type="button"
              className="smd-banner__close"
              onClick={handleDismissError}
              aria-label="Dismiss error"
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <form className="smd-auth-form" onSubmit={handleSubmit} noValidate>
        <div className="smd-field">
          <label htmlFor="login-email" className="smd-field__label">
            Email address
          </label>
          <input
            ref={emailRef}
            id="login-email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="name@university.edu"
            value={email}
            onChange={(event) => handleFieldChange('email', event.target.value)}
            disabled={isSubmitting || !isSupabaseAuthConfigured}
            className={errors.email ? 'smd-input smd-input--error' : 'smd-input'}
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? 'login-email-error' : undefined}
          />
          {errors.email && (
            <p id="login-email-error" className="smd-field__error" role="alert">
              {errors.email}
            </p>
          )}
        </div>

        <div className="smd-field">
          <div className="smd-auth-label-row">
            <label htmlFor="login-password" className="smd-field__label">
              Password
            </label>
            <Link to="/forgot-password" className="smd-auth-link smd-auth-link--subtle">
              Forgot password?
            </Link>
          </div>
          <div className="smd-password-wrap">
            <input
              ref={passwordRef}
              id="login-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="Enter your password"
              value={password}
              onChange={(event) => handleFieldChange('password', event.target.value)}
              disabled={isSubmitting || !isSupabaseAuthConfigured}
              className={
                errors.password
                  ? 'smd-input smd-input--password smd-input--error'
                  : 'smd-input smd-input--password'
              }
              aria-invalid={Boolean(errors.password)}
              aria-describedby={errors.password ? 'login-password-error' : undefined}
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
            <p id="login-password-error" className="smd-field__error" role="alert">
              {errors.password}
            </p>
          )}
        </div>

        <button
          type="submit"
          className="smd-btn smd-btn--primary smd-btn--block"
          disabled={isSubmitting || !isSupabaseAuthConfigured}
        >
          {isSubmitting && <span className="smd-spinner" aria-hidden="true" />}
          <span>{isSubmitting ? 'Signing in…' : 'Sign in'}</span>
        </button>
      </form>
    </AuthLayout>
  );
}
