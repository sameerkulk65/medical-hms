import { useEffect, useState } from 'react';
import './App.css';
import './styles/app.css';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { getHashParams, useHashRoute } from './hooks';
import { FeedbackProvider, EmptyState, PageHeader, Spinner } from './components/ui';
import Layout, { NAV_ITEMS } from './components/Layout';
import { ChangePasswordPage, ForgotPasswordPage, LoginPage, RegisterPage, ResetPasswordPage } from './pages/AuthPages';
import Dashboard from './pages/Dashboard';
import Patients from './pages/Patients';
import PatientProfile from './pages/PatientProfile';
import Appointments from './pages/Appointments';
import Staff from './pages/Staff';
import Pharmacy from './pages/Pharmacy';
import Laboratory from './pages/Laboratory';
import Billing from './pages/Billing';
import Admissions from './pages/Admissions';
import Discharges from './pages/Discharges';
import Insurance from './pages/Insurance';
import AuditLog from './pages/AuditLog';
import Sessions from './pages/Sessions';

const AUTH_ROUTES = ['login', 'register', 'forgot-password', 'reset-password'];

function Forbidden({ navigate }) {
  return (
    <>
      <PageHeader title="Not available" />
      <EmptyState
        title="Your role cannot open this page"
        hint="Ask an administrator if you need access."
        action={<button type="button" className="hms-btn primary" onClick={() => navigate('dashboard')}>Back to dashboard</button>}
      />
    </>
  );
}

function Shell() {
  const { user, restoring, can } = useAuth();
  const { segments, navigate } = useHashRoute();
  const [notice, setNotice] = useState('');

  const route = segments[0] || 'dashboard';

  // A signed-in user landing on the bare URL, or on a sign-in page, goes to the dashboard.
  useEffect(() => {
    if (user && (!segments[0] || AUTH_ROUTES.includes(segments[0]))) navigate('dashboard');
  }, [user, segments, navigate]);

  if (restoring) {
    return <div className="hms-loading" style={{ justifyContent: 'center', minHeight: '100vh' }}><span className="hms-spinner" aria-hidden="true" />Loading Medicare HMS…</div>;
  }

  if (!user) {
    const backToLogin = message => { setNotice(message); navigate('login'); };

    if (route === 'register') return <RegisterPage navigate={navigate} onRegistered={backToLogin} />;
    if (route === 'forgot-password') return <ForgotPasswordPage navigate={navigate} />;
    if (route === 'reset-password') {
      const token = getHashParams().get('token') || '';

      return <ResetPasswordPage key={token} token={token} navigate={navigate} onReset={backToLogin} />;
    }

    return <LoginPage notice={notice} navigate={navigate} />;
  }

  if (user.mustChangePassword) {
    return <ChangePasswordPage onDone={message => { setNotice(message); navigate('dashboard'); }} />;
  }

  const item = NAV_ITEMS.find(entry => entry.path === route);
  const allowed = item ? !item.permission || can(item.permission) : false;

  let page;

  if (!item) {
    page = <Forbidden navigate={navigate} />;
  } else if (!allowed) {
    page = <Forbidden navigate={navigate} />;
  } else if (route === 'dashboard') {
    page = <Dashboard navigate={navigate} />;
  } else if (route === 'patients') {
    page = segments[1] ? <PatientProfile key={segments[1]} patientId={segments[1]} navigate={navigate} /> : <Patients navigate={navigate} />;
  } else if (route === 'appointments') {
    page = <Appointments />;
  } else if (route === 'doctors') {
    page = <Staff key="doctors" type="DOCTOR" />;
  } else if (route === 'nurses') {
    page = <Staff key="nurses" type="NURSE" />;
  } else if (route === 'pharmacy') {
    page = <Pharmacy />;
  } else if (route === 'laboratory') {
    page = <Laboratory />;
  } else if (route === 'billing') {
    page = <Billing />;
  } else if (route === 'admissions') {
    page = <Admissions />;
  } else if (route === 'discharges') {
    page = <Discharges />;
  } else if (route === 'insurance') {
    page = <Insurance />;
  } else if (route === 'audit') {
    page = <AuditLog />;
  } else if (route === 'sessions') {
    page = <Sessions />;
  }

  return <Layout route={item ? route : 'dashboard'} navigate={navigate}>{page}</Layout>;
}

export default function App() {
  return (
    <AuthProvider>
      <FeedbackProvider>
        <Shell />
      </FeedbackProvider>
    </AuthProvider>
  );
}

export { Spinner };
