import { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { AlertCircle, ChevronDown, GraduationCap, LogOut, Moon, Sun } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getInitials } from '../utils/validation';

const THEME_STORAGE_KEY = 'smd-theme';

function getInitialTheme() {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export default function Navbar() {
  const { profile, role, isAdmin, isFaculty, signOut } = useAuth();
  const navigate = useNavigate();

  const [theme, setTheme] = useState(getInitialTheme);
  const [menuOpen, setMenuOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');

  const menuContainerRef = useRef(null);
  const triggerRef = useRef(null);
  const signOutBtnRef = useRef(null);

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.dataset.theme = 'dark';
    } else {
      delete document.documentElement.dataset.theme;
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage failures in restricted browsing contexts.
    }
  }, [theme]);

  useEffect(() => {
    if (!menuOpen) {
      return undefined;
    }

    function handlePointerDown(event) {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target)) {
        setMenuOpen(false);
      }
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  function handleTriggerKeyDown(event) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!menuOpen) {
        setMenuOpen(true);
      }
      requestAnimationFrame(() => {
        signOutBtnRef.current?.focus();
      });
    }
  }

  async function handleSignOut() {
    if (isSigningOut) {
      return;
    }

    setSignOutError('');
    setIsSigningOut(true);

    try {
      const result = await signOut();
      if (result && result.ok === false) {
        setSignOutError(result.error || 'Unable to sign out. Please try again.');
        setIsSigningOut(false);
        return;
      }

      setMenuOpen(false);
      navigate('/login', { replace: true });
    } catch (err) {
      setSignOutError(err?.message || 'Unable to sign out. Please try again.');
      setIsSigningOut(false);
    }
  }

  const fullName = profile?.full_name?.trim() || '';
  const email = profile?.email?.trim() || '';
  const emailPrefix = email ? email.split('@')[0] : '';
  const triggerLabel = fullName || emailPrefix || 'Account';
  const initialsSource = fullName || email || 'User';
  const roleLabel = isAdmin ? 'Admin' : isFaculty || role === 'faculty' ? 'Faculty' : 'Student';
  const roleClass = isAdmin
    ? 'smd-role-badge smd-role-badge--admin'
    : isFaculty || role === 'faculty'
      ? 'sis-badge sis-badge--info'
      : 'smd-role-badge smd-role-badge--student';

  return (
    <header className="smd-navbar">
      <div className="smd-container smd-navbar__inner">
        <div className="smd-brand">
          <span className="smd-brand__mark" aria-hidden="true">
            <GraduationCap size={20} strokeWidth={2} />
          </span>
          <span className="smd-brand__name">Student Management Dashboard</span>
        </div>

        <nav aria-label="Primary" className="smd-nav">
          <div className="smd-nav__links">
            <NavLink
              to="/dashboard"
              className={({ isActive }) =>
                isActive ? 'smd-nav-link smd-nav-link--active' : 'smd-nav-link'
              }
            >
              Dashboard
            </NavLink>
            <NavLink
              to="/chatbot"
              className={({ isActive }) =>
                isActive ? 'smd-nav-link smd-nav-link--active' : 'smd-nav-link'
              }
            >
              AI Chatbot
            </NavLink>
            <NavLink
              to="/rag"
              className={({ isActive }) =>
                isActive ? 'smd-nav-link smd-nav-link--active' : 'smd-nav-link'
              }
            >
              RAG
            </NavLink>
          </div>

          <div className="smd-nav__controls">
            <button
              type="button"
              className="smd-theme-toggle"
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-pressed={theme === 'dark'}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? (
                <Sun size={18} strokeWidth={1.85} aria-hidden="true" />
              ) : (
                <Moon size={18} strokeWidth={1.85} aria-hidden="true" />
              )}
            </button>

            {profile && (
              <div ref={menuContainerRef} className="smd-profile">
                <button
                  ref={triggerRef}
                  type="button"
                  className="smd-profile-trigger"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-controls="smd-profile-menu"
                  aria-label={`Account menu for ${fullName || email || 'current user'}, ${roleLabel}`}
                  onClick={() => {
                    setSignOutError('');
                    setMenuOpen((prev) => !prev);
                  }}
                  onKeyDown={handleTriggerKeyDown}
                >
                  <span className="smd-avatar smd-avatar--sm" aria-hidden="true">
                    {getInitials(initialsSource)}
                  </span>
                  <span className="smd-profile-trigger__name">{triggerLabel}</span>
                  <span className={roleClass}>{roleLabel}</span>
                  <ChevronDown
                    size={16}
                    strokeWidth={2}
                    aria-hidden="true"
                    className={
                      menuOpen
                        ? 'smd-profile-trigger__chevron smd-profile-trigger__chevron--open'
                        : 'smd-profile-trigger__chevron'
                    }
                  />
                </button>

                {menuOpen && (
                  <div
                    id="smd-profile-menu"
                    className="smd-profile-menu"
                    role="menu"
                    aria-label="Account options"
                  >
                    <div className="smd-profile-menu__header">
                      <p className="smd-profile-menu__name">{fullName || emailPrefix || 'Account'}</p>
                      {email && <p className="smd-profile-menu__email">{email}</p>}
                      <p className="smd-profile-menu__role">
                        <span className={roleClass}>{roleLabel}</span>
                      </p>
                    </div>

                    <div className="smd-profile-menu__divider" role="separator" />

                    {signOutError && (
                      <div className="smd-profile-menu__error" role="alert">
                        <AlertCircle size={15} aria-hidden="true" />
                        <span>{signOutError}</span>
                      </div>
                    )}

                    <button
                      ref={signOutBtnRef}
                      type="button"
                      role="menuitem"
                      className="smd-profile-menu__item smd-profile-menu__item--danger"
                      onClick={handleSignOut}
                      disabled={isSigningOut}
                    >
                      {isSigningOut ? (
                        <span className="smd-spinner" aria-hidden="true" />
                      ) : (
                        <LogOut size={16} strokeWidth={1.85} aria-hidden="true" />
                      )}
                      <span>{isSigningOut ? 'Signing out…' : 'Sign out'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </nav>
      </div>
    </header>
  );
}
