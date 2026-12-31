import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import AuthLayout from './AuthLayout';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function ForgotPasswordPage() {
  const { sendPasswordReset, isSupabaseAuthConfigured } = useAuth();

  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSent, setIsSent] = useState(false);

  const emailRef = useRef(null);

  async function handleSubmit(event) {
    event.preventDefault();

    if (isSubmitting || !isSupabaseAuthConfigured) {
      return;
    }

    setSubmitError('');

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Email address is required.');
      emailRef.current?.focus();
      return;
    }
    if (!EMAIL_REGEX.test(trimmedEmail)) {
      setError('Enter a valid email address.');
      emailRef.current?.focus();
      return;
    }

    setError('');
    setIsSubmitting(true);

    try {
      const result = await sendPasswordReset(trimmedEmail);
      if (result?.ok) {
        setIsSent(true);
        return;
      }

      setSubmitError(result?.error || 'Unable to send reset link. Please try again.');
    } catch (err) {
      setSubmitError(err?.message || 'Unable to send reset link. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AuthLayout
      title="Reset your password"
      subtitle="Enter your email address and we will send you a password reset link."
      footer={
        <p className="smd-auth-footer-text">
          Remember your password?{' '}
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
              reset a password.
            </span>
          </div>
        </div>
      )}

      {isSent ? (
        <div className="smd-auth-status" role="status" aria-live="polite">
          <div className="smd-auth-status__icon smd-auth-status__icon--success">
            <CheckCircle2 size={24} aria-hidden="true" />
          </div>
          <p className="smd-auth-status__text">
            If an account exists for that email, a password reset link has been sent. Check your
            inbox and spam folder.
          </p>
          <div className="smd-auth-status__actions">
            <Link to="/login" className="smd-btn smd-btn--primary smd-btn--block">
              Back to sign in
            </Link>
            <button
              type="button"
              className="smd-btn smd-btn--secondary smd-btn--block"
              onClick={() => {
                setIsSent(false);
                setSubmitError('');
              }}
            >
              Send another link
            </button>
          </div>
        </div>
      ) : (
        <>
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
              <label htmlFor="forgot-email" className="smd-field__label">
                Email address
              </label>
              <input
                ref={emailRef}
                id="forgot-email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="name@university.edu"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (error) {
                    setError('');
                  }
                  if (submitError) {
                    setSubmitError('');
                  }
                }}
                disabled={isSubmitting || !isSupabaseAuthConfigured}
                className={error ? 'smd-input smd-input--error' : 'smd-input'}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'forgot-email-error' : undefined}
              />
              {error && (
                <p id="forgot-email-error" className="smd-field__error" role="alert">
                  {error}
                </p>
              )}
            </div>

            <button
              type="submit"
              className="smd-btn smd-btn--primary smd-btn--block"
              disabled={isSubmitting || !isSupabaseAuthConfigured}
            >
              {isSubmitting && <span className="smd-spinner" aria-hidden="true" />}
              <span>{isSubmitting ? 'Sending link…' : 'Send reset link'}</span>
            </button>
          </form>
        </>
      )}
    </AuthLayout>
  );
}
