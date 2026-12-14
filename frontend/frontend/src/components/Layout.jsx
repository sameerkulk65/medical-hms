import { useEffect, useState } from 'react';

import {
  LayoutDashboard,
  Users,
  UserRound,
  Stethoscope,
  CalendarDays,
  BedDouble,
  Pill,
  FlaskConical,
  Wallet,
  ShieldCheck,
  ClipboardList,
  FolderOpen,
  Monitor,
    Sun,
  Moon,
  ChevronDown,
  ChevronRight,
  FileText,
  MoreHorizontal,
  Menu,
  Search,
  X
} from 'lucide-react';

import hospitalLogo from '../assets/shri-krishna-logo.jpeg';
import companyLogo from '../assets/branding/company-logo-cropped.jpeg';

import { useAuth } from '../auth/AuthContext';
import NotificationBell from './NotificationBell';

const ROLE_LABELS = {
  SUPER_ADMIN: 'Super Admin',
  HOSPITAL_ADMIN: 'Hospital Admin',
  DOCTOR: 'Doctor',
  NURSE: 'Nurse',
  RECEPTIONIST: 'Receptionist',
  PHARMACIST: 'Pharmacist',
  LAB_TECHNICIAN: 'Lab Technician',
  ACCOUNTANT: 'Accountant',
  HR_MANAGER: 'HR Manager',
  HOUSEKEEPING: 'Housekeeping',
  PATIENT: 'Patient'
};

function userInitials(name) {
  const clean = String(name || '')
    .replace(/^(Dr|Mr|Ms|Mrs|Sr)\.?\s+/i, '')
    .trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (!parts.length) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

// Navigation permissions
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
  { path: 'documents', label: 'Document Library', title: 'Document Library', permission: 'reports:read' },
  { path: 'audit', label: 'Audit Log', title: 'Audit Log', permission: 'audit:read' },
  { path: 'sessions', label: 'My Sessions', title: 'My Sessions', permission: null }
];

// Navigation icons
const ICONS = {
  dashboard: LayoutDashboard,
  patients: Users,
  appointments: CalendarDays,
  admissions: BedDouble,
  discharges: FileText,
  doctors: Stethoscope,
  nurses: UserRound,
  pharmacy: Pill,
  laboratory: FlaskConical,
  billing: Wallet,
  insurance: ShieldCheck,
  documents: FolderOpen,
  audit: ClipboardList,
  sessions: Monitor
};

// Sidebar navigation groups
const NAV_GROUPS = [
  {
    key: 'dashboard',
    label: 'Dashboard',
    paths: ['dashboard']
  },
  {
    key: 'patients',
    label: 'Patients',
    paths: ['patients']
  },
  {
    key: 'staff',
    label: 'Staff',
    icon: Users,
    paths: ['doctors', 'nurses'],
    childLabels: {
      doctors: 'Doctors',
      nurses: 'Nurses'
    }
  },
  {
    key: 'wards',
    label: 'Wards & Beds',
    icon: BedDouble,
    paths: ['admissions', 'discharges'],
    childLabels: {
      admissions: 'Admissions & Beds',
      discharges: 'Discharges'
    }
  },
  {
    key: 'pharmacy',
    label: 'Pharmacy',
    paths: ['pharmacy']
  },
  {
    key: 'more',
    label: 'More',
    icon: MoreHorizontal,
    forceDropdown: true,
    paths: ['laboratory', 'insurance', 'billing', 'documents', 'audit', 'sessions'],
    childLabels: {
      laboratory: 'Laboratory',
      insurance: 'Insurance',
      billing: 'Finance',
      documents: 'Document Library',
      audit: 'Audit Log',
      sessions: 'My Sessions'
    }
  }
];

