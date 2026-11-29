import { useEffect, useState } from 'react';
import medicalBrandIcon from '../assets/medicare-medical-brand-icon.png';
import { useAuth } from '../auth/AuthContext';

// One entry per sidebar item. A user sees an item only when the backend would
// let them read that module; the API still enforces the permission itself.
export const NAV_ITEMS = [
  { path: 'dashboard', label: 'Dashboard', title: 'Dashboard', permission: null },
  { path: 'patients', label: 'Patients', title: 'Patient Management', permission: 'patients:read' },
  { path: 'appointments', label: 'Appointments', title: 'Appointments', permission: 'appointments:read' },
  { path: 'admissions', label: 'Admissions', title: 'Admissions', permission: 'admissions:read' },
  { path: 'discharges', label: 'Discharge Management', title: 'Discharge Management', permission: 'discharge:read' },
  { path: 'doctors', label: 'Doctors', title: 'Doctors', permission: 'doctors:read' },
  { path: 'nurses', label: 'Nurses', title: 'Nurses', permission: 'nurses:read' },
  { path: 'pharmacy', label: 'Pharmacy', title: 'Pharmacy', permission: 'pharmacy:read' },
  { path: 'laboratory', label: 'Laboratory', title: 'Laboratory', permission: 'lab:read' },
  { path: 'billing', label: 'Billing', title: 'Billing & Payments', permission: 'billing:read' },
  { path: 'insurance', label: 'Insurance Management', title: 'Insurance Management', permission: 'insurance:read' },
  { path: 'audit', label: 'Audit Log', title: 'Audit Log', permission: 'audit:read' },
  { path: 'sessions', label: 'My Sessions', title: 'My Sessions', permission: null }
];

function readTheme() {
  try {
    return localStorage.getItem('medicare-theme') || 'light';
  } catch {
    return 'light';
  }
}

export default function Layout({ route, navigate, children }) {
  const { user, can, logout } = useAuth();
  const [theme, setTheme] = useState(readTheme);

  useEffect(() => {
    try {
      localStorage.setItem('medicare-theme', theme);
    } catch {
      // Theme simply is not remembered.
    }
  }, [theme]);

  const items = NAV_ITEMS.filter(item => !item.permission || can(item.permission));
  const current = NAV_ITEMS.find(item => item.path === route) || NAV_ITEMS[0];

  return (
    <div className={`dashboard theme-${theme}`}>
      <aside className="sidebar">
        <h2>Medicare HMS</h2>
        <p className="sidebar-label">MAIN MENU</p>

        <nav aria-label="Main menu">
          {items.map(item => (
            <button
              key={item.path}
              type="button"
              className={`menu ${item.path === route ? 'active' : ''}`}
              aria-current={item.path === route ? 'page' : undefined}
              onClick={() => navigate(item.path)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <button type="button" className="logout" onClick={logout}>Sign Out</button>

        <button
          type="button"
          className="sidebar-theme-toggle"
          onClick={() => setTheme(value => (value === 'light' ? 'dark' : 'light'))}
          aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
          aria-pressed={theme === 'dark'}
          title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
        >
          {theme === 'light' ? (
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2 M12 20v2 M4.93 4.93l1.42 1.42 M17.65 17.65l1.42 1.42 M2 12h2 M20 12h2 M4.93 19.07l1.42-1.42 M17.65 6.35l1.42-1.42" />
            </svg>
          )}
        </button>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <h2>{current.title}</h2>
            <p>Medicare Hospital Management System</p>
          </div>

          <div className="topbar-actions">
            <div className="profile">
              <span>Account</span>
              <div>
                <strong>{user.displayName}</strong>
                <small>{user.role.replace(/_/g, ' ')}</small>
              </div>
            </div>

            <div className="dashboard-medical-logo" aria-label="Medicare medical logo">
              <img src={medicalBrandIcon} alt="Medicare medical emblem" />
            </div>
          </div>
        </header>

        {user.accessMode === 'READ_ONLY' && (
          <div className="hms-error" role="status">You are on leave: this account is read-only.</div>
        )}

        {children}
      </main>
    </div>
  );
}
