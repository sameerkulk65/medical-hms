import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, formatMoney, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Panel, SearchBox, Spinner, useFeedback } from '../components/ui';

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

function ProfileModal({ member, onClose, onEditSchedule, canEditSchedule }) {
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

      {isDoctor && (
        <>
          <h4 style={{ margin: '20px 0 8px' }}>Weekly availability</h4>
          {schedules.length === 0 ? <p className="hms-muted">No availability set.</p> : (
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
          )}
          {canEditSchedule && <div className="hms-modal-actions"><button type="button" className="hms-btn primary" onClick={onEditSchedule}>Edit availability</button></div>}
        </>
      )}
    </Modal>
  );
}

const EMPTY = {
  firstName: '', lastName: '', email: '', phone: '', gender: 'UNDISCLOSED', dateOfBirth: '', address: '',
  qualification: '', departmentId: '', joiningDate: new Date().toISOString().slice(0, 10),
  specialization: '', medicalRegistrationNumber: '', registrationCouncil: '', opdRoom: '', consultationFee: '0',
  experienceYears: '0', bio: '', nursingQualification: '', nursingRegistrationNumber: '', availableShifts: []
};

function RegisterModal({ type, onClose, onSaved }) {
  const { toast } = useFeedback();
  const departments = useAsync(() => api('/staff/departments').then(res => res.data || []), []);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isDoctor = type === 'DOCTOR';

  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));
  const toggleShift = shift => setForm(previous => ({
    ...previous,
    availableShifts: previous.availableShifts.includes(shift) ? previous.availableShifts.filter(item => item !== shift) : [...previous.availableShifts, shift]
  }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!form.firstName.trim() || !form.lastName.trim()) return setError('First and last name are required.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return setError('Enter a valid email address.');
    if (!form.phone.trim()) return setError('Phone is required.');
    if (isDoctor && (!form.specialization.trim() || !form.medicalRegistrationNumber.trim())) return setError('Specialization and medical registration number are required.');

    const body = {
      employeeType: type,
      firstName: form.firstName.trim(), lastName: form.lastName.trim(), email: form.email.trim(), phone: form.phone.trim(),
      gender: form.gender, joiningDate: form.joiningDate, status: 'ACTIVE',
      experienceYears: Number(form.experienceYears || 0)
    };

    ['dateOfBirth', 'address', 'qualification', 'departmentId'].forEach(key => { if (form[key]) body[key] = form[key]; });

    if (isDoctor) {
      Object.assign(body, {
        specialization: form.specialization.trim(),
        medicalRegistrationNumber: form.medicalRegistrationNumber.trim(),
        consultationFee: Number(form.consultationFee || 0)
      });
      ['registrationCouncil', 'opdRoom', 'bio'].forEach(key => { if (form[key].trim()) body[key] = form[key].trim(); });
    } else {
      body.availableShifts = form.availableShifts;
      ['nursingQualification', 'nursingRegistrationNumber'].forEach(key => { if (form[key].trim()) body[key] = form[key].trim(); });
    }

    setBusy(true);

    try {
      const res = await api('/staff', { method: 'POST', body });

      toast.success(res.message || `${isDoctor ? 'Doctor' : 'Nurse'} registered.`);
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Register ${isDoctor ? 'doctor' : 'nurse'}`} onClose={onClose} size="large">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <ErrorBanner error={departments.error} />

        <div className="hms-form-grid">
          <Field label="First name *"><input value={form.firstName} onChange={set('firstName')} /></Field>
          <Field label="Last name *"><input value={form.lastName} onChange={set('lastName')} /></Field>
          <Field label="Email *"><input type="email" value={form.email} onChange={set('email')} /></Field>
          <Field label="Phone *"><input value={form.phone} onChange={set('phone')} /></Field>
          <Field label="Gender"><select value={form.gender} onChange={set('gender')}>{GENDERS.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select></Field>
          <Field label="Date of birth"><input type="date" value={form.dateOfBirth} onChange={set('dateOfBirth')} /></Field>
          <Field label="Department">
            <select value={form.departmentId} onChange={set('departmentId')}>
              <option value="">None</option>
              {(departments.data || []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
          <Field label="Joining date *"><input type="date" value={form.joiningDate} onChange={set('joiningDate')} /></Field>
          <Field label="Qualification"><input value={form.qualification} onChange={set('qualification')} /></Field>
          <Field label="Experience (years)"><input type="number" min="0" max="70" value={form.experienceYears} onChange={set('experienceYears')} /></Field>

          {isDoctor ? (
            <>
              <Field label="Specialization *"><input value={form.specialization} onChange={set('specialization')} /></Field>
              <Field label="Medical registration no. *"><input value={form.medicalRegistrationNumber} onChange={set('medicalRegistrationNumber')} /></Field>
              <Field label="Registration council"><input value={form.registrationCouncil} onChange={set('registrationCouncil')} /></Field>
              <Field label="OPD room"><input value={form.opdRoom} onChange={set('opdRoom')} /></Field>
              <Field label="Consultation fee"><input type="number" min="0" step="0.01" value={form.consultationFee} onChange={set('consultationFee')} /></Field>
              <Field label="Profile / bio" wide><textarea value={form.bio} onChange={set('bio')} /></Field>
            </>
          ) : (
            <>
              <Field label="Nursing qualification"><input value={form.nursingQualification} onChange={set('nursingQualification')} /></Field>
              <Field label="Nursing registration no."><input value={form.nursingRegistrationNumber} onChange={set('nursingRegistrationNumber')} /></Field>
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
          <Field label="Address" wide><textarea value={form.address} onChange={set('address')} /></Field>
        </div>

        <p className="hms-muted">Registering creates the staff record only. A login account is not created.</p>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Register'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function Staff({ type }) {
  const { can } = useAuth();
  const isDoctor = type === 'DOCTOR';
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(null);
  const [schedule, setSchedule] = useState(null);
  const [registering, setRegistering] = useState(false);
  const query = useDebounced(search);

  const list = useAsync(() => api('/staff/directory', { params: { type, search: query } }).then(res => res.data), [type, query]);
  const rows = list.data || [];
  const showContact = rows.some(row => row.email !== undefined);

  return (
    <>
      <PageHeader
        title={isDoctor ? 'Doctors' : 'Nurses'}
        subtitle={isDoctor ? 'Doctor profiles, specializations and weekly availability' : 'Nurse profiles and shifts'}
        actions={can('staff:create') && <button type="button" className="hms-btn primary" onClick={() => setRegistering(true)}>+ Register {isDoctor ? 'doctor' : 'nurse'}</button>}
      />

      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <SearchBox value={search} onChange={setSearch} placeholder={isDoctor ? 'Search by name, code or specialization' : 'Search by name or code'} />
          </div>
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState
            title={query ? 'No staff match your search' : `No ${isDoctor ? 'doctors' : 'nurses'} registered yet`}
            hint={can('staff:create') && !query ? 'Use the Register button to add the first one.' : undefined}
          />
        ) : (
          <div className="hms-table-wrap">
            <table className="hms-table">
              <thead>
                <tr>
                  <th>ID</th><th>Name</th><th>Department</th><th>{isDoctor ? 'Specialization' : 'Qualification'}</th><th>Experience</th>
                  {isDoctor && <th className="num">Fee</th>}
                  {showContact && <th>Contact</th>}
                  <th>Status</th><th />
                </tr>
              </thead>
              <tbody>
                {rows.map(member => (
                  <tr key={member.id}>
                    <td>{member.employeeCode}</td>
                    <td><button type="button" className="hms-link" onClick={() => setSelected(member)}>{isDoctor ? 'Dr. ' : ''}{fullName(member)}</button></td>
                    <td>{member.department?.name || '—'}</td>
                    <td>{isDoctor ? member.doctor?.specialization : member.nurse?.nursingQualification || member.qualification || '—'}</td>
                    <td>{(member.doctor || member.nurse)?.experienceYears ?? 0} yrs</td>
                    {isDoctor && <td className="num">{formatMoney(member.doctor?.consultationFee)}</td>}
                    {showContact && <td>{member.phone || '—'}<br /><small className="hms-muted">{member.email}</small></td>}
                    <td><Badge value={member.status} /></td>
                    <td className="actions"><button type="button" className="hms-btn small ghost" onClick={() => setSelected(member)}>Profile</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hms-count">{rows.length} {isDoctor ? 'doctor' : 'nurse'}{rows.length === 1 ? '' : 's'}</p>
      </Panel>

      {selected && !schedule && (
        <ProfileModal member={selected} onClose={() => setSelected(null)} canEditSchedule={can('staff:update')} onEditSchedule={() => setSchedule(selected)} />
      )}
      {schedule && <ScheduleModal doctor={schedule} onClose={() => setSchedule(null)} onSaved={() => { setSchedule(null); setSelected(null); list.reload(); }} />}
      {registering && <RegisterModal type={type} onClose={() => setRegistering(false)} onSaved={() => { setRegistering(false); list.reload(); }} />}
    </>
  );
}
