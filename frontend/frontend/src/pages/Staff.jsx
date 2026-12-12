import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, formatDateTime, formatMoney, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Panel, SearchBox, Spinner, StatCard, Tabs, useFeedback } from '../components/ui';
import NurseDutyChart from '../components/NurseDutyChart';
import DoctorFollowUps from '../components/DoctorFollowUps';
import { GMAIL_PATTERN, NAME_PATTERN, PHONE_10_PATTERN, onlyNameChars, onlyTenDigits } from '../utils/validation';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHIFTS = ['MORNING', 'EVENING', 'NIGHT'];
const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'];

function ScheduleModal({ doctor, onClose, onSaved }) {
  const { toast } = useFeedback();
  const [rows, setRows] = useState(() =>
    (doctor.doctor?.schedules || []).map(item => ({ dayOfWeek: item.dayOfWeek, startTime: item.startTime, endTime: item.endTime, slotMinutes: item.slotMinutes }))
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const update = (index, key, value) => setRows(list => list.map((row, i) => (i === index ? { ...row, [key]: value } : row)));

  async function save() {
    setError('');

    for (const row of rows) {
      if (!row.startTime || !row.endTime || row.endTime <= row.startTime) return setError('Each slot needs an end time after its start time.');
    }

    setBusy(true);

    try {
      await api(`/staff/directory/${doctor.id}/schedule`, {
        method: 'PUT',
        body: { schedules: rows.map(row => ({ ...row, dayOfWeek: Number(row.dayOfWeek), slotMinutes: Number(row.slotMinutes) })) }
      });

      toast.success('Availability updated.');
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Availability: Dr. ${fullName(doctor)}`} onClose={onClose}>
      {error && <div className="hms-error" role="alert">{error}</div>}
      {rows.length === 0 && <p className="hms-muted">No weekly slots yet. Add the days and hours this doctor sees patients.</p>}

      {rows.map((row, index) => (
        <div key={index} className="hms-inline-form" style={{ marginBottom: 10 }}>
          <Field label="Day">
            <select value={row.dayOfWeek} onChange={event => update(index, 'dayOfWeek', Number(event.target.value))}>
              {DAYS.map((day, value) => <option key={day} value={value}>{day}</option>)}
            </select>
          </Field>
          <Field label="From"><input type="time" value={row.startTime} onChange={event => update(index, 'startTime', event.target.value)} /></Field>
          <Field label="To"><input type="time" value={row.endTime} onChange={event => update(index, 'endTime', event.target.value)} /></Field>
          <Field label="Slot (min)"><input type="number" min="5" max="120" value={row.slotMinutes} onChange={event => update(index, 'slotMinutes', event.target.value)} /></Field>
          <button type="button" className="hms-btn small danger-ghost" onClick={() => setRows(list => list.filter((_, i) => i !== index))}>Remove</button>
        </div>
      ))}

      <button type="button" className="hms-btn ghost" onClick={() => setRows(list => [...list, { dayOfWeek: 1, startTime: '09:00', endTime: '13:00', slotMinutes: 15 }])}>+ Add slot</button>

      <div className="hms-modal-actions">
        <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="hms-btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save availability'}</button>
      </div>
    </Modal>
  );
}

const ADMIN_ROLES = ['SUPER_ADMIN', 'HOSPITAL_ADMIN'];

function roleLabel(roleKey) {
  if (roleKey === 'HOSPITAL_ADMIN') return 'Hospital Head / Owner (Full Access)';
  if (roleKey === 'DOCTOR') return 'Doctor (Clinical Staff)';
  return titleCase(roleKey);
}

// Shown once after a login is created or a password is reset. The password lives
// only in this component's state: it is not stored, logged or fetched again.
function PasswordModal({ issued, onClose }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(issued.password);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Modal title={issued.kind === 'created' ? 'Login created' : 'Password reset'} onClose={onClose}>
      <p>Give this temporary password to <strong>{issued.name}</strong> now. <strong>It will not be shown again.</strong> They must choose a new password the first time they sign in{issued.kind === 'reset' ? ', and every device they were signed in on has been signed out' : ''}.</p>
      <p className="hms-muted" style={{ margin: '4px 0' }}>Sign-in email: {issued.email}</p>
      <pre className="hms-code" style={{ fontSize: 20, letterSpacing: 1, textAlign: 'center', margin: '12px 0' }} data-testid="temporary-password">{issued.password}</pre>
      <div className="hms-modal-actions">
        <button type="button" className="hms-btn ghost" onClick={copy}>{copied ? 'Copied' : 'Copy password'}</button>
        <button type="button" className="hms-btn primary" onClick={onClose}>I have passed it on</button>
      </div>
    </Modal>
  );
}

function AccountPanel({ row, currentHospitalHead, onChanged, onIssued }) {
  const { toast, confirm } = useFeedback();
  const [busy, setBusy] = useState('');
  const [newRole, setNewRole] = useState('');

  if (!row) return null;

  const account = row.account;
  const roles = row.assignableRoles || [];
  const chosenRole = newRole || roles[0] || '';

  async function run(label, action) {
    setBusy(label);

    try {
      await action();
      onChanged();
    } catch (error) {
      toast.error(error);
    } finally {
      setBusy('');
    }
  }

  const create = () => run('create', async () => {
    const res = await api(`/staff/${row.employeeId}/account`, { method: 'POST', body: { role: chosenRole } });

    toast.success('Login created.');
    onIssued({ kind: 'created', name: row.name, email: res.data.email, password: res.temporaryPassword });
  });

  const patch = (label, body, message) => run(label, async () => {
    await api(`/staff/accounts/${account.id}`, { method: 'PATCH', body });
    toast.success(message);
  });

  async function deactivate() {
    const ok = await confirm({ title: 'Deactivate login', message: `${row.name} will be signed out everywhere and will not be able to sign in until the login is activated again.`, confirmLabel: 'Deactivate', danger: true });

    if (ok) patch('active', { isActive: false }, 'Login deactivated.');
  }

  async function reset() {
    const ok = await confirm({ title: 'Reset password', message: `Issue a new temporary password for ${row.name}? Their current password stops working and every device they are signed in on is signed out.`, confirmLabel: 'Reset password', danger: true });

    if (!ok) return;

    run('reset', async () => {
      const res = await api(`/staff/accounts/${account.id}/reset-password`, { method: 'POST' });

      toast.success('Password reset.');
      onIssued({ kind: 'reset', name: row.name, email: account.email, password: res.temporaryPassword });
    });
  }

  async function signOutAll() {
    const ok = await confirm({ title: 'Sign out everywhere', message: `End every session of ${row.name}? They stay able to sign in again with their password.`, confirmLabel: 'Sign out everywhere', danger: true });

    if (ok) run('sessions', async () => { toast.success((await api(`/staff/accounts/${account.id}/revoke-sessions`, { method: 'POST' })).message); });
  }

  async function assignHospitalHead() {
    const ok = await confirm({
      title: 'Assign as Hospital Head / Owner',
      message: `Grant ${row.name} full hospital visibility (Hospital Admin access)? They will be signed out of active sessions and should sign in on the Administrator tab.`,
      confirmLabel: 'Assign as Hospital Head'
    });

    if (ok) patch('role', { role: 'HOSPITAL_ADMIN' }, `${row.name} is now Hospital Head (Full Access).`);
  }

  return (
    <>
      <h4 style={{ margin: '20px 0 8px' }}>Login account</h4>

      {!account ? (
        <>
          <p className="hms-muted">This staff member has no login yet.</p>
          {row.canCreate ? (
            <div className="hms-inline-form">
              {roles.length > 1 && (
                <Field label="Access level">
                  <select value={chosenRole} onChange={event => setNewRole(event.target.value)}>{roles.map(role => <option key={role} value={role}>{roleLabel(role)}</option>)}</select>
                </Field>
              )}
              <button type="button" className="hms-btn primary" disabled={Boolean(busy) || !chosenRole} onClick={create}>{busy === 'create' ? 'Creating…' : `Create login${roles.length === 1 ? ` (${roleLabel(roles[0])})` : ''}`}</button>
            </div>
          ) : <p className="hms-muted">Only a Super Admin or Hospital Admin can create logins, and only for active staff.</p>}
        </>
      ) : (
        <>
          <dl className="hms-details">
            <div><dt>Sign-in email</dt><dd>{account.email}</dd></div>
            <div><dt>Role</dt><dd>{roleLabel(account.role?.key)}</dd></div>
            <div><dt>Status</dt><dd><Badge value={account.locked ? 'SUSPENDED' : account.isActive ? 'ACTIVE' : 'INACTIVE'} label={account.locked ? 'locked' : account.isActive ? 'active' : 'inactive'} /></dd></div>
            <div><dt>Last sign-in</dt><dd>{account.lastLoginAt ? formatDateTime(account.lastLoginAt) : 'Never'}</dd></div>
            {account.mustChangePassword && <div><dt>Password</dt><dd>Must be changed at next sign-in</dd></div>}
          </dl>

          {account.role?.key === 'HOSPITAL_ADMIN' && (
            <p className="hms-muted" style={{ marginTop: 10 }}>
              Assigned as <strong>Hospital Head / Owner</strong> — has full hospital visibility and signs in on the <strong>Administrator</strong> tab.
            </p>
          )}

          {row.type === 'DOCTOR' && currentHospitalHead && currentHospitalHead.employeeId !== row.employeeId && (
            <p className="hms-muted" style={{ marginTop: 10 }}>
              Hospital Head is currently assigned to <strong>Dr. {currentHospitalHead.name}</strong>. Only one doctor can hold Hospital Head access at a time.
            </p>
          )}

          {row.canManage ? (
            <>
              <div className="hms-page-actions" style={{ marginTop: 12, flexWrap: 'wrap' }}>
                {row.type === 'DOCTOR' && account.role?.key !== 'HOSPITAL_ADMIN' && roles.includes('HOSPITAL_ADMIN') && (
                  <button type="button" className="hms-btn small primary" disabled={Boolean(busy)} onClick={assignHospitalHead}>
                    {busy === 'role' ? 'Updating…' : 'Assign as Hospital Head'}
                  </button>
                )}
                {account.isActive
                  ? <button type="button" className="hms-btn small danger-ghost" disabled={Boolean(busy)} onClick={deactivate}>Deactivate</button>
                  : <button type="button" className="hms-btn small ghost" disabled={Boolean(busy)} onClick={() => patch('active', { isActive: true }, 'Login activated.')}>Activate</button>}
                {account.locked && <button type="button" className="hms-btn small ghost" disabled={Boolean(busy)} onClick={() => patch('unlock', { unlock: true }, 'Login unlocked.')}>Unlock</button>}
                <button type="button" className="hms-btn small ghost" disabled={Boolean(busy)} onClick={reset}>{busy === 'reset' ? 'Resetting…' : 'Reset password'}</button>
                <button type="button" className="hms-btn small ghost" disabled={Boolean(busy)} onClick={signOutAll}>Sign out everywhere</button>
              </div>

              {roles.length > 1 && (
                <div className="hms-inline-form" style={{ marginTop: 12 }}>
                  <Field label="Change role">
                    <select value={newRole || account.role?.key} onChange={event => setNewRole(event.target.value)}>{roles.map(role => <option key={role} value={role}>{roleLabel(role)}</option>)}</select>
                  </Field>
                  <button type="button" className="hms-btn small ghost" disabled={Boolean(busy) || !newRole || newRole === account.role?.key} onClick={() => patch('role', { role: newRole }, 'Role changed. The user was signed out.')}>Save role</button>
                </div>
              )}
            </>
          ) : <p className="hms-muted" style={{ marginTop: 10 }}>You can view this login but not change it.</p>}
        </>
      )}
    </>
  );
}

const WARD_TONE = { current: 'ACTIVE', scheduled: 'SCHEDULED', ended: 'INACTIVE' };

// A nurse sees the patients admitted to the wards listed here as current, and
// nothing else. Ending an assignment keeps it in this list as history.
function WardAssignments({ nurse, canManage }) {
  const { toast, confirm } = useFeedback();
  const list = useAsync(() => api(`/staff/nurses/${nurse.id}/wards`).then(res => res.data), [nurse.id]);
  const wards = useAsync(() => (canManage ? api('/staff/wards').then(res => res.data) : Promise.resolve([])), [canManage]);
  const [wardId, setWardId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState('');

  const rows = list.data || [];
  // The database allows one open (no end date) ward assignment per nurse.
  const openRow = rows.find(row => row.status !== 'ended' && !row.toDate);
  const hasOpen = Boolean(openRow);
  const taken = new Set(rows.filter(row => row.status !== 'ended').map(row => row.ward.id));
  const free = (wards.data || []).filter(ward => !taken.has(ward.id));

  async function assign(event) {
    event.preventDefault();

    if (!wardId) return toast.error('Choose a ward.');

    setBusy('assign');

    try {
      const body = { wardId };

      if (fromDate) body.fromDate = fromDate;
      if (reason.trim()) body.reason = reason.trim();

      toast.success((await api(`/staff/nurses/${nurse.id}/wards`, { method: 'POST', body })).message);
      setWardId('');
      setFromDate('');
      setReason('');
      list.reload();
    } catch (error) {
      toast.error(error);
    } finally {
      setBusy('');
    }
  }

  async function end(row) {
    const ok = await confirm({
      title: 'End ward assignment',
      message: `${fullName(nurse)} will no longer see the patients in ${row.ward.name}. The assignment stays in the history.`,
      confirmLabel: 'End assignment',
      danger: true
    });

    if (!ok) return;

    setBusy(row.id);

    try {
      toast.success((await api(`/staff/nurses/${nurse.id}/wards/${row.id}/end`, { method: 'POST' })).message);
      list.reload();
    } catch (error) {
      toast.error(error);
    } finally {
      setBusy('');
    }
  }

  return (
    <>
      <h4 style={{ margin: '20px 0 8px' }}>Ward assignments</h4>
      <p className="hms-muted" style={{ margin: '0 0 8px' }}>This nurse sees only the patients currently admitted to a ward marked current below.</p>
      <ErrorBanner error={list.error} onRetry={list.reload} />

      {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
        <p className="hms-muted">No ward assignments yet, so this nurse sees no patients.</p>
      ) : (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>Ward</th><th>From</th><th>Until</th><th>Status</th><th /></tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id}>
                  <td>{row.ward.name}{row.reason && <><br /><small className="hms-muted">{row.reason}</small></>}</td>
                  <td>{formatDate(row.fromDate)}</td>
                  <td>{row.toDate ? formatDate(row.toDate) : 'Open-ended'}</td>
                  <td><Badge value={WARD_TONE[row.status]} label={row.status} /></td>
                  <td>{canManage && row.status !== 'ended' && <button type="button" className="hms-btn small danger-ghost" disabled={Boolean(busy)} onClick={() => end(row)}>{busy === row.id ? 'Ending…' : 'End'}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canManage && hasOpen && (
        <p className="hms-muted" style={{ marginTop: 12 }}>
          This nurse is assigned to {openRow.ward.name} with no end date. A nurse can be assigned to one ward at a time: end that assignment to move them to another ward.
        </p>
      )}

      {canManage && !hasOpen && (
        <form onSubmit={assign} className="hms-inline-form" style={{ marginTop: 12 }}>
          <Field label="Assign to ward">
            <select value={wardId} onChange={event => setWardId(event.target.value)}>
              <option value="">Choose a ward</option>
              {free.map(ward => <option key={ward.id} value={ward.id}>{ward.name}</option>)}
            </select>
          </Field>
          <Field label="From (optional)"><input type="date" value={fromDate} onChange={event => setFromDate(event.target.value)} /></Field>
          <Field label="Note (optional)"><input value={reason} maxLength={200} onChange={event => setReason(event.target.value)} /></Field>
          <button type="submit" className="hms-btn small primary" disabled={Boolean(busy) || !wardId}>{busy === 'assign' ? 'Assigning…' : 'Assign'}</button>
        </form>
      )}
    </>
  );
}

function ProfileModal({ member, onClose, onEditProfile, canEditProfile, onEditSchedule, canEditSchedule, accountRow, currentHospitalHead, onAccountChanged, onIssued, showWards, canManageWards }) {
  const isDoctor = member.type === 'DOCTOR';
  const schedules = [...(member.doctor?.schedules || [])].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime));

  return (
    <Modal title={`${isDoctor ? 'Dr. ' : ''}${fullName(member)}`} onClose={onClose}>
      <dl className="hms-details">
        <div><dt>Employee ID</dt><dd>{member.employeeCode}</dd></div>
        <div><dt>Status</dt><dd><Badge value={member.status} /></dd></div>
        <div><dt>Department</dt><dd>{member.department?.name || '—'}</dd></div>
        <div><dt>Joined</dt><dd>{formatDate(member.joiningDate)}</dd></div>
        <div><dt>Qualification</dt><dd>{member.qualification || member.nurse?.nursingQualification || '—'}</dd></div>
        <div><dt>Experience</dt><dd>{(member.doctor || member.nurse)?.experienceYears ?? 0} years</dd></div>
        {member.email !== undefined && <div><dt>Email</dt><dd>{member.email || '—'}</dd></div>}
        {member.phone !== undefined && <div><dt>Phone</dt><dd>{member.phone || '—'}</dd></div>}
        {isDoctor && <div><dt>Specialization</dt><dd>{member.doctor?.specialization}</dd></div>}
        {isDoctor && <div><dt>Consultation fee</dt><dd>{formatMoney(member.doctor?.consultationFee)}</dd></div>}
        {isDoctor && <div><dt>OPD room</dt><dd>{member.doctor?.opdRoom || '—'}</dd></div>}
        {isDoctor && <div><dt>Accepts appointments</dt><dd>{member.doctor?.acceptsAppointments ? 'Yes' : 'No'}</dd></div>}
        {!isDoctor && <div><dt>Shifts</dt><dd>{(member.nurse?.availableShifts || []).map(titleCase).join(', ') || '—'}</dd></div>}
      </dl>

      {isDoctor && member.doctor?.bio && <p style={{ marginTop: 16 }}>{member.doctor.bio}</p>}

      {canEditProfile && (
        <div className="hms-page-actions" style={{ marginTop: 14 }}>
          <button type="button" className="hms-btn small ghost" onClick={onEditProfile}>Edit profile</button>
        </div>
      )}

      {isDoctor && (
        <>
          <h4 style={{ margin: '20px 0 8px' }}>Weekly availability</h4>
          {schedules.length === 0 ? <p className="hms-muted">No availability set.</p> : (
            <div className="hms-table-wrap">
              <table className="hms-table">
                <thead><tr><th>Day</th><th>Hours</th><th>Slot</th></tr></thead>
                <tbody>
                  {schedules.map(item => (
                    <tr key={`${item.dayOfWeek}-${item.startTime}`}>
                      <td>{DAYS[item.dayOfWeek]}</td><td>{item.startTime} – {item.endTime}</td><td>{item.slotMinutes} min</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {canEditSchedule && <div className="hms-modal-actions"><button type="button" className="hms-btn primary" onClick={onEditSchedule}>Edit availability</button></div>}
        </>
      )}

      <AccountPanel key={member.id} row={accountRow} currentHospitalHead={currentHospitalHead} onChanged={onAccountChanged} onIssued={onIssued} />

      {member.type === 'NURSE' && showWards && <WardAssignments nurse={member} canManage={canManageWards} />}
    </Modal>
  );
}
function localToday() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function DepartmentField({ departments, value, onChange, onAdded }) {
  const { toast } = useFeedback();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  async function saveDepartment() {
    const trimmed = name.trim();
    if (trimmed.length < 2) return toast.error('Enter a department name (at least 2 characters).');

    setSaving(true);
    try {
      const res = await api('/staff/departments', { method: 'POST', body: { name: trimmed } });
      toast.success(res.message || 'Department added.');
      setName('');
      setAdding(false);
      await onAdded(res.data);
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Field label="Department">
        <select
          value={value}
          onChange={event => {
            if (event.target.value === '__ADD_DEPARTMENT__') {
              setAdding(true);
              return;
            }
            setAdding(false);
            onChange(event.target.value);
          }}
        >
          <option value="">None</option>
          {departments.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          <option value="__ADD_DEPARTMENT__">+ Add department…</option>
        </select>
      </Field>
      {adding && (
        <Field label="New department" wide>
          <div className="hms-inline-form">
            <input
              value={name}
              maxLength={80}
              onChange={event => setName(event.target.value)}
              placeholder="e.g. Cardiology"
              autoFocus
            />
            <button type="button" className="hms-btn small primary" disabled={saving} onClick={saveDepartment}>
              {saving ? 'Adding…' : 'Add department'}
            </button>
            <button type="button" className="hms-btn small ghost" disabled={saving} onClick={() => { setAdding(false); setName(''); }}>
              Cancel
            </button>
          </div>
        </Field>
      )}
    </>
  );
}

const createEmptyStaff = () => ({
  firstName: '', lastName: '', email: '', phone: '',
  gender: 'UNDISCLOSED', dateOfBirth: '',
  qualification: '', departmentId: '',
  joiningDate: localToday(),
  specialization: '', medicalRegistrationNumber: '',
  registrationCouncil: '',
  opdRoom: '', consultationFee: '0',
  experienceYears: '0',
  bio: '',
  nursingQualification: '',
  nursingRegistrationNumber: '',
  availableShifts: []
});

const SPECIALIZATIONS = [
  'General Medicine',
  'Cardiology',
  'Dermatology',
  'Neurology',
  'Orthopedics',
  'Pediatrics',
  'Gynecology',
  'ENT',
  'Ophthalmology',
  'Psychiatry',
  'Radiology',
  'Anesthesiology',
  'General Surgery',
  'Dentistry',
  'Urology',
  'Oncology',
  'Other'
];

function RegisterModal({ type, onClose, onSaved }) {
  const { toast } = useFeedback();
  const departments = useAsync(() => api('/staff/departments').then(res => res.data || []), []);
  const isNurseForm = type === 'NURSE';
  const wardList = useAsync(() => (isNurseForm ? api('/staff/wards').then(res => res.data || []) : Promise.resolve([])), []);
  const [form, setForm] = useState(() => ({ ...createEmptyStaff(), wardId: '', employmentStatus: 'ACTIVE' }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isDoctor = type === 'DOCTOR';

  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));
  const setName = key => event => setForm(previous => ({ ...previous, [key]: onlyNameChars(event.target.value) }));
  const setDigits = key => event => setForm(previous => ({ ...previous, [key]: onlyTenDigits(event.target.value) }));
  const toggleShift = shift => setForm(previous => ({
    ...previous,
    availableShifts: previous.availableShifts.includes(shift) ? previous.availableShifts.filter(item => item !== shift) : [...previous.availableShifts, shift]
  }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    const firstName = form.firstName.trim();
    const lastName = form.lastName.trim();
    const email = form.email.trim();
    const phone = form.phone.trim();

    if (!firstName || !lastName) return setError('First and last name are required.');
    if (!NAME_PATTERN.test(firstName) || !NAME_PATTERN.test(lastName)) return setError('Names can contain letters (A-Z) and spaces only.');
    if (!PHONE_10_PATTERN.test(phone)) return setError('Phone number must be exactly 10 digits.');
    if (!GMAIL_PATTERN.test(email)) return setError('Email must end with @gmail.com.');
    if (isDoctor && (!form.specialization.trim() || !form.medicalRegistrationNumber.trim())) return setError('Specialization and medical registration number are required.');

    const body = {
      employeeType: type,
      firstName: form.firstName.trim(), lastName: form.lastName.trim(), email: form.email.trim(), phone: form.phone.trim(),
      gender: form.gender, joiningDate: form.joiningDate, status: isNurseForm ? form.employmentStatus : 'ACTIVE',
      experienceYears: Number(form.experienceYears || 0)
    };

    ['dateOfBirth', 'qualification', 'departmentId'].forEach(key => { if (form[key]) body[key] = form[key]; });

    if (isDoctor) {
      Object.assign(body, {
        specialization: form.specialization.trim(),
        medicalRegistrationNumber: form.medicalRegistrationNumber.trim(),
        consultationFee: Number(form.consultationFee || 0)
      });
    ['registrationCouncil', 'opdRoom', 'bio'].forEach(key => {
    const value = (form[key] || '').trim();

    if (value) {
        body[key] = value;
    }
});
    } else {
      // The compact nurse form has one Qualification box; it fills both qualification fields.
      if (form.qualification.trim()) body.nursingQualification = form.qualification.trim();
      if (form.nursingRegistrationNumber.trim()) body.nursingRegistrationNumber = form.nursingRegistrationNumber.trim();
      body.availableShifts = form.availableShifts;
    }

    setBusy(true);

    try {
      const res = await api('/staff', { method: 'POST', body });

      const code = res.data?.employeeCode;

      toast.success(`${isDoctor ? 'Doctor' : 'Nurse'} registered${code ? `. ID ${code}` : ''}.`);

      // A ward chosen on the compact nurse form is assigned right after the record is created.
      if (!isDoctor && form.wardId && res.data?.id) {
        try {
          await api(`/staff/nurses/${res.data.id}/wards`, { method: 'POST', body: { wardId: form.wardId } });
        } catch (wardError) {
          toast.error(`The nurse was registered, but the ward could not be assigned: ${describeError(wardError)}`);
        }
      }

      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Register ${isDoctor ? 'doctor' : 'nurse'}`} onClose={onClose} size={isDoctor ? 'large' : undefined}>
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <ErrorBanner error={departments.error || wardList.error} onRetry={() => { departments.reload(); wardList.reload(); }} />

        <div className="hms-form-grid">
          <Field label="First name *"><input value={form.firstName} onChange={setName('firstName')} maxLength={80} placeholder="Letters only" /></Field>
          <Field label="Last name *"><input value={form.lastName} onChange={setName('lastName')} maxLength={80} placeholder="Letters only" /></Field>
          <Field label="Phone *"><input value={form.phone} onChange={setDigits('phone')} maxLength={10} inputMode="numeric" placeholder="10-digit mobile number" /></Field>
          <Field label="Email *"><input type="email" value={form.email} onChange={set('email')} placeholder="name@gmail.com" /></Field>
          <Field label="Gender"><select value={form.gender} onChange={set('gender')}>{GENDERS.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select></Field>
          <Field label="Date of birth"><input type="date" max={localToday()} value={form.dateOfBirth} onChange={set('dateOfBirth')} /></Field>
          <DepartmentField
            departments={departments.data || []}
            value={form.departmentId}
            onChange={departmentId => setForm(previous => ({ ...previous, departmentId }))}
            onAdded={async created => {
              await departments.reload();
              if (created?.id) setForm(previous => ({ ...previous, departmentId: created.id }));
            }}
          />
          <Field label="Joining date *"><input type="date" value={form.joiningDate} onChange={set('joiningDate')} /></Field>
          <Field label="Qualification"><input value={form.qualification} onChange={set('qualification')} placeholder={isNurseForm ? 'e.g. GNM, B.Sc Nursing' : undefined} /></Field>
          <Field label="Experience (years)"><input type="number" min="0" max="70" value={form.experienceYears} onChange={set('experienceYears')} /></Field>

          {isDoctor ? (
            <>
              <Field label="Specialization *">
                <select value={form.specialization} onChange={set('specialization')}>
                  <option value="">Select specialization</option>
                  {SPECIALIZATIONS.map(item => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
              </Field>
              <Field label="Medical registration no. *"><input value={form.medicalRegistrationNumber} onChange={set('medicalRegistrationNumber')} /></Field>
              <Field label="OPD room"><input value={form.opdRoom} onChange={set('opdRoom')} /></Field>
              <Field label="Consultation fee"><input type="number" min="0" step="0.01" value={form.consultationFee} onChange={set('consultationFee')} /></Field>
            </>
          ) : (
            <>
              <Field label="Nursing registration no."><input value={form.nursingRegistrationNumber} onChange={set('nursingRegistrationNumber')} /></Field>
              <Field label="Assigned ward" hint="Optional. A nurse sees only the patients in this ward.">
                <select value={form.wardId} onChange={set('wardId')}>
                  <option value="">Not assigned yet</option>
                  {(wardList.data || []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </Field>
              <Field label="Employment status">
                <select value={form.employmentStatus} onChange={set('employmentStatus')}>
                  {['ACTIVE', 'ON_LEAVE'].map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
                </select>
              </Field>
              <Field label="Available shifts" wide>
                <div className="hms-inline-form">
                  {SHIFTS.map(shift => (
                    <label key={shift} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input type="checkbox" style={{ width: 'auto' }} checked={form.availableShifts.includes(shift)} onChange={() => toggleShift(shift)} />
                      {titleCase(shift)}
                    </label>
                  ))}
                </div>
              </Field>
            </>
          )}
          
        </div>

        <p className="hms-muted">The staff ID is generated automatically when you save. Registering creates the staff record only; create the login afterwards from the staff member's profile.</p>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Register'}</button>
        </div>
      </form>
    </Modal>
  );
}

function EditStaffModal({ member, onClose, onSaved }) {
  const { toast } = useFeedback();
  const isDoctor = member.type === 'DOCTOR';
  const departments = useAsync(() => api('/staff/departments').then(res => res.data || []), []);
  const [form, setForm] = useState({
    firstName: member.firstName || '',
    lastName: member.lastName || '',
    phone: member.phone || '',
    email: member.email || '',
    departmentId: member.department?.id || '',
    qualification: member.qualification || member.nurse?.nursingQualification || '',
    experienceYears: String((member.doctor || member.nurse)?.experienceYears ?? 0),
    specialization: member.doctor?.specialization || '',
    opdRoom: member.doctor?.opdRoom || '',
    consultationFee: String(member.doctor?.consultationFee ?? 0),
    acceptsAppointments: member.doctor?.acceptsAppointments !== false,
    bio: member.doctor?.bio || '',
    availableShifts: member.nurse?.availableShifts || []
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));
  const setName = key => event => setForm(previous => ({ ...previous, [key]: onlyNameChars(event.target.value) }));
  const setDigits = key => event => setForm(previous => ({ ...previous, [key]: onlyTenDigits(event.target.value) }));
  const toggleShift = shift => setForm(previous => ({
    ...previous,
    availableShifts: previous.availableShifts.includes(shift)
      ? previous.availableShifts.filter(item => item !== shift)
      : [...previous.availableShifts, shift]
  }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    const firstName = form.firstName.trim();
    const lastName = form.lastName.trim();
    const email = form.email.trim();
    const phone = form.phone.trim();

    if (!firstName || !lastName) return setError('First and last name are required.');
    if (!NAME_PATTERN.test(firstName) || !NAME_PATTERN.test(lastName)) return setError('Names can contain letters (A-Z) and spaces only.');
    if (!PHONE_10_PATTERN.test(phone)) return setError('Phone number must be exactly 10 digits.');
    if (!GMAIL_PATTERN.test(email)) return setError('Email must end with @gmail.com.');
    if (isDoctor && !form.specialization.trim()) return setError('Specialization is required.');

    const body = {
      firstName,
      lastName,
      phone,
      email,
      departmentId: form.departmentId || null,
      qualification: form.qualification.trim() || null,
      experienceYears: Number(form.experienceYears || 0)
    };

    if (isDoctor) {
      body.specialization = form.specialization.trim();
      body.opdRoom = form.opdRoom.trim() || null;
      body.consultationFee = Number(form.consultationFee || 0);
      body.acceptsAppointments = Boolean(form.acceptsAppointments);
      body.bio = form.bio.trim() || null;
    } else {
      body.nursingQualification = form.qualification.trim() || null;
      body.availableShifts = form.availableShifts;
    }

    setBusy(true);

    try {
      const res = await api(`/staff/directory/${member.id}`, { method: 'PATCH', body });

      toast.success(res.message || 'Staff profile updated.');
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Edit ${isDoctor ? `Dr. ${fullName(member)}` : fullName(member)}`} onClose={onClose} size={isDoctor ? 'large' : undefined}>
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <ErrorBanner error={departments.error} onRetry={departments.reload} />
        <div className="hms-form-grid">
          <Field label="First name *"><input value={form.firstName} onChange={setName('firstName')} maxLength={80} /></Field>
          <Field label="Last name *"><input value={form.lastName} onChange={setName('lastName')} maxLength={80} /></Field>
          <Field label="Phone *"><input value={form.phone} onChange={setDigits('phone')} maxLength={10} inputMode="numeric" /></Field>
          <Field label="Email *"><input type="email" value={form.email} onChange={set('email')} /></Field>
          <DepartmentField
            departments={departments.data || []}
            value={form.departmentId}
            onChange={departmentId => setForm(previous => ({ ...previous, departmentId }))}
            onAdded={async created => {
              await departments.reload();
              if (created?.id) setForm(previous => ({ ...previous, departmentId: created.id }));
            }}
          />
          <Field label="Qualification"><input value={form.qualification} onChange={set('qualification')} /></Field>
          <Field label="Experience (years)"><input type="number" min="0" max="70" value={form.experienceYears} onChange={set('experienceYears')} /></Field>

          {isDoctor ? (
            <>
              <Field label="Specialization *">
                <select value={form.specialization} onChange={set('specialization')}>
                  <option value="">Select specialization</option>
                  {[...new Set([form.specialization, ...SPECIALIZATIONS].filter(Boolean))].map(item => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
              </Field>
              <Field label="OPD room"><input value={form.opdRoom} onChange={set('opdRoom')} /></Field>
              <Field label="Consultation fee"><input type="number" min="0" step="0.01" value={form.consultationFee} onChange={set('consultationFee')} /></Field>
              <Field label="Appointments" wide>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="checkbox" checked={form.acceptsAppointments} onChange={event => setForm(prev => ({ ...prev, acceptsAppointments: event.target.checked }))} />
                  Accepts appointments
                </label>
              </Field>
              <Field label="Bio" wide><textarea value={form.bio} maxLength={2000} onChange={set('bio')} /></Field>
            </>
          ) : (
            <Field label="Available shifts" wide>
              <div className="hms-inline-form">
                {SHIFTS.map(shift => (
                  <label key={shift} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input type="checkbox" checked={form.availableShifts.includes(shift)} onChange={() => toggleShift(shift)} />
                    {titleCase(shift)}
                  </label>
                ))}
              </div>
            </Field>
          )}
        </div>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function Staff({ type, initialTab = 'directory', navigate }) {
  const { can, user } = useAuth();
  // The server enforces this too; here it only decides which buttons to show.
  const isStaffAdmin = ADMIN_ROLES.includes(user.role);
  const isDoctor = type === 'DOCTOR';
  const [tab, setTab] = useState(initialTab);
  const [search, setSearch] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [selected, setSelected] = useState(null);
  const [editing, setEditing] = useState(null);
  const [schedule, setSchedule] = useState(null);
  const [registering, setRegistering] = useState(false);
  const [issued, setIssued] = useState(null);
  const [statusBusy, setStatusBusy] = useState('');
  const { toast } = useFeedback();
  const query = useDebounced(search);

  const departments = useAsync(() => (can('staff:read') ? api('/staff/departments').then(res => res.data || []) : Promise.resolve([])), []);
  const list = useAsync(() => api('/staff/directory', { params: { type, search: query } }).then(res => res.data), [type, query]);
  const allRows = list.data || [];
  const rows = allRows.filter(member => {
    if (departmentFilter && member.department?.id !== departmentFilter) return false;
    if (statusFilter && member.status !== statusFilter) return false;
    return true;
  });
  const showContact = allRows.some(row => row.email !== undefined);

  // Login accounts, for those who may read staff records (HR Manager can look, not change).
  const accountsList = useAsync(
    () => (can('staff:read') ? api('/staff/accounts', { params: { type, limit: 500 } }).then(res => res.data) : Promise.resolve([])),
    [type]
  );
  const accountRows = Object.fromEntries((accountsList.data || []).map(row => [row.employeeId, row]));
  const currentHospitalHead = isDoctor
    ? (accountsList.data || []).find(row => row.type === 'DOCTOR' && row.account?.role?.key === 'HOSPITAL_ADMIN') || null
    : null;
  const showAccounts = can('staff:read');
  const activeMember = selected ? (allRows.find(item => item.id === selected.id) || selected) : null;

  const activeCount = allRows.filter(member => member.status === 'ACTIVE').length;
  const onLeaveCount = allRows.filter(member => member.status === 'ON_LEAVE').length;
  const loginCount = allRows.filter(member => accountRows[member.id]?.account?.isActive).length;
  const fourthCount = isDoctor
    ? allRows.filter(member => (member.doctor?.schedules || []).length > 0).length
    : allRows.filter(member => (member.nurse?.availableShifts || []).length > 0).length;
  const deptOptions = departments.data?.length
    ? departments.data
    : Array.from(new Map(allRows.filter(r => r.department).map(r => [r.department.id, r.department])).values());

  async function updateStatus(member, status) {
    if (!isStaffAdmin || statusBusy) return;
    if (!['ACTIVE', 'ON_LEAVE'].includes(status)) return;

    setStatusBusy(member.id);

    try {
      await api(`/staff/directory/${member.id}/status`, {
        method: 'PATCH',
        body: { status }
      });

      toast.success('Employment status updated.');
      list.reload();
    } catch (error) {
      toast.error(error);
      list.reload();
    } finally {
      setStatusBusy('');
    }
  }

  return (
    <>
      <PageHeader
        title={isDoctor ? 'Doctors' : 'Nurses'}
        subtitle={isDoctor ? 'Doctor profiles, specializations and weekly availability' : 'Nurse profiles, ward assignments and shift roster'}
        actions={can('staff:create') && isStaffAdmin && <button type="button" className="hms-btn primary" onClick={() => setRegistering(true)}>+ Register {isDoctor ? 'doctor' : 'nurse'}</button>}
      />

      <div className="hms-stats">
        <StatCard label={isDoctor ? 'Total doctors' : 'Total nurses'} value={allRows.length} loading={list.loading && !list.data} />
        <StatCard label="Active staff" value={activeCount} hint={`${onLeaveCount} on leave`} tone="success" loading={list.loading && !list.data} />
        {showAccounts && (
          <StatCard label="Active logins" value={loginCount} hint={`${allRows.length - loginCount} without active login`} loading={accountsList.loading && !accountsList.data} />
        )}
        <StatCard
          label={isDoctor ? 'Scheduled doctors' : 'Shifts configured'}
          value={fourthCount}
          hint={isDoctor ? 'with weekly OPD slots' : 'with shift preferences'}
          tone={fourthCount ? 'success' : 'warning'}
          loading={list.loading && !list.data}
        />
      </div>

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={isDoctor
          ? [{ value: 'directory', label: 'Doctor directory' }, { value: 'followups', label: 'Patient follow-ups' }]
          : [{ value: 'directory', label: 'Nurse directory' }, { value: 'duty', label: 'Duty chart' }]}
      />

      {isDoctor && tab === 'followups' ? (
        <DoctorFollowUps navigate={navigate} />
      ) : !isDoctor && tab === 'duty' ? (
        <NurseDutyChart />
      ) : (
        <Panel flush>
          <div className="hms-panel-body">
            <div className="hms-toolbar">
              <SearchBox value={search} onChange={setSearch} placeholder={isDoctor ? 'Search by name, code or specialization' : 'Search by name or code'} />
              {deptOptions.length > 0 && (
                <select className="hms-input" style={{ width: 'auto' }} value={departmentFilter} onChange={event => setDepartmentFilter(event.target.value)} aria-label="Filter by department">
                  <option value="">All departments</option>
                  {deptOptions.map(dept => <option key={dept.id} value={dept.id}>{dept.name}</option>)}
                </select>
              )}
              <select className="hms-input" style={{ width: 'auto' }} value={statusFilter} onChange={event => setStatusFilter(event.target.value)} aria-label="Filter by status">
                <option value="">All statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="ON_LEAVE">On Leave</option>
              </select>
              {(search || departmentFilter || statusFilter) && (
                <button type="button" className="hms-btn ghost" onClick={() => { setSearch(''); setDepartmentFilter(''); setStatusFilter(''); }}>Clear</button>
              )}
            </div>
            <ErrorBanner error={list.error} onRetry={list.reload} />
          </div>

          {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
            <EmptyState
              title={(query || departmentFilter || statusFilter) ? 'No staff match your filters' : `No ${isDoctor ? 'doctors' : 'nurses'} registered yet`}
              hint={can('staff:create') && isStaffAdmin && !query && !departmentFilter && !statusFilter ? 'Use the Register button to add the first one.' : undefined}
            />
          ) : (
            <div className="hms-table-wrap">
              <table className="hms-table">
                <thead>
                  <tr>
                    <th>ID</th><th>Name</th><th>Department</th><th>{isDoctor ? 'Specialization' : 'Qualification'}</th><th>Experience</th>
                    {isDoctor && <th className="num">Fee</th>}
                    {showContact && <th>Contact</th>}
                    <th>Status</th>{showAccounts && <th>Login</th>}<th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map(member => (
                    <tr key={member.id}>
                      <td>{member.employeeCode}</td>
                      <td>
                        <button type="button" className="hms-link" onClick={() => setSelected(member)}>{isDoctor ? 'Dr. ' : ''}{fullName(member)}</button>
                        {accountRows[member.id]?.account?.role?.key === 'HOSPITAL_ADMIN' && <> <Badge value="INFO" label="Hospital Head" /></>}
                      </td>
                      <td>{member.department?.name || '—'}</td>
                      <td>{isDoctor ? member.doctor?.specialization : member.nurse?.nursingQualification || member.qualification || '—'}</td>
                      <td>{(member.doctor || member.nurse)?.experienceYears ?? 0} yrs</td>
                      {isDoctor && <td className="num">{formatMoney(member.doctor?.consultationFee)}</td>}
                      {showContact && <td>{member.phone || '—'}<br /><small className="hms-muted">{member.email}</small></td>}
                      <td>
                        {isStaffAdmin ? (
                          <select
                            className="hms-input"
                            value={member.status}
                            disabled={Boolean(statusBusy)}
                            onChange={event => updateStatus(member, event.target.value)}
                            aria-label={`Employment status for ${fullName(member)}`}
                            style={{
                              width: 'auto',
                              minWidth: 118,
                              padding: '5px 9px',
                              fontSize: 13,
                              cursor: statusBusy ? 'wait' : 'pointer'
                            }}
                          >
                            <option value="ACTIVE">Active</option>
                            <option value="ON_LEAVE">On Leave</option>
                          </select>
                        ) : (
                          <Badge value={member.status} />
                        )}
                      </td>
                      {showAccounts && (
                        <td>
                          {accountRows[member.id]?.account
                            ? <Badge
                                value={accountRows[member.id].account.locked ? 'SUSPENDED' : accountRows[member.id].account.role?.key === 'HOSPITAL_ADMIN' ? 'INFO' : accountRows[member.id].account.isActive ? 'ACTIVE' : 'INACTIVE'}
                                label={accountRows[member.id].account.locked ? 'locked' : accountRows[member.id].account.isActive ? (accountRows[member.id].account.role?.key === 'HOSPITAL_ADMIN' ? 'Hospital Head' : 'has login') : 'login off'}
                              />
                            : <span className="hms-muted">{accountsList.loading ? '…' : 'No login'}</span>}
                        </td>
                      )}
                      <td className="actions">
                        {can('staff:update') && isStaffAdmin && (
                          <>
                            <button type="button" className="hms-btn small ghost" onClick={() => setEditing(member)}>Edit</button>{' '}
                          </>
                        )}
                        <button type="button" className="hms-btn small ghost" onClick={() => setSelected(member)}>Profile</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="hms-count">{rows.length} {isDoctor ? 'doctor' : 'nurse'}{rows.length === 1 ? '' : 's'}</p>
        </Panel>
      )}

      {activeMember && !schedule && !editing && (
        <ProfileModal
          member={activeMember}
          onClose={() => setSelected(null)}
          canEditProfile={can('staff:update') && isStaffAdmin}
          onEditProfile={() => setEditing(activeMember)}
          canEditSchedule={can('staff:update') && isStaffAdmin}
          onEditSchedule={() => setSchedule(activeMember)}
          accountRow={showAccounts ? accountRows[activeMember.id] : undefined}
          currentHospitalHead={currentHospitalHead}
          onAccountChanged={accountsList.reload}
          onIssued={setIssued}
          showWards={can('staff:read')}
          canManageWards={isStaffAdmin && can('staff:reassign_duties')}
        />
      )}
      {editing && <EditStaffModal member={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); accountsList.reload(); }} />}
      {schedule && <ScheduleModal doctor={schedule} onClose={() => setSchedule(null)} onSaved={() => { setSchedule(null); list.reload(); }} />}
      {issued && <PasswordModal issued={issued} onClose={() => setIssued(null)} />}
      {registering && <RegisterModal type={type} onClose={() => setRegistering(false)} onSaved={() => { setRegistering(false); list.reload(); }} />}
    </>
  );
}