// Read saved theme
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
  const [openGroup, setOpenGroup] = useState(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickQuery, setQuickQuery] = useState('');

  // Save theme preference
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('medicare-theme', theme);
    } catch {
      // Theme simply is not remembered.
    }
  }, [theme]);

  useEffect(() => {
    const onKey = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setQuickOpen(open => !open);
        setQuickQuery('');
      } else if (event.key === 'Escape') {
        setMobileNavOpen(false);
        setQuickOpen(false);
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const go = path => {
    setMobileNavOpen(false);
    setQuickOpen(false);
    setQuickQuery('');
    navigate(path);
  };

  // Check navigation permissions
  const visible = (path) => {
    const item = NAV_ITEMS.find((entry) => entry.path === path);

    return item && (!item.permission || can(item.permission));
  };

  const quickItems = NAV_ITEMS.filter(item => visible(item.path)).filter(item => {
    const q = quickQuery.trim().toLowerCase();

    return !q || item.label.toLowerCase().includes(q) || item.title.toLowerCase().includes(q) || item.path.toLowerCase().includes(q);
  });

  const current =
    NAV_ITEMS.find((item) => item.path === route) || NAV_ITEMS[0];

  // Render sidebar groups
  function renderGroup(group) {
    const paths = group.paths.filter(visible);

    if (!paths.length) {
      return null;
    }

    const label = (path) =>
      (group.childLabels && group.childLabels[path]) ||
      NAV_ITEMS.find((entry) => entry.path === path).label;

    // Single navigation item
    if (paths.length === 1 && !group.forceDropdown) {
      const path = paths[0];
      const Icon = ICONS[path];

      return (
        <button
          key={group.key}
          type="button"
          className={`menu ${path === route ? 'active' : ''}`}
          aria-current={path === route ? 'page' : undefined}
          onClick={() => go(path)}
        >
          {Icon && (
            <Icon size={13} strokeWidth={1.3} aria-hidden="true" />
          )}

          <span>{group.label}</span>
        </button>
      );
    }

    // Expandable navigation group
    const inside = paths.includes(route);

    const open =
      openGroup === group.key ||
      (openGroup === null && inside);

    const GroupIcon = group.icon || Users;

    return (
      <div key={group.key} className="menu-group">

        <button
          type="button"
          className={`menu ${inside ? 'active' : ''}`}
          aria-expanded={open}
          onClick={() => setOpenGroup(open ? '' : group.key)}
        >
          <GroupIcon
            size={13}
            strokeWidth={1.3}
            aria-hidden="true"
          />

          <span>{group.label}</span>

          {open ? (
            <ChevronDown className="menu-caret" size={15} />
          ) : (
            <ChevronRight className="menu-caret" size={15} />
          )}
        </button>

        {open &&
          paths.map((path) => {
            const Icon = ICONS[path];

            return (
              <button
                key={path}
                type="button"
                className={`menu menu-sub ${path === route ? 'active' : ''}`}
                aria-current={path === route ? 'page' : undefined}
                onClick={() => go(path)}
              >
                {Icon && (
                  <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
                )}

                <span>{label(path)}</span>
              </button>
            );
          })}

      </div>
    );
  }

  return (
    <div className={`dashboard theme-${theme}`}>
      {mobileNavOpen && (
        <div
          className="mobile-nav-backdrop"
          aria-hidden="true"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside className={`sidebar ${mobileNavOpen ? 'open' : ''}`}>

        <div className="sidebar-brand-row">
          <div className="sidebar-brand">
            <img
              className="sidebar-logo"
              src={hospitalLogo}
              width="72"
              height="72"
              alt="Shri Krishna Hospital, Jamkhandi"
            />
            <h2>Shri Krishna Hospital</h2>
          </div>
          <button
            type="button"
            className="sidebar-close-btn"
            aria-label="Close navigation menu"
            onClick={() => setMobileNavOpen(false)}
          >
            <X size={20} />
          </button>
        </div>

        <p className="sidebar-label">
          MAIN MENU
        </p>

        <nav aria-label="Main menu">
          {NAV_GROUPS.map(renderGroup)}
        </nav>

      </aside>

      {/* Main Content */}
      <main className="main-content">

        {/* Top Navigation */}
        <header className="topbar">

          <div className="topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              aria-label="Open navigation menu"
              aria-expanded={mobileNavOpen}
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu size={21} />
            </button>

            <div className="topbar-title">
              <h2>{current.title}</h2>
              <p>Medicare Hospital Management System</p>
            </div>
          </div>

          <div className="topbar-actions">

            <button
              type="button"
              className="topbar-quick-btn"
              onClick={() => { setQuickOpen(true); setQuickQuery(''); }}
              title="Quick jump to any module (Ctrl+K)"
            >
              <Search size={15} aria-hidden="true" />
              <span>Quick jump</span>
              <kbd>Ctrl K</kbd>
            </button>

            <NotificationBell navigate={navigate} />

            {user && (
              <button
                type="button"
                className="topbar-user-pill"
                onClick={() => go('sessions')}
                title={`Signed in as ${user.displayName}${user.email ? ` (${user.email})` : ''} — click for My Sessions`}
              >
                <span className="topbar-avatar" aria-hidden="true">{userInitials(user.displayName)}</span>
                <span className="topbar-user-meta">
                  <strong>{user.displayName}</strong>
                  <small>{ROLE_LABELS[user.role] || user.role}</small>
                </span>
              </button>
            )}

            {/* Theme toggle + Sign out, beside the account pill */}
            <div className="topbar-icon-group">
              <button
                type="button"
                className="topbar-icon-btn"
                onClick={() => setTheme((value) => (value === 'light' ? 'dark' : 'light'))}
                aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
                aria-pressed={theme === 'dark'}
                title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              >
                {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}
              </button>

              <button
                type="button"
                className="topbar-icon-btn topbar-signout-btn"
                onClick={logout}
                aria-label="Sign out"
                title="Sign out"
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 4H5v16h5" />
                  <path d="M9 12h11" />
                  <path d="M15 7l5 5-5 5" />
                </svg>
              </button>
            </div>

          </div>
        </header>

        {quickOpen && (
          <div className="hms-overlay" onMouseDown={event => event.target === event.currentTarget && setQuickOpen(false)}>
            <div className="hms-modal small quick-jump-modal" role="dialog" aria-modal="true" aria-label="Quick navigation">
              <div className="hms-modal-head">
                <h3>Jump to module</h3>
                <button type="button" aria-label="Close" onClick={() => setQuickOpen(false)}>×</button>
              </div>
              <div className="hms-modal-body">
                <input
                  type="search"
                  className="hms-input"
                  autoFocus
                  value={quickQuery}
                  onChange={event => setQuickQuery(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && quickItems[0]) go(quickItems[0].path);
                  }}
                  placeholder="Type a module name (e.g. patients, billing, lab, doctors)…"
                />
                <ul className="quick-jump-list">
                  {quickItems.length === 0 ? (
                    <li className="hms-muted" style={{ padding: '12px 10px' }}>No matching module</li>
                  ) : quickItems.map(item => {
                    const Icon = ICONS[item.path];

                    return (
                      <li key={item.path}>
                        <button type="button" className={item.path === route ? 'is-current' : ''} onClick={() => go(item.path)}>
                          {Icon && <Icon size={16} aria-hidden="true" />}
                          <span>{item.label}</span>
                          {item.path === route && <small>Current</small>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* Read-only Account Warning */}
        {user.accessMode === 'READ_ONLY' && (
          <div className="hms-error" role="status">
            You are on leave: this account is read-only.
          </div>
        )}

        {/* Page Content */}
        {children}

        {/* Footer with Subtle Company Branding */}
        <footer className="app-footer">

          <span className="footer-credit">
            Designed and developed by Neuronix Technology
          </span>

          <img
            src={companyLogo}
            alt="Neuronix Technology"
            className="footer-company-logo"
          />

        </footer>

      </main>

    </div>
  );
}