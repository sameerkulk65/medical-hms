import { useEffect, useId, useState } from 'react';
import { Activity, HeartPulse, Lock, Mail, Pill, ShieldCheck, Stethoscope, User } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { api, describeError, API_BASE } from '../api/client';
import hospitalLogo from '../assets/hospital-logo.webp';
import companyLogo from '../assets/branding/company-logo-cropped.jpeg';

import { GMAIL_PATTERN, NAME_PATTERN, onlyNameChars } from '../utils/validation';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const passwordBytes = value => new TextEncoder().encode(value).length;

function BrandPanel({ heading, text, busy = false }) {
  return (
    <div className={`login-brand${busy ? ' is-signing-in' : ''}`}>
      <div className="login-ambient-icons" aria-hidden="true">
        <span className="ambient-icon i1"><HeartPulse size={34} strokeWidth={1.5} /></span>
        <span className="ambient-icon i2"><Stethoscope size={38} strokeWidth={1.4} /></span>
        <span className="ambient-icon i3"><Activity size={32} strokeWidth={1.5} /></span>
        <span className="ambient-icon i4"><Pill size={28} strokeWidth={1.5} /></span>
        <span className="ambient-plus p1">+</span>
        <span className="ambient-plus p2">+</span>
      </div>

      <div className="login-brand-header">
        <div className="login-hospital-logo-wrap">
          <img className="login-hospital-logo" src={hospitalLogo} width="135" height="135" alt="Shri Krishna Hospital, Jamkhandi" />
        </div>
        <h1>Medicare HMS</h1>
        <p>Shri Krishna Hospital, Jamkhandi</p>
        <div className="login-ecg-wave" aria-hidden="true">
          <svg viewBox="0 0 280 42" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path
              className="ecg-track"
              d="M0 22 H74 L84 14 L93 29 L104 6 L116 36 L127 16 L136 22 H200 L210 15 L218 28 L227 9 L237 33 L246 22 H280"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              className="ecg-pulse"
              d="M0 22 H74 L84 14 L93 29 L104 6 L116 36 L127 16 L136 22 H200 L210 15 L218 28 L227 9 L237 33 L246 22 H280"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <div className="login-status-pill">
          <span className="status-dot" aria-hidden="true" />
          <span>24×7 Emergency &amp; Hospital Care</span>
        </div>
      </div>

      <div className="brand-message">
        <h2>{heading}</h2>
        <p>{text}</p>
      </div>

      <div className="login-brand-footer">
        <div className="login-company-badge">
          <img src={companyLogo} alt="Neuronix Technology" className="login-company-logo" />
        </div>
        <p className="login-support-line">
          Contact us for any software issue:{' '}
          <a href="tel:+919187376646">+91 9187376646</a>
        </p>
        <small>Designed and Developed by Neuronix Technology</small>
      </div>
    </div>
  );
}

// Password box with a Show / Hide control, so a mistyped password (easy on a phone)
// can be checked. The value is never trimmed or changed.
function PasswordField({ label, value, onChange, autoComplete, placeholder, error, hint, required = true, minLength }) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const [capsOn, setCapsOn] = useState(false);

  function syncCapsLock(event) {
    setCapsOn(Boolean(event.getModifierState && event.getModifierState('CapsLock')));
  }

  return (
    <>
      <label htmlFor={id}>{label}</label>
      <div className="pw-field">
        <span className="field-icon" aria-hidden="true"><Lock size={16} strokeWidth={2} /></span>
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={event => onChange(event.target.value)}
          onKeyDown={syncCapsLock}
          onKeyUp={syncCapsLock}
          onBlur={() => setCapsOn(false)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required={required}
          minLength={minLength}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        />
        <button type="button" className="pw-toggle" onClick={() => setVisible(current => !current)} aria-pressed={visible} aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}>
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>
      {capsOn && <p className="caps-warning" role="status">Caps Lock is on</p>}
      {error ? <p className="field-error" id={`${id}-error`} role="alert">{error}</p> : hint ? <p className="auth-hint" id={`${id}-hint`}>{hint}</p> : null}
    </>
  );
}

