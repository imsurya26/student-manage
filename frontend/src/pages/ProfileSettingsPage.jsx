import { useCallback, useEffect, useState } from 'react';
import { Moon, Save, Settings, Sun, User, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../services/sisApi';

const DEFAULT_SCALE = {
  label: 'Generic 10-point credit-weighted scale (configurable)',
  passMin: 40,
  bands: [
    { grade: 'O', min: 90, points: 10 },
    { grade: 'A+', min: 80, points: 9 },
    { grade: 'A', min: 70, points: 8 },
    { grade: 'B+', min: 60, points: 7 },
    { grade: 'B', min: 50, points: 6 },
    { grade: 'C', min: 40, points: 5 },
    { grade: 'F', min: 0, points: 0 },
  ],
};

function getInitialTheme() {
  try {
    const stored = localStorage.getItem('smd-theme');
    if (stored === 'dark' || stored === 'light') {
      return stored;
    }
  } catch {
    // Ignore storage access errors.
  }
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export default function ProfileSettingsPage({ defaultTab = 'profile' }) {
  const { profile, isAdmin, accessToken, refreshProfile } = useAuth();
  const [activeTab, setActiveTab] = useState(defaultTab === 'settings' ? 'settings' : 'profile');
  const [theme, setTheme] = useState(getInitialTheme);

  const [fullName, setFullName] = useState(profile?.full_name || '');
  const [savingProfile, setSavingProfile] = useState(false);

  const [threshold, setThreshold] = useState({
    percent: 75,
    lateCountsAsPresent: true,
    excusedExcluded: true,
  });
  const [scale, setScale] = useState(DEFAULT_SCALE);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    setActiveTab(defaultTab === 'settings' ? 'settings' : 'profile');
  }, [defaultTab]);

  useEffect(() => {
    setFullName(profile?.full_name || '');
  }, [profile?.full_name]);

  const loadSettings = useCallback(
    async (signal) => {
      if (!isAdmin) {
        return;
      }
      setLoadingSettings(true);
      try {
        const res = await apiFetch('/api/settings', { accessToken, signal });
        if (signal?.aborted) {
          return;
        }
        const map = res?.settings || res || {};
        const attCfg =
          map.low_attendance_threshold ||
          (Array.isArray(res) ? res.find((r) => r.key === 'low_attendance_threshold')?.value : null);
        const gradeCfg =
          map.grading_scale ||
          (Array.isArray(res) ? res.find((r) => r.key === 'grading_scale')?.value : null);

        if (attCfg && typeof attCfg === 'object') {
          setThreshold({
            percent: Number(attCfg.percent ?? 75),
            lateCountsAsPresent: attCfg.lateCountsAsPresent !== false,
            excusedExcluded: attCfg.excusedExcluded !== false,
          });
        }
        if (gradeCfg && Array.isArray(gradeCfg.bands)) {
          setScale(gradeCfg);
        }
      } catch {
        // Keep defaults if settings cannot be fetched.
      } finally {
        if (!signal?.aborted) {
          setLoadingSettings(false);
        }
      }
    },
    [accessToken, isAdmin]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadSettings(controller.signal);
    return () => controller.abort();
  }, [loadSettings]);

  function applyTheme(nextTheme) {
    setTheme(nextTheme);
    document.documentElement.dataset.theme = nextTheme;
    try {
      localStorage.setItem('smd-theme', nextTheme);
    } catch {
      // Ignore storage access errors.
    }
  }

  async function handleSaveProfile(event) {
    event.preventDefault();
    const trimmed = fullName.trim();
    if (!trimmed) {
      setFeedback({ type: 'error', message: 'Full name cannot be empty.' });
      return;
    }
    setSavingProfile(true);
    setFeedback(null);
    try {
      await apiFetch('/api/profile', {
        method: 'PATCH',
        body: { full_name: trimmed },
        accessToken,
      });
      await refreshProfile();
      setFeedback({ type: 'success', message: 'Profile updated.' });
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to update profile.' });
    } finally {
      setSavingProfile(false);
    }
  }

  function updateBand(index, key, rawValue) {
    setScale((prev) => ({
      ...prev,
      bands: prev.bands.map((band, idx) =>
        idx === index
          ? {
              ...band,
              [key]: key === 'grade' ? rawValue : Number(rawValue),
            }
          : band
      ),
    }));
  }

  async function handleSaveSettings(event) {
    event.preventDefault();
    if (!isAdmin) {
      return;
    }
    setSavingSettings(true);
    setFeedback(null);
    try {
      await Promise.all([
        apiFetch('/api/settings/low_attendance_threshold', {
          method: 'PUT',
          body: {
            value: {
              percent: Number(threshold.percent),
              lateCountsAsPresent: Boolean(threshold.lateCountsAsPresent),
              excusedExcluded: Boolean(threshold.excusedExcluded),
            },
          },
          accessToken,
        }),
        apiFetch('/api/settings/grading_scale', {
          method: 'PUT',
          body: {
            value: {
              label: scale.label.trim(),
              passMin: Number(scale.passMin),
              bands: scale.bands.map((b) => ({
                grade: String(b.grade).trim(),
                min: Number(b.min),
                points: Number(b.points),
              })),
            },
          },
          accessToken,
        }),
      ]);
      setFeedback({ type: 'success', message: 'System settings saved.' });
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message || 'Unable to save system settings.' });
    } finally {
      setSavingSettings(false);
    }
  }

  return (
    <div className="sis-page">
      <header className="sis-page-head">
        <div className="sis-page-head__copy">
          <h1 className="sis-page-head__title">
            {activeTab === 'settings' ? 'Settings' : 'Account Profile'}
          </h1>
          <p className="sis-page-head__subtitle">
            Manage your account details, appearance preference, and institutional calculation rules.
          </p>
        </div>
      </header>

      {feedback && (
        <div
          className={`smd-banner ${feedback.type === 'error' ? 'smd-banner--error' : 'smd-banner--success'}`}
          role={feedback.type === 'error' ? 'alert' : 'status'}
        >
          <span>{feedback.message}</span>
          <button type="button" className="smd-banner__close" onClick={() => setFeedback(null)} aria-label="Dismiss notification">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="sis-tabs" role="tablist" aria-label="Profile and settings">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'profile'}
          className={activeTab === 'profile' ? 'sis-tab sis-tab--active' : 'sis-tab'}
          onClick={() => setActiveTab('profile')}
        >
          <User size={15} aria-hidden="true" />
          <span>Profile</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'settings'}
          className={activeTab === 'settings' ? 'sis-tab sis-tab--active' : 'sis-tab'}
          onClick={() => setActiveTab('settings')}
        >
          <Settings size={15} aria-hidden="true" />
          <span>Settings</span>
        </button>
      </div>

      {activeTab === 'profile' ? (
        <div className="sis-grid-2">
          <section className="sis-panel">
            <h2 className="sis-panel__title">Profile Details</h2>
            <form className="smd-modal__body" onSubmit={handleSaveProfile} style={{ padding: 0 }}>
              <div className="smd-field">
                <label htmlFor="prof-name" className="sis-label">Full Name</label>
                <input
                  id="prof-name"
                  className="sis-input"
                  required
                  maxLength={120}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
              </div>
              <div className="smd-field">
                <span className="sis-label">Email</span>
                <p className="sis-meta-item__value">{profile?.email || 'Unavailable'}</p>
              </div>
              <div>
                <button type="submit" className="smd-btn smd-btn--primary smd-btn--sm" disabled={savingProfile}>
                  <Save size={14} aria-hidden="true" />
                  <span>{savingProfile ? 'Saving…' : 'Save Name'}</span>
                </button>
              </div>
            </form>
          </section>

          <section className="sis-panel">
            <h2 className="sis-panel__title">Account Overview</h2>
            <div className="sis-meta-list">
              <div className="sis-meta-item">
                <span className="sis-meta-item__label">Assigned Role</span>
                <span className="sis-badge sis-badge--accent">{profile?.role || 'student'}</span>
              </div>
              <div className="sis-meta-item">
                <span className="sis-meta-item__label">Account ID</span>
                <span className="sis-code-chip">{profile?.id ? String(profile.id).slice(0, 12) : 'Unavailable'}</span>
              </div>
              <div className="sis-meta-item">
                <span className="sis-meta-item__label">Email Verified</span>
                <span className="sis-meta-item__value">{profile?.email_confirmed_at ? 'Yes' : 'Active session'}</span>
              </div>
              <div className="sis-meta-item">
                <span className="sis-meta-item__label">Created</span>
                <span className="sis-meta-item__value">
                  {profile?.created_at ? new Date(profile.created_at).toLocaleDateString() : 'Unavailable'}
                </span>
              </div>
            </div>
          </section>
        </div>
      ) : (
        <div className="sis-page">
          <section className="sis-panel">
            <h2 className="sis-panel__title">Appearance</h2>
            <p className="sis-panel__subtitle">Saved locally under <code className="sis-code-chip">smd-theme</code>.</p>
            <div className="sis-page-head__actions">
              <button
                type="button"
                className={theme === 'light' ? 'smd-btn smd-btn--primary smd-btn--sm' : 'smd-btn smd-btn--secondary smd-btn--sm'}
                onClick={() => applyTheme('light')}
              >
                <Sun size={14} aria-hidden="true" />
                <span>Light Theme</span>
              </button>
              <button
                type="button"
                className={theme === 'dark' ? 'smd-btn smd-btn--primary smd-btn--sm' : 'smd-btn smd-btn--secondary smd-btn--sm'}
                onClick={() => applyTheme('dark')}
              >
                <Moon size={14} aria-hidden="true" />
                <span>Dark Theme</span>
              </button>
            </div>
          </section>

          {isAdmin ? (
            <section className="sis-panel">
              <h2 className="sis-panel__title">Institutional Calculation Rules</h2>
              <p className="sis-panel__subtitle">Configure low-attendance alerts and the grading scale used across reports and transcripts.</p>

              {loadingSettings ? (
                <p className="sis-muted">Loading current settings…</p>
              ) : (
                <form className="sis-page" onSubmit={handleSaveSettings}>
                  <div className="sis-form-grid">
                    <div className="smd-field">
                      <label htmlFor="set-att-pct" className="sis-label">Low Attendance Threshold (%)</label>
                      <input
                        id="set-att-pct"
                        type="number"
                        min={1}
                        max={100}
                        className="sis-input"
                        required
                        value={threshold.percent}
                        onChange={(e) => setThreshold((prev) => ({ ...prev, percent: Number(e.target.value) }))}
                      />
                    </div>
                    <div className="smd-field">
                      <label htmlFor="set-pass-min" className="sis-label">Passing Minimum (%)</label>
                      <input
                        id="set-pass-min"
                        type="number"
                        min={0}
                        max={100}
                        className="sis-input"
                        required
                        value={scale.passMin}
                        onChange={(e) => setScale((prev) => ({ ...prev, passMin: Number(e.target.value) }))}
                      />
                    </div>
                    <label className="sis-checkbox-row">
                      <input
                        type="checkbox"
                        checked={Boolean(threshold.lateCountsAsPresent)}
                        onChange={(e) => setThreshold((prev) => ({ ...prev, lateCountsAsPresent: e.target.checked }))}
                      />
                      <span>Count &ldquo;Late&rdquo; as present</span>
                    </label>
                    <label className="sis-checkbox-row">
                      <input
                        type="checkbox"
                        checked={Boolean(threshold.excusedExcluded)}
                        onChange={(e) => setThreshold((prev) => ({ ...prev, excusedExcluded: e.target.checked }))}
                      />
                      <span>Exclude &ldquo;Excused&rdquo; from denominator</span>
                    </label>
                    <div className="smd-field sis-form-span-2">
                      <label htmlFor="set-scale-label" className="sis-label">Grading Scale Label</label>
                      <input
                        id="set-scale-label"
                        className="sis-input"
                        required
                        maxLength={120}
                        value={scale.label}
                        onChange={(e) => setScale((prev) => ({ ...prev, label: e.target.value }))}
                      />
                    </div>
                  </div>

                  <div className="sis-table-wrap">
                    <table className="sis-table">
                      <thead>
                        <tr>
                          <th>Grade</th>
                          <th>Minimum %</th>
                          <th>Grade Points</th>
                        </tr>
                      </thead>
                      <tbody>
                        {scale.bands.map((band, index) => (
                          <tr key={index}>
                            <td>
                              <input
                                type="text"
                                className="sis-input sis-input--compact"
                                maxLength={6}
                                aria-label={`Grade band ${index + 1} label`}
                                value={band.grade}
                                onChange={(e) => updateBand(index, 'grade', e.target.value)}
                              />
                            </td>
                            <td>
                              <input
                                type="number"
                                min={0}
                                max={100}
                                className="sis-input sis-input--compact"
                                aria-label={`Grade ${band.grade} minimum percent`}
                                value={band.min}
                                onChange={(e) => updateBand(index, 'min', e.target.value)}
                              />
                            </td>
                            <td>
                              <input
                                type="number"
                                min={0}
                                max={10}
                                step="0.5"
                                className="sis-input sis-input--compact"
                                aria-label={`Grade ${band.grade} points`}
                                value={band.points}
                                onChange={(e) => updateBand(index, 'points', e.target.value)}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div>
                    <button type="submit" className="smd-btn smd-btn--primary" disabled={savingSettings}>
                      <Save size={14} aria-hidden="true" />
                      <span>{savingSettings ? 'Saving…' : 'Save Settings'}</span>
                    </button>
                  </div>
                </form>
              )}
            </section>
          ) : (
            <section className="sis-panel">
              <h2 className="sis-panel__title">Institutional Settings</h2>
              <p className="sis-panel__subtitle">
                Low-attendance thresholds and grading scales can only be modified by administrators.
              </p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
