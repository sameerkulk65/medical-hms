import { Suspense, lazy, useEffect, useState } from 'react';
import './App.css';
import './styles/app.css';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { getHashParams, useHashRoute } from './hooks';
import { FeedbackProvider, EmptyState, PageHeader, Spinner } from './components/ui';
import Layout, { NAV_ITEMS } from './components/Layout';
import { ChangePasswordPage, ForgotPasswordPage, LoginPage, RegisterPage, ResetPasswordPage } from './pages/AuthPages';
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Patients = lazy(() => import('./pages/Patients'));
const PatientProfile = lazy(() => import('./pages/PatientProfile'));
const Staff = lazy(() => import('./pages/Staff'));
const Pharmacy = lazy(() => import('./pages/Pharmacy'));
const Laboratory = lazy(() => import('./pages/Laboratory'));
const Billing = lazy(() => import('./pages/Billing'));
const Admissions = lazy(() => import('./pages/Admissions'));
const Discharges = lazy(() => import('./pages/Discharges'));
const Insurance = lazy(() => import('./pages/Insurance'));
const Documents = lazy(() => import('./pages/Documents'));
const AuditLog = lazy(() => import('./pages/AuditLog'));
const Sessions = lazy(() => import('./pages/Sessions'));

const AUTH_ROUTES = ['login', 'register', 'forgot-password'];

function NotFound({ navigate }) {
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState
        title="This page does not exist"
        hint="Check the address or return to the dashboard."
        action={<button type="button" className="hms-btn primary" onClick={() => navigate('dashboard')}>Back to dashboard</button>}
      />
    </>
  );
}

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
  const { user, restoring, can, logout } = useAuth();
  const { segments, navigate } = useHashRoute();
  const [notice, setNotice] = useState('');

  const route = segments[0] || 'dashboard';

  // A signed-in user landing on the bare URL, or on sign-in/register/forgot pages, goes to the dashboard.
  // Never redirect away from reset-password so emailed reset links always open the reset form even when
  // the browser already has a signed-in session.
  useEffect(() => {
    if (user) {
      if (notice) Promise.resolve().then(() => setNotice(''));
      if (!segments[0] || AUTH_ROUTES.includes(segments[0])) navigate('dashboard');
      return;
    }
    if (!restoring && segments[0] && !['login', 'register', 'forgot-password', 'reset-password'].includes(segments[0])) {
      navigate('login');
    }
  }, [user, restoring, segments, navigate, notice]);

  if (restoring && route !== 'reset-password') {
    return <div className="hms-loading" style={{ justifyContent: 'center', minHeight: '100vh' }}><span className="hms-spinner" aria-hidden="true" />Loading Medicare HMS…</div>;
  }

  const backToLogin = message => { setNotice(message); navigate('login'); };

  if (route === 'reset-password') {
    const token = getHashParams().get('token') || '';
    const finishReset = async message => {
      if (user) await logout();
      backToLogin(message);
    };

    return <ResetPasswordPage key={token} token={token} navigate={navigate} onReset={finishReset} />;
  }

  if (!user) {
    if (route === 'register') return <RegisterPage navigate={navigate} onRegistered={backToLogin} />;
    if (route === 'forgot-password') return <ForgotPasswordPage navigate={navigate} />;

    return <LoginPage notice={notice} navigate={navigate} />;
  }

  if (user.mustChangePassword) {
    return <ChangePasswordPage onDone={message => { setNotice(message); navigate('dashboard'); }} />;
  }

  const item = NAV_ITEMS.find(entry => entry.path === route);
  const allowed = item ? !item.permission || can(item.permission) : false;

  let page;

  if (!item) {
    page = <NotFound navigate={navigate} />;
  } else if (!allowed) {
    page = <Forbidden navigate={navigate} />;
  } else if (route === 'dashboard') {
    page = <Dashboard navigate={navigate} />;
  } else if (route === 'patients') {
    page = segments[1] === 'appointments'
      ? <Patients navigate={navigate} initialSection="appointments" />
      : segments[1]
        ? <PatientProfile key={segments[1]} patientId={segments[1]} navigate={navigate} />
        : <Patients navigate={navigate} />;
  } else if (route === 'appointments') {
    page = <Patients navigate={navigate} initialSection="appointments" />;
  } else if (route === 'doctors') {
    page = <Staff key={`doctors-${segments[1] || 'directory'}`} type="DOCTOR" initialTab={segments[1] === 'followups' ? 'followups' : 'directory'} navigate={navigate} />;
  } else if (route === 'nurses') {
    page = <Staff key="nurses" type="NURSE" navigate={navigate} />;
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
  } else if (route === 'documents') {
    page = <Documents navigate={navigate} />;
  } else if (route === 'audit') {
    page = <AuditLog />;
  } else if (route === 'sessions') {
    page = <Sessions />;
  }

  return (
    <Layout route={item ? route : 'dashboard'} navigate={navigate}>
      <Suspense fallback={<Spinner />}>{page}</Suspense>
    </Layout>
  );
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