function TextField({ label, error, icon, ...props }) {
  const id = useId();
  const field = (
    <input id={id} aria-invalid={error ? 'true' : undefined} aria-describedby={error ? `${id}-error` : undefined} {...props} />
  );

  return (
    <>
      <label htmlFor={id}>{label}</label>
      {icon ? (
        <div className="field-icon-wrap">
          <span className="field-icon" aria-hidden="true">{icon}</span>
          {field}
        </div>
      ) : field}
      {error && <p className="field-error" id={`${id}-error`} role="alert">{error}</p>}
    </>
  );
}

function SubmitButton({ busy, busyText, children }) {
  return (
    <button type="submit" disabled={busy}>
      {busy && <span className="button-spinner" aria-hidden="true" />}
      {busy ? busyText : children}
    </button>
  );
}

// What this server offers (self-registration on or off, reset email configured or not).
function useAuthOptions() {
  const [options, setOptions] = useState(null);

  useEffect(() => {
    let cancelled = false;

    api('/auth/options', { skipRefresh: true })
      .then(data => { if (!cancelled) setOptions(data); })
      .catch(error => { if (!cancelled) setOptions({ unreachable: true, message: describeError(error) }); });

    return () => { cancelled = true; };
  }, []);

  return options;
}

function ServerNotice({ options }) {
  if (!options || !options.unreachable) return null;

  return (
    <div className="error" role="alert">
      Cannot reach the Medicare server ({API_BASE}). {options.message}
    </div>
  );
}

// ---- Sign in -------------------------------------------------------------------------------------------

