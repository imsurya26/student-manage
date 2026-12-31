import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { isSupabaseAuthConfigured, supabase } from '../lib/supabase';
import { fetchMyProfile, setAccessTokenGetter } from '../services/studentApi';

const AuthContext = createContext(null);

const SESSION_EXPIRED_MESSAGE = 'Your session has expired. Please sign in again.';
const EMAIL_VERIFICATION_MESSAGE =
  'Please verify your email address before signing in. Check your inbox for the confirmation link.';

function isEmailNotConfirmedError(error) {
  if (!error) {
    return false;
  }
  const code = typeof error.code === 'string' ? error.code.toLowerCase() : '';
  const message = typeof error.message === 'string' ? error.message.toLowerCase() : '';
  return code === 'email_not_confirmed' || message.includes('email not confirmed');
}

function clearSessionState(
  { accessTokenRef, setSession, setUser, setProfile, setAuthError },
  nextError = ''
) {
  accessTokenRef.current = null;
  setSession(null);
  setUser(null);
  setProfile(null);
  setAuthError(nextError);
}

async function syncSessionAndProfile(nextSession, stateHandlers, options = {}) {
  const { accessTokenRef, setSession, setUser, setProfile, setAuthError } = stateHandlers;

  if (!nextSession?.access_token) {
    clearSessionState(stateHandlers, '');
    return { ok: false, profile: null };
  }

  accessTokenRef.current = nextSession.access_token;
  setSession(nextSession);
  setUser(nextSession.user || null);

  try {
    const nextProfile = await fetchMyProfile(nextSession.access_token, {
      signal: options.signal,
    });
    if (options.signal?.aborted) {
      return { ok: false, profile: null };
    }
    setProfile(nextProfile);
    setAuthError('');
    return { ok: true, profile: nextProfile };
  } catch (err) {
    if (options.signal?.aborted || (err && err.name === 'AbortError')) {
      return { ok: false, profile: null };
    }

    if (err && err.status === 401) {
      if (supabase) {
        await supabase.auth.signOut();
      }
      clearSessionState(stateHandlers, SESSION_EXPIRED_MESSAGE);
      return { ok: false, error: SESSION_EXPIRED_MESSAGE };
    }

    if (err && err.status === 403) {
      if (supabase) {
        await supabase.auth.signOut();
      }
      const message = err.message || EMAIL_VERIFICATION_MESSAGE;
      clearSessionState(stateHandlers, message);
      return { ok: false, needsVerification: true, error: message };
    }

    const message =
      err instanceof Error && err.message
        ? err.message
        : 'Unable to verify your session with the server.';
    setProfile(null);
    setAuthError(message);
    return { ok: false, error: message };
  }
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [isInitializing, setIsInitializing] = useState(isSupabaseAuthConfigured);
  const [isRecoveryMode, setIsRecoveryMode] = useState(false);
  const [authError, setAuthError] = useState('');

  const accessTokenRef = useRef(null);
  const isManualAuthActionRef = useRef(false);

  const stateHandlers = {
    accessTokenRef,
    setSession,
    setUser,
    setProfile,
    setAuthError,
  };

  useEffect(() => {
    setAccessTokenGetter(() => accessTokenRef.current);
    return () => {
      setAccessTokenGetter(null);
    };
  }, []);

  useEffect(() => {
    accessTokenRef.current = session?.access_token || null;
  }, [session]);

  useEffect(() => {
    if (!isSupabaseAuthConfigured || !supabase) {
      return undefined;
    }

    const controller = new AbortController();
    let isMounted = true;
    const handlers = {
      accessTokenRef,
      setSession,
      setUser,
      setProfile,
      setAuthError,
    };

    async function initializeAuth() {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (!isMounted || controller.signal.aborted) {
          return;
        }

        if (error) {
          clearSessionState(handlers, error.message || 'Unable to restore authentication session.');
          return;
        }

        if (data?.session?.access_token) {
          await syncSessionAndProfile(data.session, handlers, { signal: controller.signal });
        } else {
          clearSessionState(handlers, '');
        }
      } catch (err) {
        if (!isMounted || controller.signal.aborted || (err && err.name === 'AbortError')) {
          return;
        }
        clearSessionState(
          handlers,
          err instanceof Error && err.message
            ? err.message
            : 'Unable to restore authentication session.'
        );
      } finally {
        if (isMounted) {
          setIsInitializing(false);
        }
      }
    }

    initializeAuth();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!isMounted) {
        return;
      }

      if (event === 'INITIAL_SESSION') {
        return;
      }

      if (event === 'PASSWORD_RECOVERY') {
        setIsRecoveryMode(true);
        if (nextSession?.access_token) {
          syncSessionAndProfile(nextSession, handlers);
        }
        return;
      }

      if (event === 'SIGNED_OUT') {
        setIsRecoveryMode(false);
        if (!isManualAuthActionRef.current) {
          accessTokenRef.current = null;
          setSession(null);
          setUser(null);
          setProfile(null);
        }
        return;
      }

      if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        accessTokenRef.current = nextSession?.access_token || null;
        setSession(nextSession || null);
        setUser(nextSession?.user || null);
        return;
      }

      if (event === 'SIGNED_IN') {
        if (isManualAuthActionRef.current) {
          return;
        }
        if (nextSession?.access_token) {
          syncSessionAndProfile(nextSession, handlers);
        }
      }
    });

    return () => {
      isMounted = false;
      controller.abort();
      subscription.unsubscribe();
    };
  }, []);

  async function signIn(email, password) {
    if (!supabase) {
      return { ok: false, error: 'Supabase authentication is not configured.' };
    }

    setAuthError('');
    isManualAuthActionRef.current = true;

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: typeof email === 'string' ? email.trim() : '',
        password: typeof password === 'string' ? password : '',
      });

      if (error) {
        const needsVerification = isEmailNotConfirmedError(error);
        const message = needsVerification ? EMAIL_VERIFICATION_MESSAGE : error.message;
        return {
          ok: false,
          needsVerification,
          error: message,
        };
      }

      if (!data?.session?.access_token) {
        return { ok: false, error: 'Unable to establish a session. Please try again.' };
      }

      accessTokenRef.current = data.session.access_token;
      setSession(data.session);
      setUser(data.user || data.session.user || null);

      try {
        const nextProfile = await fetchMyProfile(data.session.access_token);
        setProfile(nextProfile);
        setAuthError('');
        setIsRecoveryMode(false);
        return { ok: true };
      } catch (err) {
        await supabase.auth.signOut();

        if (err && err.status === 403) {
          const message = err.message || EMAIL_VERIFICATION_MESSAGE;
          clearSessionState(stateHandlers, message);
          return { ok: false, needsVerification: true, error: message };
        }

        if (err && err.status === 401) {
          clearSessionState(stateHandlers, SESSION_EXPIRED_MESSAGE);
          return { ok: false, error: SESSION_EXPIRED_MESSAGE };
        }

        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to load your account profile. Please try again.';
        clearSessionState(stateHandlers, message);
        return { ok: false, error: message };
      }
    } catch (err) {
      const message =
        err instanceof Error && err.message ? err.message : 'Unable to sign in. Please try again.';
      return { ok: false, error: message };
    } finally {
      isManualAuthActionRef.current = false;
    }
  }

  async function signUp({ fullName, email, password }) {
    if (!supabase) {
      return { ok: false, error: 'Supabase authentication is not configured.' };
    }

    setAuthError('');

    try {
      const { data, error } = await supabase.auth.signUp({
        email: typeof email === 'string' ? email.trim() : '',
        password: typeof password === 'string' ? password : '',
        options: {
          data: {
            full_name: typeof fullName === 'string' ? fullName.trim() : '',
          },
          emailRedirectTo: `${window.location.origin}/login`,
        },
      });

      if (error) {
        return { ok: false, error: error.message };
      }

      const needsVerification = !data?.session;

      if (data?.session?.access_token) {
        const syncResult = await syncSessionAndProfile(data.session, stateHandlers);
        if (!syncResult.ok && syncResult.error) {
          return { ok: false, error: syncResult.error };
        }
      }

      return { ok: true, needsVerification };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error && err.message
            ? err.message
            : 'Unable to create your account. Please try again.',
      };
    }
  }

  async function sendPasswordReset(email) {
    if (!supabase) {
      return { ok: false, error: 'Supabase authentication is not configured.' };
    }

    setAuthError('');

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(
        typeof email === 'string' ? email.trim() : '',
        {
          redirectTo: `${window.location.origin}/reset-password`,
        }
      );

      if (error) {
        return { ok: false, error: error.message };
      }

      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error && err.message
            ? err.message
            : 'Unable to send reset link. Please try again.',
      };
    }
  }

  async function updatePassword(newPassword) {
    if (!supabase) {
      return { ok: false, error: 'Supabase authentication is not configured.' };
    }

    setAuthError('');

    try {
      const { data, error } = await supabase.auth.updateUser({
        password: newPassword,
      });

      if (error) {
        return { ok: false, error: error.message };
      }

      if (data?.user) {
        setUser(data.user);
      }

      const activeToken = accessTokenRef.current || session?.access_token;
      if (activeToken && !profile) {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.access_token) {
          await syncSessionAndProfile(sessionData.session, stateHandlers);
        }
      }

      setIsRecoveryMode(false);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error && err.message
            ? err.message
            : 'Unable to update your password. Please try again.',
      };
    }
  }

  async function signOut() {
    isManualAuthActionRef.current = true;
    try {
      if (supabase) {
        const { error } = await supabase.auth.signOut();
        if (error) {
          clearSessionState(stateHandlers, '');
          setIsRecoveryMode(false);
          return { ok: false, error: error.message };
        }
      }

      clearSessionState(stateHandlers, '');
      setIsRecoveryMode(false);
      return { ok: true };
    } catch (err) {
      clearSessionState(stateHandlers, '');
      setIsRecoveryMode(false);
      return {
        ok: false,
        error: err instanceof Error && err.message ? err.message : 'Failed to sign out.',
      };
    } finally {
      isManualAuthActionRef.current = false;
    }
  }

  async function refreshProfile() {
    const currentToken = accessTokenRef.current || session?.access_token || null;
    if (!currentToken) {
      return null;
    }

    try {
      const nextProfile = await fetchMyProfile(currentToken);
      setProfile(nextProfile);
      setAuthError('');
      return nextProfile;
    } catch (err) {
      if (err && err.status === 401) {
        isManualAuthActionRef.current = true;
        try {
          if (supabase) {
            await supabase.auth.signOut();
          }
        } finally {
          isManualAuthActionRef.current = false;
        }
        clearSessionState(stateHandlers, SESSION_EXPIRED_MESSAGE);
        setIsRecoveryMode(false);
      } else if (err && err.status === 403) {
        isManualAuthActionRef.current = true;
        try {
          if (supabase) {
            await supabase.auth.signOut();
          }
        } finally {
          isManualAuthActionRef.current = false;
        }
        clearSessionState(stateHandlers, err.message || EMAIL_VERIFICATION_MESSAGE);
        setIsRecoveryMode(false);
      } else {
        setAuthError(
          err instanceof Error && err.message ? err.message : 'Failed to refresh user profile.'
        );
      }
      return null;
    }
  }

  function clearAuthError() {
    setAuthError('');
  }

  function clearRecoveryMode() {
    setIsRecoveryMode(false);
  }

  const accessToken = session?.access_token || null;
  const role = profile?.role || null;

  const value = {
    session,
    user,
    profile,
    role,
    isAdmin: role === 'admin',
    isFaculty: role === 'faculty',
    isStaff: role === 'admin' || role === 'faculty',
    isAuthenticated: Boolean(session && user && profile),
    isInitializing,
    isRecoveryMode,
    accessToken,
    authError,
    isSupabaseAuthConfigured,
    signIn,
    signUp,
    sendPasswordReset,
    updatePassword,
    signOut,
    refreshProfile,
    clearAuthError,
    clearRecoveryMode,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider.');
  }
  return context;
}
