import medicalBrandIcon from './assets/medicare-medical-brand-icon.png';
import { useEffect, useState } from 'react';
import './App.css';

// Default: same-origin '/api'. In development Vite proxies it to the backend on
// port 5000 (see vite.config.js). Set VITE_API_URL (full URL ending in /api) in
// frontend/frontend/.env.local only when the API is hosted on another origin.
const API_URL = import.meta.env.VITE_API_URL || '/api';

const emptyPatient = {
  firstName: '',
  lastName: '',
  dateOfBirth: '',
  gender: 'UNDISCLOSED',
  bloodGroup: 'UNKNOWN',
  phone: '',
  email: '',
  address: '',
  emergencyContactName: '',
  emergencyContactPhone: '',
  allergies: ''
};

function App() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [user, setUser] = useState(null);
  const [accessToken, setAccessToken] = useState('');
  // Dashboard theme preference
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('medicare-theme') || 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('medicare-theme', theme);
    } catch (error) {
      console.warn('Unable to save theme preference:', error);
    }
  }, [theme]);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Patient module state
  const [view, setView] = useState('dashboard');
  const [patients, setPatients] = useState([]);
  const [patientCount, setPatientCount] = useState(0);
  const [patientLoading, setPatientLoading] = useState(false);

  const [patientError, setPatientError] = useState('');
  const [search, setSearch] = useState('');
  const [patientForm, setPatientForm] = useState(emptyPatient);
  const [editingPatient, setEditingPatient] = useState(null);

  // Live dashboard data
  const [dashboardStats, setDashboardStats] = useState({
    totalPatients: 0,
    totalDoctors: 0,
    totalNurses: 0,
    todayAppointments: 0,
    recentPatients: []
  });
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardError, setDashboardError] = useState('');

  // Doctor and nurse management
  const [staffMembers, setStaffMembers] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [staffLoading, setStaffLoading] = useState(false);
  const [staffError, setStaffError] = useState('');
  const [staffSuccess, setStaffSuccess] = useState('');
  const [staffFilter, setStaffFilter] = useState('ALL');
  const [staffForm, setStaffForm] = useState({
    employeeType: 'DOCTOR', firstName: '', lastName: '', email: '', phone: '',
    gender: 'UNDISCLOSED', dateOfBirth: '', address: '', qualification: '',
    departmentId: '', joiningDate: new Date().toISOString().slice(0, 10),
    specialization: '', medicalRegistrationNumber: '', registrationCouncil: '',
    opdRoom: '', consultationFee: '0', experienceYears: '0', bio: '',
    nursingQualification: '', nursingRegistrationNumber: '', availableShifts: []
  });

  // Common API request
  async function apiRequest(endpoint, options = {}) {
    const response = await fetch(`${API_URL}${endpoint}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        ...options.headers
      },
      credentials: 'include'
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || 'Request failed');
    }

    return data;
  }

  // Login
  async function handleLogin(e) {
    e.preventDefault();
    setLoading(true);
    setError('');
    setSuccess('');

    try {
      const response = await fetch(`${API_URL}/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        credentials: 'include',
        body: JSON.stringify({ email, password })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || 'Login failed');
      }

      setUser(data.user);
      setAccessToken(data.accessToken);
      setPassword('');
      setView('dashboard');

    } catch (err) {
      setError(err.message || 'Unable to connect to server.');
    } finally {
      setLoading(false);
    }
  }

  // Change mandatory password
  async function handleChangePassword(e) {
    e.preventDefault();
    setLoading(true);
    setError('');

    if (newPassword.length < 12) {
      setError('New password must contain at least 12 characters.');
      setLoading(false);
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      setLoading(false);
      return;
    }

    try {
      const response = await fetch(
        `${API_URL}/auth/change-password`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`
          },
          credentials: 'include',
          body: JSON.stringify({
            currentPassword,
            newPassword,
            confirmPassword
          })
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || 'Password change failed');
      }

      setUser(null);
      setAccessToken('');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPassword('');
      setSuccess('Password changed successfully. Please sign in again.');

    } catch (err) {
      setError(err.message || 'Unable to change password.');
    } finally {
      setLoading(false);
    }
  }

  // Logout
  async function handleLogout() {
    try {
      await fetch(`${API_URL}/auth/logout`, {
        method: 'POST',
        credentials: 'include'
      });
    } catch (err) {
      console.error('Logout request failed:', err);
    }

    setUser(null);
    setAccessToken('');
    setPassword('');
    setError('');
    setSuccess('');
    setPatients([]);
    setPatientCount(0);
  }

  // Load patient list
  async function loadPatients(searchValue = search) {
    setPatientLoading(true);
    setPatientError('');

    try {
      const params = new URLSearchParams({
        page: '1',
        limit: '50',
        search: searchValue
      });

      const data = await apiRequest(`/patients?${params.toString()}`);

      setPatients(data.patients || []);
      setPatientCount(data.pagination?.total || 0);

    } catch (err) {
      setPatientError(err.message);
    } finally {
      setPatientLoading(false);
    }
  }

  // Load live dashboard statistics from the protected dashboard API
  async function loadDashboardStats() {
    setDashboardLoading(true);
    setDashboardError('');

    try {
      const result = await apiRequest('/dashboard');
      const stats = result.data || {};

      setDashboardStats({
        totalPatients: Number(stats.totalPatients || 0),
        totalDoctors: Number(stats.totalDoctors || 0),
        totalNurses: Number(stats.totalNurses || 0),
        todayAppointments: Number(stats.todayAppointments || 0),
        recentPatients: Array.isArray(stats.recentPatients)
          ? stats.recentPatients
          : []
      });

      setPatientCount(Number(stats.totalPatients || 0));
    } catch (err) {
      setDashboardError(err.message || 'Unable to load dashboard statistics.');
      console.error('Dashboard statistics:', err);
    } finally {
      setDashboardLoading(false);
    }
  }

  // Load dashboard data after login and whenever the user returns to Dashboard
  useEffect(() => {
    if (user && accessToken && view === 'dashboard') {
      loadDashboardStats();
    }
  }, [user, accessToken, view]);

  // Navigate to dashboard
  function openDashboard() {
    setView('dashboard');
  }

  // Navigate to patients
  function openPatients() {
    setView('patients');
    setSearch('');
    setEditingPatient(null);
    setPatientForm(emptyPatient);
    loadPatients('');
  }

  // Open registration form
  function openPatientForm(patient = null) {
    setEditingPatient(patient);

    if (patient) {
      setPatientForm({
        firstName: patient.firstName || '',
        lastName: patient.lastName || '',
        dateOfBirth: patient.dateOfBirth
          ? patient.dateOfBirth.slice(0, 10)
          : '',
        gender: patient.gender || 'UNDISCLOSED',
        bloodGroup: patient.bloodGroup || 'UNKNOWN',
        phone: patient.phone || '',
        email: patient.email || '',
        address: patient.address || '',
        emergencyContactName: patient.emergencyContactName || '',
        emergencyContactPhone: patient.emergencyContactPhone || '',
        allergies: patient.allergies || ''
      });
    } else {
      setPatientForm(emptyPatient);
    }

    setPatientError('');
    setView('patient-form');
  }

  // Handle form changes
  function handlePatientInput(e) {
    const { name, value } = e.target;

    setPatientForm(previous => ({
      ...previous,
      [name]: value
    }));
  }

  // Register or update patient
  async function handlePatientSubmit(e) {
    e.preventDefault();
    setPatientLoading(true);
    setPatientError('');

    try {
      const endpoint = editingPatient
        ? `/patients/${editingPatient.id}`
        : '/patients';

      const method = editingPatient ? 'PATCH' : 'POST';

      const data = await apiRequest(endpoint, {
        method,
        body: JSON.stringify(patientForm)
      });

      setSuccess(data.message || 'Patient saved successfully.');

      setPatientForm(emptyPatient);
      setEditingPatient(null);

      setView('patients');
      await loadPatients('');

    } catch (err) {
      setPatientError(err.message);
    } finally {
      setPatientLoading(false);
    }
  }

  // Archive patient
  async function handleArchivePatient(id) {
    const confirmed = window.confirm(
      'Are you sure you want to archive this patient record?'
    );

    if (!confirmed) return;

    setPatientLoading(true);
    setPatientError('');

    try {
      const data = await apiRequest(`/patients/${id}/archive`, {
        method: 'PATCH'
      });

      setSuccess(data.message || 'Patient archived successfully.');
      await loadPatients();

    } catch (err) {
      setPatientError(err.message);
    } finally {
      setPatientLoading(false);
    }
  }

  // Load staff members and active departments
  async function loadStaff() {
    setStaffLoading(true);
    setStaffError('');
    try {
      const [staffResult, departmentResult] = await Promise.all([
        apiRequest('/staff'),
        apiRequest('/staff/departments')
      ]);
      setStaffMembers(staffResult.data || []);
      setDepartments(departmentResult.data || []);
    } catch (err) {
      setStaffError(err.message || 'Unable to load staff records.');
    } finally {
      setStaffLoading(false);
    }
  }

  function openStaff(filter = 'ALL') {
    setStaffFilter(filter);
    setStaffError('');
    setStaffSuccess('');
    setView('staff');
    loadStaff();
  }

  function openStaffForm(type = 'DOCTOR') {
    setStaffForm(previous => ({
      ...previous,
      employeeType: type,
      firstName: '', lastName: '', email: '', phone: '',
      gender: 'UNDISCLOSED', dateOfBirth: '', address: '', qualification: '',
      departmentId: '', joiningDate: new Date().toISOString().slice(0, 10),
      specialization: '', medicalRegistrationNumber: '', registrationCouncil: '',
      opdRoom: '', consultationFee: '0', experienceYears: '0', bio: '',
      nursingQualification: '', nursingRegistrationNumber: '', availableShifts: []
    }));
    setStaffError('');
    setView('staff-form');
  }

  function handleStaffInput(e) {
    const { name, value } = e.target;
    setStaffForm(previous => ({ ...previous, [name]: value }));
  }

  function toggleStaffShift(shift) {
    setStaffForm(previous => ({
      ...previous,
      availableShifts: previous.availableShifts.includes(shift)
        ? previous.availableShifts.filter(item => item !== shift)
        : [...previous.availableShifts, shift]
    }));
  }

  async function handleStaffSubmit(e) {
    e.preventDefault();
    setStaffLoading(true);
    setStaffError('');
    setStaffSuccess('');

    const payload = {
      employeeType: staffForm.employeeType,
      firstName: staffForm.firstName.trim(),
      lastName: staffForm.lastName.trim(),
      email: staffForm.email.trim(),
      phone: staffForm.phone.trim(),
      gender: staffForm.gender,
      joiningDate: staffForm.joiningDate,
      status: 'ACTIVE'
    };
    ['dateOfBirth', 'address', 'qualification', 'departmentId'].forEach(key => {
      if (staffForm[key]) payload[key] = staffForm[key];
    });

    if (staffForm.employeeType === 'DOCTOR') {
      Object.assign(payload, {
        specialization: staffForm.specialization.trim(),
        medicalRegistrationNumber: staffForm.medicalRegistrationNumber.trim(),
        consultationFee: Number(staffForm.consultationFee || 0),
        experienceYears: Number(staffForm.experienceYears || 0)
      });
      ['registrationCouncil', 'opdRoom', 'bio'].forEach(key => {
        if (staffForm[key].trim()) payload[key] = staffForm[key].trim();
      });
    } else {
      Object.assign(payload, {
        experienceYears: Number(staffForm.experienceYears || 0),
        availableShifts: staffForm.availableShifts
      });
      ['nursingQualification', 'nursingRegistrationNumber'].forEach(key => {
        if (staffForm[key].trim()) payload[key] = staffForm[key].trim();
      });
    }

    try {
      const result = await apiRequest('/staff', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setStaffSuccess(result.message || 'Staff member registered successfully.');
      setStaffForm(previous => ({ ...previous, firstName: '', lastName: '', email: '', phone: '' }));
      setView('staff');
      await loadStaff();
      setStaffSuccess(result.message || 'Staff member registered successfully.');
    } catch (err) {
      setStaffError(err.message || 'Unable to register staff member.');
    } finally {
      setStaffLoading(false);
    }
  }

  // Mandatory password change screen
  if (user && user.mustChangePassword) {
    return (
      <div className="login-page">
        <div className="login-brand">
          <div className="login-brand-header">
            <div className="login-medical-logo" role="img" aria-label="Medical cross and stethoscope">
              <svg viewBox="0 0 120 120" aria-hidden="true">
                <path d="M47 15h26v26h26v26H73v26H47V67H21V41h26z" fill="#08a6aa" />
                <path d="M39 20v18c0 16 8 25 21 25s21-9 21-25V20" fill="none" stroke="#07516a" strokeWidth="7" strokeLinecap="round" />
                <path d="M60 63v17c0 10 7 16 16 16s16-6 16-16V64" fill="none" stroke="#07516a" strokeWidth="6" strokeLinecap="round" />
                <circle cx="92" cy="57" r="10" fill="#fff" stroke="#07516a" strokeWidth="5" />
                <circle cx="92" cy="57" r="4" fill="#08a6aa" />
                <path d="M60 80v8c0 12-9 20-21 20-11 0-19-7-19-17" fill="none" stroke="#07516a" strokeWidth="5" strokeLinecap="round" />
              </svg>
            </div>
            <h1>Medicare</h1>
            <p>Hospital Management System</p>
            <div className="login-heartbeat" aria-hidden="true"><span></span></div>
          </div>

          <div className="brand-message">
            <h2>Secure your account.</h2>
            <p>
              Protecting hospital information starts
              with a secure password.
            </p>
          </div>

          <small>Secure Hospital Management Platform</small>
        </div>

        <div className="login-section">
          <form className="login-form" onSubmit={handleChangePassword}>
            <div className="form-heading">
              <span>ACCOUNT SECURITY</span>
              <h2>Change Your Password</h2>
              <p>
                Your administrator requires you to
                change your temporary password.
              </p>
            </div>

            {error && <div className="error">{error}</div>}

            <label>Current Password</label>
            <input
              type="password"
              value={currentPassword}
              onChange={e => setCurrentPassword(e.target.value)}
              required
            />

            <label>New Password</label>
            <input
              type="password"
              value={newPassword}
              onChange={e => setNewPassword(e.target.value)}
              minLength={12}
              required
            />

            <label>Confirm New Password</label>
            <input
              type="password"
              value={confirmPassword}
              onChange={e => setConfirmPassword(e.target.value)}
              minLength={12}
              required
            />

            <p className="security-note">
              Your new password must contain at least 12 characters.
            </p>

            <button type="submit" disabled={loading}>
              {loading ? 'Updating Password...' : 'Update Password'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Login screen
  // Login screen
if (!user) {
  return (
    <div className="login-page">
      <div className="login-brand">
        <div className="login-brand-header">
          <div className="login-medical-logo" role="img" aria-label="Medical cross and stethoscope">
            <svg viewBox="0 0 120 120" aria-hidden="true">
              <path d="M47 15h26v26h26v26H73v26H47V67H21V41h26z" fill="#08a6aa" />
              <path d="M39 20v18c0 16 8 25 21 25s21-9 21-25V20" fill="none" stroke="#07516a" strokeWidth="7" strokeLinecap="round" />
              <path d="M60 63v17c0 10 7 16 16 16s16-6 16-16V64" fill="none" stroke="#07516a" strokeWidth="6" strokeLinecap="round" />
              <circle cx="92" cy="57" r="10" fill="#fff" stroke="#07516a" strokeWidth="5" />
              <circle cx="92" cy="57" r="4" fill="#08a6aa" />
              <path d="M60 80v8c0 12-9 20-21 20-11 0-19-7-19-17" fill="none" stroke="#07516a" strokeWidth="5" strokeLinecap="round" />
            </svg>
          </div>
          <h1>Medicare</h1>
          <p>Hospital Management System</p>
          <div className="login-heartbeat" aria-hidden="true"><span></span></div>
        </div>

        <div className="brand-message">
          <h2>Healthcare management, simplified.</h2>
          <p>
            A smarter way to manage hospital operations,
            patient care and healthcare services.
          </p>
        </div>

        <small>Secure Hospital Management Platform</small>
      </div>

      <div className="login-section">
        <form className="login-form" onSubmit={handleLogin}>
          <div className="form-heading">
            <span>WELCOME BACK</span>
            <h2>Sign in to your account</h2>
            <p>Enter your credentials to continue.</p>
          </div>

          {error && <div className="error">{error}</div>}
          {success && <div className="notice">{success}</div>}

          <label>Email Address</label>
          <input
            type="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            required
          />

          <label>Password</label>
          <input
            type="password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            required
          />

          <button type="submit" disabled={loading}>
            {loading ? 'Signing in...' : 'Sign In'}
          </button>

          <p className="security-note">
            Your account is protected by secure authentication.
          </p>
        </form>
      </div>
    </div>
  );
}

  // Main application
  return (
    <div className={`dashboard theme-${theme}`}>

      {/* Sidebar */}
      <aside className="sidebar">
        <h2>Medicare HMS</h2>
        <p className="sidebar-label">MAIN MENU</p>

        <button
          className={`menu ${view === 'dashboard' ? 'active' : ''}`}
          onClick={openDashboard}
        >
          Dashboard
        </button>

        <button
          className={`menu ${['patients', 'patient-form'].includes(view) ? 'active' : ''}`}
          onClick={openPatients}
        >
          Patients
        </button>

        <button className="menu" disabled>Appointments</button>
        <button className={`menu ${view === 'staff' || view === 'staff-form' ? 'active' : ''}`} onClick={() => openStaff('DOCTOR')}>Doctors</button>
        <button className="menu" onClick={() => openStaff('NURSE')}>Nurses</button>
        <button className="menu" disabled>Pharmacy</button>
        <button className="menu" disabled>Laboratory</button>
        <button className="menu" disabled>Billing</button>

        <button className="logout" onClick={handleLogout}>
          Sign Out
        </button>
        <button
          type="button"
          className="sidebar-theme-toggle"
          onClick={() => setTheme(current => current === 'light' ? 'dark' : 'light')}
          aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
          aria-pressed={theme === 'dark'}
          title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
        >
          {theme === 'light' ? (
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round"
              strokeLinejoin="round" aria-hidden="true">
              <path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round"
              strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2 M12 20v2 M4.93 4.93l1.42 1.42 M17.65 17.65l1.42 1.42 M2 12h2 M20 12h2 M4.93 19.07l1.42-1.42 M17.65 6.35l1.42-1.42" />
            </svg>
          )}
        </button>
      </aside>

      {/* Main content */}
      <main className="main-content">

        <header className="topbar">
          <div>
            <h2>
              {view === 'dashboard' && 'Dashboard'}
              {view === 'patients' && 'Patient Management'}
              {view === 'patient-form' &&
                (editingPatient ? 'Edit Patient' : 'Register Patient')}
              {view === 'staff' && 'Doctor & Nurse Management'}
              {view === 'staff-form' && `Register ${staffForm.employeeType === 'DOCTOR' ? 'Doctor' : 'Nurse'}`}
            </h2>
            <p>Medicare Hospital Management System</p>
          </div>

          <div className="topbar-actions">
            <div className="profile">
              <span>Account</span>
              <div>
                <strong>{user.displayName}</strong>
                <small>{user.role}</small>
              </div>
            </div>

            <div className="dashboard-medical-logo" aria-label="Medicare medical logo">
              <img src={medicalBrandIcon} alt="Medicare medical emblem" />
            </div>
          </div>
        </header>

        {/* Dashboard */}
        {view === 'dashboard' && (
          <>
            <section className="welcome">
              <h1>Welcome, {user.displayName}!</h1>
              <p>Welcome to Medicare Hospital Management System.</p>
            </section>

            {dashboardError && (
              <div className="error" role="alert">
                {dashboardError}
              </div>
            )}

            <section className="cards">
              <div className="card">
                <p>Total Patients</p>
                <h2>{dashboardLoading ? '...' : dashboardStats.totalPatients}</h2>
              </div>

              <div className="card">
                <p>Today's Appointments</p>
                <h2>{dashboardLoading ? '...' : dashboardStats.todayAppointments}</h2>
              </div>

              <div className="card">
                <p>Active Doctors</p>
                <h2>{dashboardLoading ? '...' : dashboardStats.totalDoctors}</h2>
              </div>

              <div className="card">
                <p>Active Nurses</p>
                <h2>{dashboardLoading ? '...' : dashboardStats.totalNurses}</h2>
              </div>
            </section>

            <section className="module-panel">
              <div className="module-toolbar">
                <div>
                  <h2>Recent Patient Registrations</h2>
                  <p>Latest five patient records</p>
                </div>
                <button onClick={openPatients}>View All Patients</button>
              </div>

              {dashboardLoading ? (
                <p>Loading dashboard data...</p>
              ) : dashboardStats.recentPatients.length === 0 ? (
                <p>No patient registrations to display.</p>
              ) : (
                <div className="table-container">
                  <table className="patient-table">
                    <thead>
                      <tr>
                        <th>UHID</th>
                        <th>Patient Name</th>
                        <th>Status</th>
                        <th>Registered</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dashboardStats.recentPatients.map(patient => (
                        <tr key={patient.id}>
                          <td>{patient.uhid}</td>
                          <td>{patient.firstName} {patient.lastName}</td>
                          <td>{patient.status || '—'}</td>
                          <td>
                            {patient.createdAt
                              ? new Date(patient.createdAt).toLocaleDateString()
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <div className="info-panel">
              <h3>System Status</h3>
              <p>Authentication successful.</p>
              <p>Role: {user.role}</p>
              <p>Access mode: {user.accessMode}</p>

              <button onClick={openPatients}>
                Open Patient Management
              </button>
            </div>
          </>
        )}

        {/* Doctor and nurse directory */}
        {view === 'staff' && (
          <section className="module-panel">
            <div className="module-toolbar">
              <div>
                <h2>Staff Directory</h2>
                <p>{staffMembers.filter(member => staffFilter === 'ALL' || member.type === staffFilter).length} staff members</p>
              </div>
              <button onClick={() => openStaffForm(staffFilter === 'NURSE' ? 'NURSE' : 'DOCTOR')}>+ Register Staff</button>
            </div>
            <div className="search-bar">
              <button type="button" onClick={() => setStaffFilter('ALL')}>All</button>
              <button type="button" onClick={() => setStaffFilter('DOCTOR')}>Doctors</button>
              <button type="button" onClick={() => setStaffFilter('NURSE')}>Nurses</button>
              <button type="button" onClick={loadStaff}>Refresh</button>
            </div>
            {staffError && <div className="error">{staffError}</div>}
            {staffSuccess && <div className="notice">{staffSuccess}</div>}
            {staffLoading ? <p>Loading staff records...</p> : (
              <div className="table-container">
                <table className="patient-table">
                  <thead><tr><th>Employee ID</th><th>Name</th><th>Type</th><th>Department</th><th>Email</th><th>Phone</th><th>Status</th><th>Specialty / Qualification</th></tr></thead>
                  <tbody>
                    {staffMembers.filter(member => staffFilter === 'ALL' || member.type === staffFilter).length === 0 ? (
                      <tr><td colSpan="8">No staff records found. Register your first doctor or nurse.</td></tr>
                    ) : staffMembers.filter(member => staffFilter === 'ALL' || member.type === staffFilter).map(member => (
                      <tr key={member.id}>
                        <td>{member.employeeCode}</td>
                        <td>{member.firstName} {member.lastName}</td>
                        <td>{member.type}</td>
                        <td>{member.department?.name || '—'}</td>
                        <td>{member.email}</td>
                        <td>{member.phone}</td>
                        <td>{member.status}</td>
                        <td>{member.doctorProfile?.specialization || member.nurseProfile?.nursingQualification || member.qualification || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* Doctor and nurse registration */}
        {view === 'staff-form' && (
          <section className="module-panel">
            <h2>Register New Staff Member</h2>
            {staffError && <div className="error">{staffError}</div>}
            <form className="patient-form" onSubmit={handleStaffSubmit}>
              <label>Staff Type *</label>
              <select name="employeeType" value={staffForm.employeeType} onChange={handleStaffInput}>
                <option value="DOCTOR">Doctor</option><option value="NURSE">Nurse</option>
              </select>
              <label>First Name *</label><input name="firstName" value={staffForm.firstName} onChange={handleStaffInput} required minLength="2" />
              <label>Last Name *</label><input name="lastName" value={staffForm.lastName} onChange={handleStaffInput} required />
              <label>Email *</label><input type="email" name="email" value={staffForm.email} onChange={handleStaffInput} required />
              <label>Phone *</label><input name="phone" value={staffForm.phone} onChange={handleStaffInput} required minLength="10" />
              <label>Gender</label><select name="gender" value={staffForm.gender} onChange={handleStaffInput}><option value="UNDISCLOSED">Undisclosed</option><option value="MALE">Male</option><option value="FEMALE">Female</option><option value="OTHER">Other</option></select>
              <label>Date of Birth</label><input type="date" name="dateOfBirth" value={staffForm.dateOfBirth} onChange={handleStaffInput} />
              <label>Joining Date *</label><input type="date" name="joiningDate" value={staffForm.joiningDate} onChange={handleStaffInput} required />
              <label>Department</label><select name="departmentId" value={staffForm.departmentId} onChange={handleStaffInput}><option value="">Select department</option>{departments.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}</select>
              <label>Address</label><textarea name="address" value={staffForm.address} onChange={handleStaffInput} />
              <label>General Qualification</label><input name="qualification" value={staffForm.qualification} onChange={handleStaffInput} />
              {staffForm.employeeType === 'DOCTOR' ? <>
                <label>Specialization *</label><input name="specialization" value={staffForm.specialization} onChange={handleStaffInput} required />
                <label>Medical Registration Number *</label><input name="medicalRegistrationNumber" value={staffForm.medicalRegistrationNumber} onChange={handleStaffInput} required />
                <label>Registration Council</label><input name="registrationCouncil" value={staffForm.registrationCouncil} onChange={handleStaffInput} />
                <label>OPD Room</label><input name="opdRoom" value={staffForm.opdRoom} onChange={handleStaffInput} />
                <label>Consultation Fee</label><input type="number" min="0" name="consultationFee" value={staffForm.consultationFee} onChange={handleStaffInput} />
                <label>Experience (Years)</label><input type="number" min="0" max="70" name="experienceYears" value={staffForm.experienceYears} onChange={handleStaffInput} />
                <label>Short Bio</label><textarea name="bio" value={staffForm.bio} onChange={handleStaffInput} />
              </> : <>
                <label>Nursing Qualification</label><input name="nursingQualification" value={staffForm.nursingQualification} onChange={handleStaffInput} />
                <label>Nursing Registration Number</label><input name="nursingRegistrationNumber" value={staffForm.nursingRegistrationNumber} onChange={handleStaffInput} />
                <label>Experience (Years)</label><input type="number" min="0" max="70" name="experienceYears" value={staffForm.experienceYears} onChange={handleStaffInput} />
              </>}
              <div className="form-actions">
                <button type="submit" disabled={staffLoading}>{staffLoading ? 'Saving...' : 'Register Staff'}</button>
                <button type="button" onClick={() => openStaff(staffForm.employeeType)}>Cancel</button>
              </div>
            </form>
          </section>
        )}

        {/* Patient list */}
        {view === 'patients' && (
          <section className="module-panel">

            <div className="module-toolbar">
              <div>
                <h2>Patient Records</h2>
                <p>Total registered patients: {patientCount}</p>
              </div>

              <button onClick={() => openPatientForm()}>
                + Register New Patient
              </button>
            </div>

            <form
              className="search-bar"
              onSubmit={e => {
                e.preventDefault();
                loadPatients();
              }}
            >
              <input
                type="text"
                placeholder="Search by patient name, phone or UHID..."
                value={search}
                onChange={e => setSearch(e.target.value)}
              />

              <button type="submit">Search</button>
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  loadPatients('');
                }}
              >
                Clear
              </button>
            </form>

            {success && <div className="notice">{success}</div>}
            {patientError && <div className="error">{patientError}</div>}

            {patientLoading ? (
              <p>Loading patient records...</p>
            ) : (
              <div className="table-container">
                <table className="patient-table">
                  <thead>
                    <tr>
                      <th>UHID</th>
                      <th>Patient Name</th>
                      <th>Gender</th>
                      <th>Phone</th>
                      <th>Blood Group</th>
                      <th>Actions</th>
                    </tr>
                  </thead>

                  <tbody>
                    {patients.length === 0 ? (
                      <tr>
                        <td colSpan="6">
                          No patient records found.
                        </td>
                      </tr>
                    ) : (
                      patients.map(patient => (
                        <tr key={patient.id}>
                          <td>{patient.uhid}</td>
                          <td>
                            {patient.firstName} {patient.lastName}
                          </td>
                          <td>{patient.gender}</td>
                          <td>{patient.phone || '—'}</td>
                          <td>{patient.bloodGroup}</td>
                          <td>
                            <button
                              onClick={() => openPatientForm(patient)}
                            >
                              Edit
                            </button>

                            <button
                              onClick={() => handleArchivePatient(patient.id)}
                            >
                              Archive
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* Patient registration and editing form */}
        {view === 'patient-form' && (
          <section className="module-panel">

            <h2>
              {editingPatient ? 'Update Patient Details' : 'New Patient Registration'}
            </h2>

            {patientError && <div className="error">{patientError}</div>}

            <form
              className="patient-form"
              onSubmit={handlePatientSubmit}
            >

              <label>First Name *</label>
              <input
                name="firstName"
                value={patientForm.firstName}
                onChange={handlePatientInput}
                required
              />

              <label>Last Name *</label>
              <input
                name="lastName"
                value={patientForm.lastName}
                onChange={handlePatientInput}
                required
              />

              <label>Date of Birth</label>
              <input
                type="date"
                name="dateOfBirth"
                value={patientForm.dateOfBirth}
                onChange={handlePatientInput}
              />

              <label>Gender</label>
              <select
                name="gender"
                value={patientForm.gender}
                onChange={handlePatientInput}
              >
                <option value="UNDISCLOSED">Undisclosed</option>
                <option value="MALE">Male</option>
                <option value="FEMALE">Female</option>
                <option value="OTHER">Other</option>
              </select>

              <label>Blood Group</label>
              <select
                name="bloodGroup"
                value={patientForm.bloodGroup}
                onChange={handlePatientInput}
              >
                <option value="UNKNOWN">Unknown</option>
                <option value="A_POS">A+</option>
                <option value="A_NEG">A-</option>
                <option value="B_POS">B+</option>
                <option value="B_NEG">B-</option>
                <option value="AB_POS">AB+</option>
                <option value="AB_NEG">AB-</option>
                <option value="O_POS">O+</option>
                <option value="O_NEG">O-</option>
              </select>

              <label>Phone Number</label>
              <input
                name="phone"
                value={patientForm.phone}
                onChange={handlePatientInput}
              />

              <label>Email Address</label>
              <input
                type="email"
                name="email"
                value={patientForm.email}
                onChange={handlePatientInput}
              />

              <label>Address</label>
              <textarea
                name="address"
                value={patientForm.address}
                onChange={handlePatientInput}
              />

              <label>Emergency Contact Name</label>
              <input
                name="emergencyContactName"
                value={patientForm.emergencyContactName}
                onChange={handlePatientInput}
              />

              <label>Emergency Contact Phone</label>
              <input
                name="emergencyContactPhone"
                value={patientForm.emergencyContactPhone}
                onChange={handlePatientInput}
              />

              <label>Allergies</label>
              <textarea
                name="allergies"
                value={patientForm.allergies}
                onChange={handlePatientInput}
                placeholder="Enter known allergies, if any"
              />

              <div className="form-actions">
                <button type="submit" disabled={patientLoading}>
                  {patientLoading
                    ? 'Saving...'
                    : editingPatient
                      ? 'Update Patient'
                      : 'Register Patient'}
                </button>

                <button
                  type="button"
                  onClick={openPatients}
                >
                  Cancel
                </button>
              </div>
            </form>
          </section>
        )}

      </main>
    </div>
  );
}

export default App;