export function LoginPage({ notice, navigate }) {
  const { login } = useAuth();
  const options = useAuthOptions();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [rejected, setRejected] = useState(false);
  const [portal, setPortal] = useState('staff');

  function choosePortal(next) {
    setPortal(next);
    setError('');
    setRejected(false);
  }

  async function submit(event) {
    event.preventDefault();
    setError('');
    setRejected(false);

    if (!EMAIL_PATTERN.test(email.trim())) return setError('Enter a valid email address.');
    if (!password) return setError('Enter your password.');

    setBusy(true);

    try {
      await login(email.trim(), password, portal);
    } catch (err) {
      setError(describeError(err));
      setRejected(err.status === 401);
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <BrandPanel busy={busy} heading="Healthcare Management Simplified..." text="A smarter way to manage hospital operations, patient care and healthcare services." />

      <div className="login-section">
        <form className="login-form" onSubmit={submit} noValidate>
          <div className="form-heading">
            <span>WELCOME BACK</span>
            <h2>Sign in to your account</h2>
            <p>Choose your portal and enter your credentials.</p>
          </div>

          <div className="portal-tabs" data-portal={portal} role="tablist" aria-label="Login portal">
            <button
              type="button"
              role="tab"
              aria-selected={portal === 'staff'}
              className={portal === 'staff' ? 'active' : ''}
              onClick={() => choosePortal('staff')}
            >
              <Stethoscope size={15} strokeWidth={2.1} aria-hidden="true" />
              <span>Staff Login</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={portal === 'admin'}
              className={portal === 'admin' ? 'active' : ''}
              onClick={() => choosePortal('admin')}
            >
              <ShieldCheck size={15} strokeWidth={2.1} aria-hidden="true" />
              <span>Administrator</span>
            </button>
          </div>

          <ServerNotice options={options} />
          {error && <div className="error" role="alert">{error}</div>}
          {rejected && <p className="auth-hint" style={{ marginTop: -6, marginBottom: 8 }}>Tip: verify you selected the right portal ({portal === 'admin' ? 'Administrator' : 'Staff Login'}) and use Show to check your password. Five wrong attempts lock the account for 15 minutes.</p>}
          {notice && !error && <div className="auth-success" role="status">{notice}</div>}

          <TextField
            label="Email Address"
            type="email"
            icon={<Mail size={16} strokeWidth={2} />}
            value={email}
            onChange={event => setEmail(event.target.value)}
            placeholder="name@hospital.com"
            autoComplete="username"
            inputMode="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
          />

          <PasswordField label="Password" value={password} onChange={setPassword} placeholder="Enter your password" autoComplete="current-password" />

          <SubmitButton busy={busy} busyText="Signing in...">{portal === 'admin' ? 'Sign In as Administrator' : 'Sign In as Staff'}</SubmitButton>

          <div className="auth-links">
            <button type="button" className="auth-link" onClick={() => navigate('forgot-password')}>Forgot password?</button>
            {(!options || options.registrationEnabled !== false) && (
              <button type="button" className="auth-link" onClick={() => navigate('register')}>Register new user</button>
            )}
          </div>

          <p className="security-note">
            <Lock size={13} strokeWidth={2.1} aria-hidden="true" />
            <span>Your account is protected by secure authentication.</span>
          </p>
        </form>
      </div>
    </div>
  );
}

// ---- Register ----------------------------------------------------------------------------------------------

export function RegisterPage({ navigate, onRegistered }) {
  const options = useAuthOptions();
  const [form, setForm] = useState({ fullName: '', email: '', password: '', confirmPassword: '' });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = key => value => setForm(previous => ({ ...previous, [key]: key === 'fullName' ? onlyNameChars(value) : value }));

  function validate() {
    const found = {};
    const name = form.fullName.trim();

    if (name.length < 2) found.fullName = 'Enter your full name.';
    else if (!NAME_PATTERN.test(name)) found.fullName = 'Only letters (A-Z) and spaces are allowed.';

    if (!GMAIL_PATTERN.test(form.email.trim())) found.email = 'Email must end with @gmail.com.';
    if (form.password.length < 12) found.password = 'Use at least 12 characters.';
    else if (passwordBytes(form.password) > 72) found.password = 'That password is too long (72 bytes at most).';
    if (form.confirmPassword !== form.password) found.confirmPassword = 'The passwords do not match.';

    return found;
  }

  async function submit(event) {
    event.preventDefault();
    setError('');

    const found = validate();

    setErrors(found);

    if (Object.keys(found).length) return;

    setBusy(true);

    try {
      const res = await api('/auth/register', {
        method: 'POST',
        skipRefresh: true,
        body: { fullName: form.fullName.trim(), email: form.email.trim(), password: form.password, confirmPassword: form.confirmPassword }
      });

      onRegistered(res.message);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  if (options && options.registrationEnabled === false) {
    return (
      <div className="login-page">
        <BrandPanel heading="Join Medicare." text="Create an account to get started." />
        <div className="login-section">
          <div className="login-form">
            <div className="form-heading"><span>REGISTRATION</span><h2>Registration is closed</h2><p>Self-registration is switched off on this server. Please ask a hospital administrator to create your account.</p></div>
            <button type="button" onClick={() => navigate('login')}>Back to sign in</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="login-page">
      <BrandPanel heading="Join Medicare." text="Create your account. Hospital staff access is granted separately by an administrator." />

      <div className="login-section">
        <form className="login-form" onSubmit={submit} noValidate>
          <div className="form-heading">
            <span>NEW USER</span>
            <h2>Create your account</h2>
            <p>New accounts have no hospital access until an administrator assigns it.</p>
          </div>

          <ServerNotice options={options} />
          {error && <div className="error" role="alert">{error}</div>}

          <TextField label="Full Name" icon={<User size={16} strokeWidth={2} />} value={form.fullName} onChange={event => set('fullName')(event.target.value)} autoComplete="name" maxLength={100} error={errors.fullName} required />
          <TextField
            label="Email Address" type="email" icon={<Mail size={16} strokeWidth={2} />} value={form.email} onChange={event => set('email')(event.target.value)}
            autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} error={errors.email} required
          />
          <PasswordField label="Password" value={form.password} onChange={set('password')} autoComplete="new-password" error={errors.password} hint="At least 12 characters. A phrase of several words works well." />
          <PasswordField label="Confirm Password" value={form.confirmPassword} onChange={set('confirmPassword')} autoComplete="new-password" error={errors.confirmPassword} />

          <SubmitButton busy={busy} busyText="Creating account...">Create Account</SubmitButton>

          <div className="auth-links">
            <span>Already registered?</span>
            <button type="button" className="auth-link" onClick={() => navigate('login')}>Back to sign in</button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---- Forgot password ---------------------------------------------------------------------------------------

export function ForgotPasswordPage({ navigate }) {
  const options = useAuthOptions();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!EMAIL_PATTERN.test(email.trim())) return setError('Enter a valid email address.');

    setBusy(true);

    try {
      const res = await api('/auth/forgot-password', { method: 'POST', skipRefresh: true, body: { email: email.trim() } });

      setDone(res.message);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const checking = options === null;
  const notConfigured = Boolean(options && !options.unreachable && options.passwordResetEnabled === false);

  return (
    <div className="login-page">
      <BrandPanel heading="Locked out? We'll help." text="We email a one-time link to choose a new password. We never email passwords." />

      <div className="login-section">
        <form className="login-form" onSubmit={submit} noValidate>
          <div className="form-heading">
            <span>ACCOUNT RECOVERY</span>
            <h2>Forgot your password?</h2>
            <p>{notConfigured ? 'Self-service email reset is not active on this server.' : 'Enter the email address of your account and we will send you a reset link.'}</p>
          </div>

          <ServerNotice options={options} />

          {checking && (
            <div className="auth-info" role="status">
              Checking password recovery settings…
            </div>
          )}

          {notConfigured ? (
            <>
              <div className="auth-info" role="status">
                <strong>Email delivery is not configured yet.</strong>
                <p style={{ margin: '8px 0 0', lineHeight: 1.5 }}>
                  For <strong>staff accounts</strong>, ask a Hospital Administrator to open <strong>Staff → Account → Reset password</strong> to generate a temporary password.
                </p>
                <p style={{ margin: '8px 0 0', fontSize: 12.5, opacity: 0.9 }}>
                  Administrators can enable email reset links by setting <code>SMTP_HOST</code>, <code>MAIL_FROM</code>, and <code>APP_PUBLIC_URL</code> in <code>backend/.env</code>.
                </p>
              </div>
              <button type="button" onClick={() => navigate('login')}>Back to sign in</button>
            </>
          ) : done ? (
            <>
              <div className="auth-success" role="status">{done}</div>
              <button type="button" onClick={() => navigate('login')}>Back to sign in</button>
            </>
          ) : (
            <>
              {error && <div className="error" role="alert">{error}</div>}

              <TextField
                label="Email Address" type="email" icon={<Mail size={16} strokeWidth={2} />} value={email} onChange={event => setEmail(event.target.value)}
                placeholder="name@hospital.com"
                autoComplete="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} required disabled={checking}
              />

              <SubmitButton busy={busy} busyText="Sending...">Send Reset Link</SubmitButton>

              <div className="auth-links">
                <button type="button" className="auth-link" onClick={() => navigate('login')}>Back to sign in</button>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}

// ---- Reset password (opened from the emailed link) ------------------------------------------------------------

export function ResetPasswordPage({ token, navigate, onReset }) {
  const [state, setState] = useState(token ? 'checking' : 'invalid'); // checking | ready | invalid
  const [message, setMessage] = useState(token ? '' : 'This reset link is incomplete. Open the link from your email again, or request a new one.');
  const [form, setForm] = useState({ newPassword: '', confirmPassword: '' });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) return undefined;

    let cancelled = false;

    api('/auth/reset-password/verify', { method: 'POST', skipRefresh: true, body: { token } })
      .then(() => { if (!cancelled) setState('ready'); })
      .catch(err => {
        if (cancelled) return;

        setState('invalid');
        setMessage(err.status === 400 ? 'This reset link is invalid, has expired or was already used. Request a new one.' : describeError(err));
      });

    return () => { cancelled = true; };
  }, [token]);

  async function submit(event) {
    event.preventDefault();
    setError('');

    const found = {};

    if (form.newPassword.length < 12) found.newPassword = 'Use at least 12 characters.';
    else if (passwordBytes(form.newPassword) > 72) found.newPassword = 'That password is too long (72 bytes at most).';
    if (form.confirmPassword !== form.newPassword) found.confirmPassword = 'The passwords do not match.';

    setErrors(found);

    if (Object.keys(found).length) return;

    setBusy(true);

    try {
      const res = await api('/auth/reset-password', { method: 'POST', skipRefresh: true, body: { token, newPassword: form.newPassword, confirmPassword: form.confirmPassword } });

      onReset(res.message);
    } catch (err) {
      if (err.code === 'INVALID_RESET_LINK') {
        setState('invalid');
        setMessage(describeError(err));
      } else {
        setError(describeError(err));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <BrandPanel heading="Choose a new password." text="Pick something only you know. You will be signed out of all other devices." />

      <div className="login-section">
        <form className="login-form" onSubmit={submit} noValidate>
          <div className="form-heading">
            <span>ACCOUNT RECOVERY</span>
            <h2>Set a new password</h2>
            <p>{state === 'ready' ? 'Choose a new password for your account.' : 'We are checking your reset link.'}</p>
          </div>

          {state === 'checking' && <div className="auth-info" role="status"><span className="button-spinner" style={{ borderColor: 'rgba(29,79,133,0.3)', borderTopColor: '#1d4f85' }} aria-hidden="true" />Checking your link...</div>}

          {state === 'invalid' && (
            <>
              <div className="error" role="alert">{message}</div>
              <button type="button" onClick={() => navigate('forgot-password')}>Request a new link</button>
              <div className="auth-links"><button type="button" className="auth-link" onClick={() => navigate('login')}>Back to sign in</button></div>
            </>
          )}

          {state === 'ready' && (
            <>
              {error && <div className="error" role="alert">{error}</div>}
              <PasswordField label="New Password" value={form.newPassword} onChange={value => setForm(previous => ({ ...previous, newPassword: value }))} autoComplete="new-password" error={errors.newPassword} hint="At least 12 characters." />
              <PasswordField label="Confirm New Password" value={form.confirmPassword} onChange={value => setForm(previous => ({ ...previous, confirmPassword: value }))} autoComplete="new-password" error={errors.confirmPassword} />
              <SubmitButton busy={busy} busyText="Saving...">Reset Password</SubmitButton>
              <div className="auth-links"><button type="button" className="auth-link" onClick={() => navigate('login')}>Back to sign in</button></div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}

// ---- Forced password change after the first sign-in ------------------------------------------------------------------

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
    if (passwordBytes(next) > 72) return setError('New password is too long (maximum 72 bytes).');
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
        <form className="login-form" onSubmit={submit} noValidate>
          <div className="form-heading">
            <span>ACCOUNT SECURITY</span>
            <h2>Change Your Password</h2>
            <p>Your administrator requires you to change your temporary password.</p>
          </div>

          {error && <div className="error" role="alert">{error}</div>}

          <PasswordField label="Current Password" value={current} onChange={setCurrent} autoComplete="current-password" />
          <PasswordField label="New Password" value={next} onChange={setNext} autoComplete="new-password" minLength={12} hint="At least 12 characters." />
          <PasswordField label="Confirm New Password" value={confirm} onChange={setConfirm} autoComplete="new-password" minLength={12} />

          <SubmitButton busy={busy} busyText="Updating Password...">Update Password</SubmitButton>
          <button type="button" className="auth-link" style={{ marginTop: 14 }} onClick={logout}>Sign out</button>
        </form>
      </div>
    </div>
  );
}
