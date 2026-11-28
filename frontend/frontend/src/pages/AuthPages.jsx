import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { describeError } from '../api/client';

function BrandPanel({ heading, text }) {
  return (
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
        <h2>{heading}</h2>
        <p>{text}</p>
      </div>

      <small>Secure Hospital Management Platform</small>
    </div>
  );
}

export function LoginPage({ notice }) {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');

    try {
      await login(email.trim(), password);
    } catch (err) {
      setError(describeError(err));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <BrandPanel
        heading="Healthcare management, simplified."
        text="A smarter way to manage hospital operations, patient care and healthcare services."
      />

      <div className="login-section">
        <form className="login-form" onSubmit={submit}>
          <div className="form-heading">
            <span>WELCOME BACK</span>
            <h2>Sign in to your account</h2>
            <p>Enter your credentials to continue.</p>
          </div>

          {error && <div className="error" role="alert">{error}</div>}
          {notice && !error && <div className="notice">{notice}</div>}

          <label htmlFor="login-email">Email Address</label>
          <input id="login-email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required />

          <label htmlFor="login-password">Password</label>
          <input id="login-password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />

          <button type="submit" disabled={busy}>{busy ? 'Signing in...' : 'Sign In'}</button>

          <p className="security-note">Your account is protected by secure authentication.</p>
        </form>
      </div>
    </div>
  );
}

export function ChangePasswordPage({ onDone }) {
  const { changePassword, logout } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (next.length < 12) return setError('New password must contain at least 12 characters.');
    if (new TextEncoder().encode(next).length > 72) return setError('New password is too long (maximum 72 bytes).');
    if (next !== confirm) return setError('New passwords do not match.');
    if (next === current) return setError('New password must differ from the current password.');

    setBusy(true);

    try {
      await changePassword({ currentPassword: current, newPassword: next, confirmPassword: confirm });
      onDone('Password changed successfully. Please sign in again.');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <BrandPanel heading="Secure your account." text="Protecting hospital information starts with a secure password." />

      <div className="login-section">
        <form className="login-form" onSubmit={submit}>
          <div className="form-heading">
            <span>ACCOUNT SECURITY</span>
            <h2>Change Your Password</h2>
            <p>Your administrator requires you to change your temporary password.</p>
          </div>

          {error && <div className="error" role="alert">{error}</div>}

          <label htmlFor="pw-current">Current Password</label>
          <input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} required />

          <label htmlFor="pw-new">New Password</label>
          <input id="pw-new" type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} minLength={12} required />

          <label htmlFor="pw-confirm">Confirm New Password</label>
          <input id="pw-confirm" type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} minLength={12} required />

          <p className="security-note">Your new password must contain at least 12 characters.</p>

          <button type="submit" disabled={busy}>{busy ? 'Updating Password...' : 'Update Password'}</button>
          <button type="button" className="link-button" onClick={logout}>Sign out</button>
        </form>
      </div>
    </div>
  );
}
