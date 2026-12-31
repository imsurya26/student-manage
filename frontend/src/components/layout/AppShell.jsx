import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Award,
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  Calendar,
  CheckCheck,
  ChevronDown,
  ClipboardCheck,
  Clock,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  GraduationCap,
  LayoutDashboard,
  Library,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  UserCheck,
  UserCircle,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  getGlobalSearch,
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../../services/sisApi';
import { getInitials } from '../../utils/validation';

const THEME_STORAGE_KEY = 'smd-theme';

function getInitialTheme() {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function formatRelativeTime(timestamp) {
  if (!timestamp) {
    return '';
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const diffMs = Date.now() - date.getTime();
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) {
    return 'Just now';
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  return date.toLocaleDateString();
}

function normalizeNotificationsResponse(data) {
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data?.notifications)
      ? data.notifications
      : Array.isArray(data?.items)
        ? data.items
        : [];
  const unreadCount = Number.isFinite(Number(data?.unreadCount))
    ? Number(data.unreadCount)
    : list.filter((item) => !item?.is_read).length;
  return { list, unreadCount };
}

function normalizeSearchResults(data) {
  const items = [];
  if (!data) {
    return items;
  }

  const pushGroup = (rows, groupLabel, mapper) => {
    if (!Array.isArray(rows)) {
      return;
    }
    rows.forEach((row) => {
      const mapped = mapper(row);
      if (mapped && mapped.path) {
        items.push({ ...mapped, group: groupLabel });
      }
    });
  };

  if (Array.isArray(data?.results)) {
    data.results.forEach((entry) => {
      if (entry?.path || entry?.link_path) {
        items.push({
          id: `${entry.type || 'item'}-${entry.id ?? entry.title}`,
          group: entry.typeLabel || entry.type || 'Results',
          label: entry.title || entry.name || 'Untitled',
          meta: entry.subtitle || entry.meta || '',
          path: entry.path || entry.link_path,
        });
      }
    });
    return items;
  }

  const source = data?.results && typeof data.results === 'object' ? data.results : data;

  pushGroup(source?.students, 'Students', (s) => ({
    id: `student-${s.id}`,
    label: s.name || `Student ${s.id}`,
    meta: s.register_number || s.department || s.email || '',
    path: `/students/${s.id}`,
  }));

  pushGroup(source?.faculty, 'Faculty', (f) => ({
    id: `faculty-${f.id}`,
    label: f.name || f.employee_code || 'Faculty member',
    meta: f.designation || f.email || '',
    path: '/faculty',
  }));

  pushGroup(source?.departments, 'Departments', (d) => ({
    id: `dept-${d.id}`,
    label: d.name || d.code || 'Department',
    meta: d.code || d.head_name || '',
    path: '/departments',
  }));

  pushGroup(source?.courses, 'Courses', (c) => ({
    id: `course-${c.id}`,
    label: c.name || c.code || 'Course',
    meta: c.code || '',
    path: '/courses',
  }));

  pushGroup(source?.subjects, 'Subjects', (subj) => ({
    id: `subject-${subj.id}`,
    label: subj.name || subj.code || 'Subject',
    meta: subj.code || '',
    path: '/subjects',
  }));

  pushGroup(source?.assignments, 'Assignments', (a) => ({
    id: `assignment-${a.id}`,
    label: a.title || 'Assignment',
    meta: a.due_date ? `Due ${new Date(a.due_date).toLocaleDateString()}` : '',
    path: '/assignments',
  }));

  pushGroup(source?.announcements, 'Announcements', (a) => ({
    id: `announcement-${a.id}`,
    label: a.title || 'Announcement',
    meta: a.scope || '',
    path: '/announcements',
  }));

  pushGroup(source?.events, 'Calendar', (e) => ({
    id: `event-${e.id}`,
    label: e.title || 'Event',
    meta: e.event_type || '',
    path: '/calendar',
  }));

  return items;
}

function buildNavGroups({ isAdmin, isFaculty, isStaff }) {
  const showFinanceAndDocs = isAdmin || (!isStaff && !isFaculty);

  const groups = [
    {
      id: 'overview',
      label: 'Overview',
      items: [
        { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
        { to: '/analytics', label: 'Analytics', icon: BarChart3 },
      ],
    },
    {
      id: 'academic',
      label: 'Academic Management',
      items: [
        ...(isStaff ? [{ to: '/students', label: 'Students', icon: Users }] : []),
        ...(!isStaff ? [{ to: '/students/me', label: 'My Profile', icon: UserCircle }] : []),
        { to: '/faculty', label: 'Faculty', icon: UserCheck },
        { to: '/departments', label: 'Departments', icon: Building2 },
        { to: '/subjects', label: 'Subjects', icon: BookOpen },
        { to: '/attendance', label: 'Attendance', icon: ClipboardCheck },
        { to: '/marks', label: 'Marks & Grades', icon: Award },
        { to: '/assignments', label: 'Assignments', icon: FileText },
        { to: '/timetable', label: 'Timetable', icon: Clock },
        { to: '/calendar', label: 'Calendar', icon: Calendar },
      ],
    },
    {
      id: 'administration',
      label: 'Administration',
      items: [
        { to: '/announcements', label: 'Announcements', icon: Megaphone },
        ...(showFinanceAndDocs
          ? [
              { to: '/fees', label: 'Fees', icon: Wallet },
              { to: '/documents', label: 'Documents', icon: FolderOpen },
            ]
          : []),
        ...(isStaff ? [{ to: '/reports', label: 'Reports', icon: FileSpreadsheet }] : []),
        ...(isAdmin ? [{ to: '/audit', label: 'Activity Logs', icon: ShieldCheck }] : []),
      ],
    },
    {
      id: 'ai',
      label: 'AI Workspace',
      items: [
        { to: '/chatbot', label: 'AI Chatbot', icon: MessageSquare },
        { to: '/rag', label: 'RAG', icon: Library },
      ],
    },
    {
      id: 'account',
      label: 'Account',
      items: [
        { to: '/profile', label: 'Profile', icon: UserCircle },
        { to: '/settings', label: 'Settings', icon: Settings },
      ],
    },
  ];

  return groups.filter((group) => group.items.length > 0);
}

export default function AppShell({ children }) {
  const { profile, role, isAdmin, isFaculty, isStaff, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const effectiveIsFaculty = Boolean(isFaculty || role === 'faculty');
  const effectiveIsStaff = Boolean(isStaff || isAdmin || effectiveIsFaculty);

  const [theme, setTheme] = useState(getInitialTheme);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');

  // Notifications state
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifError, setNotifError] = useState('');
  const [notifBusy, setNotifBusy] = useState(false);

  // Command palette state
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [remoteResults, setRemoteResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [activeResultIdx, setActiveResultIdx] = useState(0);

  const profileMenuRef = useRef(null);
  const profileTriggerRef = useRef(null);
  const notifContainerRef = useRef(null);
  const notifTriggerRef = useRef(null);
  const paletteInputRef = useRef(null);

  const navGroups = useMemo(
    () =>
      buildNavGroups({
        isAdmin: Boolean(isAdmin),
        isFaculty: effectiveIsFaculty,
        isStaff: effectiveIsStaff,
      }),
    [isAdmin, effectiveIsFaculty, effectiveIsStaff]
  );

  const navShortcuts = useMemo(
    () =>
      navGroups.flatMap((group) =>
        group.items.map((item) => ({
          id: `nav-${item.to}`,
          group: 'Navigation',
          label: item.label,
          meta: group.label,
          path: item.to,
        }))
      ),
    [navGroups]
  );

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.dataset.theme = 'dark';
    } else {
      delete document.documentElement.dataset.theme;
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage errors in restricted browsing contexts.
    }
  }, [theme]);

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  const loadNotifications = useCallback(async (signal) => {
    setNotifLoading(true);
    setNotifError('');
    try {
      const data = await getNotifications({ signal });
      if (signal?.aborted) {
        return;
      }
      const { list, unreadCount: count } = normalizeNotificationsResponse(data);
      setNotifications(list);
      setUnreadCount(count);
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') {
        return;
      }
      setNotifError(err?.message || 'Could not load notifications.');
    } finally {
      if (!signal?.aborted) {
        setNotifLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!profile?.id) {
      return undefined;
    }
    const controller = new AbortController();
    loadNotifications(controller.signal);
    return () => controller.abort();
  }, [profile?.id, loadNotifications]);

  // Global Ctrl+K / Cmd+K shortcut for quick search palette.
  useEffect(() => {
    function handleGlobalKeyDown(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
        setProfileMenuOpen(false);
        setNotifOpen(false);
      } else if (event.key === 'Escape') {
        if (paletteOpen) {
          setPaletteOpen(false);
        } else if (drawerOpen) {
          setDrawerOpen(false);
        }
      }
    }
    document.addEventListener('keydown', handleGlobalKeyDown);
    return () => document.removeEventListener('keydown', handleGlobalKeyDown);
  }, [paletteOpen, drawerOpen]);

  useEffect(() => {
    if (paletteOpen) {
      setSearchTerm('');
      setRemoteResults([]);
      setSearchError('');
      setActiveResultIdx(0);
      requestAnimationFrame(() => {
        paletteInputRef.current?.focus();
      });
    }
  }, [paletteOpen]);

  // Debounced server-side search via /api/search.
  useEffect(() => {
    if (!paletteOpen) {
      return undefined;
    }
    const trimmed = searchTerm.trim();
    if (trimmed.length < 2) {
      setRemoteResults([]);
      setSearchLoading(false);
      setSearchError('');
      return undefined;
    }

    const controller = new AbortController();
    const timerId = window.setTimeout(async () => {
      setSearchLoading(true);
      setSearchError('');
      try {
        const data = await getGlobalSearch(trimmed, { signal: controller.signal });
        if (controller.signal.aborted) {
          return;
        }
        setRemoteResults(normalizeSearchResults(data));
        setActiveResultIdx(0);
      } catch (err) {
        if (controller.signal.aborted || err?.name === 'AbortError') {
          return;
        }
        setRemoteResults([]);
        setSearchError(err?.message || 'Search is temporarily unavailable.');
      } finally {
        if (!controller.signal.aborted) {
          setSearchLoading(false);
        }
      }
    }, 220);

    return () => {
      window.clearTimeout(timerId);
      controller.abort();
    };
  }, [paletteOpen, searchTerm]);

  useEffect(() => {
    if (!profileMenuOpen) {
      return undefined;
    }
    function handlePointerDown(event) {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target)) {
        setProfileMenuOpen(false);
      }
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setProfileMenuOpen(false);
        profileTriggerRef.current?.focus();
      }
    }
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [profileMenuOpen]);

  useEffect(() => {
    if (!notifOpen) {
      return undefined;
    }
    function handlePointerDown(event) {
      if (notifContainerRef.current && !notifContainerRef.current.contains(event.target)) {
        setNotifOpen(false);
      }
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setNotifOpen(false);
        notifTriggerRef.current?.focus();
      }
    }
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [notifOpen]);

  const filteredNavShortcuts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) {
      return navShortcuts.slice(0, 8);
    }
    return navShortcuts.filter(
      (item) => item.label.toLowerCase().includes(q) || item.meta.toLowerCase().includes(q)
    );
  }, [navShortcuts, searchTerm]);

  const combinedPaletteItems = useMemo(
    () => [...remoteResults, ...filteredNavShortcuts],
    [remoteResults, filteredNavShortcuts]
  );

  const groupedPaletteSections = useMemo(() => {
    const sections = [];
    const byGroup = new Map();
    combinedPaletteItems.forEach((item, flatIndex) => {
      if (!byGroup.has(item.group)) {
        const entry = { group: item.group, items: [] };
        byGroup.set(item.group, entry);
        sections.push(entry);
      }
      byGroup.get(item.group).items.push({ ...item, flatIndex });
    });
    return sections;
  }, [combinedPaletteItems]);

  function handlePaletteKeyDown(event) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveResultIdx((prev) =>
        combinedPaletteItems.length === 0 ? 0 : (prev + 1) % combinedPaletteItems.length
      );
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveResultIdx((prev) =>
        combinedPaletteItems.length === 0
          ? 0
          : (prev - 1 + combinedPaletteItems.length) % combinedPaletteItems.length
      );
    } else if (event.key === 'Enter' && combinedPaletteItems[activeResultIdx]) {
      event.preventDefault();
      navigate(combinedPaletteItems[activeResultIdx].path);
      setPaletteOpen(false);
    }
  }

  async function handleToggleNotif() {
    const nextOpen = !notifOpen;
    setNotifOpen(nextOpen);
    setProfileMenuOpen(false);
    if (nextOpen) {
      await loadNotifications();
    }
  }

  async function handleMarkRead(id) {
    setNotifBusy(true);
    try {
      await markNotificationRead(id);
      setNotifications((prev) =>
        prev.map((item) => (item.id === id ? { ...item, is_read: true } : item))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      setNotifError(err?.message || 'Unable to update notification.');
    } finally {
      setNotifBusy(false);
    }
  }

  async function handleMarkAllRead() {
    setNotifBusy(true);
    try {
      await markAllNotificationsRead();
      setNotifications((prev) => prev.map((item) => ({ ...item, is_read: true })));
      setUnreadCount(0);
    } catch (err) {
      setNotifError(err?.message || 'Unable to mark all notifications as read.');
    } finally {
      setNotifBusy(false);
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
      setProfileMenuOpen(false);
      navigate('/login', { replace: true });
    } catch (err) {
      setSignOutError(err?.message || 'Unable to sign out. Please try again.');
      setIsSigningOut(false);
    }
  }

  const fullName = profile?.full_name?.trim() || '';
  const email = profile?.email?.trim() || '';
  const emailPrefix = email ? email.split('@')[0] : '';
  const displayName = fullName || emailPrefix || 'Account';
  const initialsSource = fullName || email || 'User';
  const roleLabel = isAdmin ? 'Admin' : effectiveIsFaculty ? 'Faculty' : 'Student';
  const roleBadgeClass = isAdmin
    ? 'smd-role-badge smd-role-badge--admin'
    : effectiveIsFaculty
      ? 'sis-badge sis-badge--info'
      : 'smd-role-badge smd-role-badge--student';

  return (
    <div className="sis-shell">
      <a href="#sis-main-content" className="sr-only">
        Skip to main content
      </a>

      {drawerOpen && (
        <div
          className="sis-sidebar-backdrop sis-no-print"
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
        />
      )}

      <aside
        id="sis-sidebar-nav"
        className={drawerOpen ? 'sis-sidebar sis-sidebar--open sis-no-print' : 'sis-sidebar sis-no-print'}
        aria-label="Primary sidebar navigation"
      >
        <div className="sis-sidebar__brand">
          <NavLink to="/dashboard" className="smd-brand" style={{ textDecoration: 'none' }}>
            <span className="smd-brand__mark" aria-hidden="true">
              <GraduationCap size={20} strokeWidth={2} />
            </span>
            <span className="smd-brand__name">Student SIS</span>
          </NavLink>
          <button
            type="button"
            className="smd-modal__close sis-sidebar__close"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close navigation menu"
          >
            <X size={18} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        <nav className="sis-sidebar__nav" aria-label="Workspace sections">
          {navGroups.map((group) => (
            <div key={group.id} className="sis-nav-group">
              <p className="sis-nav-group__label">{group.label}</p>
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={() => setDrawerOpen(false)}
                    className={({ isActive }) =>
                      isActive ? 'sis-nav-link sis-nav-link--active' : 'sis-nav-link'
                    }
                  >
                    <Icon size={17} strokeWidth={1.85} aria-hidden="true" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sis-sidebar__footer">
          <span className={roleBadgeClass}>{roleLabel}</span>
          <span className="sis-muted" style={{ fontSize: 'var(--text-xs)', overflowWrap: 'anywhere' }}>
            {email || displayName}
          </span>
        </div>
      </aside>

      <div className="sis-content-col">
        <header className="sis-topbar sis-no-print">
          <div className="sis-topbar__left">
            <button
              type="button"
              className="smd-theme-toggle sis-topbar__menu-btn"
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
              aria-controls="sis-sidebar-nav"
              onClick={() => setDrawerOpen(true)}
            >
              <Menu size={19} strokeWidth={2} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="sis-topbar__search-btn"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open quick search (Control+K)"
            >
              <Search size={15} strokeWidth={2} aria-hidden="true" />
              <span className="sis-topbar__search-label">Quick search…</span>
              <kbd className="sis-palette-kbd sis-topbar__search-kbd">Ctrl+K</kbd>
            </button>
          </div>

          <div className="sis-topbar__right">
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

            <div ref={notifContainerRef} className="sis-notif-wrap">
              <button
                ref={notifTriggerRef}
                type="button"
                className="sis-notif-trigger"
                aria-label={`Notifications${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
                aria-haspopup="dialog"
                aria-expanded={notifOpen}
                onClick={handleToggleNotif}
              >
                <Bell size={18} strokeWidth={1.85} aria-hidden="true" />
                {unreadCount > 0 && (
                  <span className="sis-notif-count" aria-hidden="true">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div
                  className="sis-notif-panel"
                  role="dialog"
                  aria-label="Notifications"
                >
                  <div className="sis-notif-head">
                    <h2 className="sis-notif-head__title">Notifications</h2>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        className="smd-btn smd-btn--secondary smd-btn--sm"
                        disabled={notifBusy}
                        onClick={handleMarkAllRead}
                      >
                        <CheckCheck size={14} aria-hidden="true" />
                        <span>Mark all read</span>
                      </button>
                    )}
                  </div>

                  {notifError && (
                    <div className="smd-banner smd-banner--error" role="alert" style={{ margin: 'var(--space-2)' }}>
                      <div className="smd-banner__content">
                        <AlertCircle size={15} aria-hidden="true" />
                        <span>{notifError}</span>
                      </div>
                    </div>
                  )}

                  {notifLoading ? (
                    <div className="sis-notif-empty" role="status">
                      Loading notifications…
                    </div>
                  ) : notifications.length === 0 ? (
                    <p className="sis-notif-empty">No notifications right now.</p>
                  ) : (
                    <div className="sis-notif-list">
                      {notifications.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          disabled={notifBusy}
                          className={
                            item.is_read
                              ? 'sis-notif-item'
                              : 'sis-notif-item sis-notif-item--unread'
                          }
                          style={{ borderLeft: 0, borderRight: 0, borderTop: 0, width: '100%' }}
                          onClick={async () => {
                            if (!item.is_read) {
                              await handleMarkRead(item.id);
                            }
                            setNotifOpen(false);
                            if (item.link_path) {
                              navigate(item.link_path);
                            }
                          }}
                        >
                          <span className="sis-notif-item__title">{item.title}</span>
                          {item.message && (
                            <span className="sis-notif-item__msg">{item.message}</span>
                          )}
                          <span className="sis-notif-item__time">
                            {formatRelativeTime(item.created_at)}
                            {!item.is_read ? ' (Unread — click to mark read)' : ''}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {profile && (
              <div ref={profileMenuRef} className="smd-profile">
                <button
                  ref={profileTriggerRef}
                  type="button"
                  className="smd-profile-trigger"
                  aria-haspopup="menu"
                  aria-expanded={profileMenuOpen}
                  aria-controls="sis-profile-menu"
                  aria-label={`Account menu for ${displayName}, ${roleLabel}`}
                  onClick={() => {
                    setSignOutError('');
                    setNotifOpen(false);
                    setProfileMenuOpen((prev) => !prev);
                  }}
                >
                  <span className="smd-avatar smd-avatar--sm" aria-hidden="true">
                    {getInitials(initialsSource)}
                  </span>
                  <span className="smd-profile-trigger__name">{displayName}</span>
                  <span className={`${roleBadgeClass} sis-topbar__role-badge`}>{roleLabel}</span>
                  <ChevronDown
                    size={16}
                    strokeWidth={2}
                    aria-hidden="true"
                    className={
                      profileMenuOpen
                        ? 'smd-profile-trigger__chevron smd-profile-trigger__chevron--open'
                        : 'smd-profile-trigger__chevron'
                    }
                  />
                </button>

                {profileMenuOpen && (
                  <div
                    id="sis-profile-menu"
                    className="smd-profile-menu"
                    role="menu"
                    aria-label="Account options"
                  >
                    <div className="smd-profile-menu__header">
                      <p className="smd-profile-menu__name">{displayName}</p>
                      {email && <p className="smd-profile-menu__email">{email}</p>}
                      <p className="smd-profile-menu__role">
                        <span className={roleBadgeClass}>{roleLabel}</span>
                      </p>
                    </div>

                    <div className="smd-profile-menu__divider" role="separator" />

                    <button
                      type="button"
                      role="menuitem"
                      className="smd-profile-menu__item"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        navigate('/profile');
                      }}
                    >
                      <UserCircle size={16} strokeWidth={1.85} aria-hidden="true" />
                      <span>Profile</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="smd-profile-menu__item"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        navigate('/settings');
                      }}
                    >
                      <Settings size={16} strokeWidth={1.85} aria-hidden="true" />
                      <span>Settings</span>
                    </button>

                    <div className="smd-profile-menu__divider" role="separator" />

                    {signOutError && (
                      <div className="smd-profile-menu__error" role="alert">
                        <AlertCircle size={15} aria-hidden="true" />
                        <span>{signOutError}</span>
                      </div>
                    )}

                    <button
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
        </header>

        <main id="sis-main-content" className="sis-main">
          {children}
        </main>
      </div>

      {paletteOpen && (
        <div
          className="sis-palette-backdrop sis-no-print"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setPaletteOpen(false);
            }
          }}
        >
          <div
            className="sis-palette-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Quick search and navigation"
          >
            <div className="sis-palette-head">
              <Search size={18} strokeWidth={2} aria-hidden="true" />
              <input
                ref={paletteInputRef}
                type="search"
                className="sis-palette-input"
                placeholder="Search students, faculty, departments, subjects, or pages…"
                value={searchTerm}
                onChange={(event) => {
                  setSearchTerm(event.target.value);
                  setActiveResultIdx(0);
                }}
                onKeyDown={handlePaletteKeyDown}
                aria-label="Quick search query"
              />
              <button
                type="button"
                className="smd-modal__close"
                onClick={() => setPaletteOpen(false)}
                aria-label="Close quick search"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="sis-palette-list" role="listbox" aria-label="Search results">
              {searchLoading && (
                <div className="sis-palette-empty" role="status">
                  Searching records…
                </div>
              )}

              {!searchLoading && searchError && (
                <p className="sis-palette-empty" role="alert">
                  {searchError}
                </p>
              )}

              {!searchLoading && combinedPaletteItems.length === 0 && (
                <p className="sis-palette-empty">
                  No matches found for &ldquo;{searchTerm.trim()}&rdquo;.
                </p>
              )}

              {groupedPaletteSections.map((section) => (
                <div key={section.group}>
                  <p className="sis-palette-group">{section.group}</p>
                  {section.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={item.flatIndex === activeResultIdx}
                      className={
                        item.flatIndex === activeResultIdx
                          ? 'sis-palette-item sis-palette-item--active'
                          : 'sis-palette-item'
                      }
                      onMouseEnter={() => setActiveResultIdx(item.flatIndex)}
                      onClick={() => {
                        navigate(item.path);
                        setPaletteOpen(false);
                      }}
                    >
                      <span>{item.label}</span>
                      {item.meta && <span className="sis-palette-item__meta">{item.meta}</span>}
                    </button>
                  ))}
                </div>
              ))}
            </div>

            <div className="sis-palette-hint">
              <span>Arrow keys to navigate</span>
              <span>Enter to open</span>
              <span>Esc to close</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
