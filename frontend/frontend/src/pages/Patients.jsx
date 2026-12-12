import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, useFeedback } from '../components/ui';
import { AppointmentFormModal, AppointmentsPanel, DURATIONS, TYPES, availabilityText, buildAppointmentPrescription, defaultStart, endFrom } from './Appointments';
import { PrescriptionSheet } from '../components/RecordSheets';
import { GMAIL_PATTERN, NAME_PATTERN, PHONE_10_PATTERN, onlyNameChars, onlyTenDigits } from '../utils/validation';

const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'];
const BLOOD_GROUPS = ['UNKNOWN', 'A_POS', 'A_NEG', 'B_POS', 'B_NEG', 'AB_POS', 'AB_NEG', 'O_POS', 'O_NEG'];

export const bloodLabel = value => String(value || 'UNKNOWN').replace('_POS', '+').replace('_NEG', '−').replace('UNKNOWN', 'Unknown');

const EMPTY = {
  firstName: '', lastName: '', dateOfBirth: '', gender: 'UNDISCLOSED', bloodGroup: 'UNKNOWN',
  phone: '', email: '', address: '', emergencyContactName: '', emergencyContactPhone: '', allergies: ''
};

function validate(form, { bookAppointment, appt }) {
  const errors = {};
  const today = new Date().toISOString().slice(0, 10);
  const firstName = form.firstName.trim();
  const lastName = form.lastName.trim();
  const emergencyName = form.emergencyContactName.trim();
  const phone = form.phone.trim();
  const emergencyPhone = form.emergencyContactPhone.trim();
  const email = form.email.trim();

  if (!firstName) errors.firstName = 'First name is required.';
  else if (!NAME_PATTERN.test(firstName)) errors.firstName = 'Only letters (A-Z) and spaces are allowed.';

  if (!lastName) errors.lastName = 'Last name is required.';
  else if (!NAME_PATTERN.test(lastName)) errors.lastName = 'Only letters (A-Z) and spaces are allowed.';

  if (form.dateOfBirth && (form.dateOfBirth > today || form.dateOfBirth < '1900-01-01')) errors.dateOfBirth = 'Enter a real date of birth, not in the future.';

  if (phone && !PHONE_10_PATTERN.test(phone)) errors.phone = 'Phone number must be exactly 10 digits.';

  if (emergencyName && !NAME_PATTERN.test(emergencyName)) errors.emergencyContactName = 'Only letters (A-Z) and spaces are allowed.';
  if (emergencyPhone && !PHONE_10_PATTERN.test(emergencyPhone)) errors.emergencyContactPhone = 'Phone number must be exactly 10 digits.';

  if (email && !GMAIL_PATTERN.test(email)) errors.email = 'Email must end with @gmail.com.';

  if (bookAppointment) {
    if (!appt.doctorId) errors.doctorId = 'Select a doctor for the appointment.';
    if (!appt.start || new Date(appt.start) <= new Date()) errors.start = 'Choose a start time in the future.';
  }

  return errors;
}

export function PatientFormModal({ patient, onClose, onSaved }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const isNew = !patient;
  const canBook = isNew && can('appointments:book');

  const [form, setForm] = useState(() => (patient
    ? Object.fromEntries(Object.keys(EMPTY).map(key => [key, key === 'dateOfBirth' ? (patient.dateOfBirth || '').slice(0, 10) : patient[key] || EMPTY[key]]))
    : EMPTY));
  const [bookAppointment, setBookAppointment] = useState(canBook);
  const [appt, setAppt] = useState(() => ({
    doctorId: '',
    type: 'CONSULTATION',
    start: defaultStart(),
    minutes: 30,
    reason: ''
  }));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState('');

  const doctors = useAsync(
    () => (canBook ? api('/appointments/doctors').then(res => res.data || res.doctors || []) : Promise.resolve([])),
    [canBook]
  );
  const selectedDoctor = (doctors.data || []).find(item => item.employeeId === appt.doctorId);

  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));
  const setName = key => event => setForm(previous => ({ ...previous, [key]: onlyNameChars(event.target.value) }));
  const setDigits = key => event => setForm(previous => ({ ...previous, [key]: onlyTenDigits(event.target.value) }));

  async function submit(event) {
    event.preventDefault();

    const found = validate(form, { bookAppointment: canBook && bookAppointment, appt });

    setErrors(found);
    setServerError('');

    if (Object.keys(found).length) return;

    setBusy(true);

    try {
      const body = Object.fromEntries(Object.entries(form).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]));

      if (canBook && bookAppointment) {
        body.appointment = {
          doctorId: appt.doctorId,
          departmentId: selectedDoctor?.employee?.departmentId || undefined,
          type: appt.type,
          scheduledStart: new Date(appt.start).toISOString(),
          scheduledEnd: endFrom(appt.start, appt.minutes),
          reason: appt.reason.trim() || undefined
        };
      }

      const res = patient
        ? await api(`/patients/${patient.id}`, { method: 'PATCH', body })
        : await api('/patients', { method: 'POST', body });

      toast.success(res.message || 'Patient saved.');
      onSaved(res.patient, res.appointment || null);
    } catch (err) {
      setServerError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={patient ? 'Edit patient' : 'Register patient'} onClose={onClose} size={canBook ? 'large' : undefined}>
      <form onSubmit={submit} noValidate>
        {serverError && <div className="hms-error" role="alert">{serverError}</div>}

        <div className="hms-form-grid">
          <Field label="First name *" error={errors.firstName}>
            <input value={form.firstName} onChange={setName('firstName')} maxLength={80} placeholder="Letters only" />
          </Field>
          <Field label="Last name *" error={errors.lastName}>
            <input value={form.lastName} onChange={setName('lastName')} maxLength={80} placeholder="Letters only" />
          </Field>
          <Field label="Date of birth" error={errors.dateOfBirth}>
            <input type="date" value={form.dateOfBirth} max={new Date().toISOString().slice(0, 10)} onChange={set('dateOfBirth')} />
          </Field>
          <Field label="Gender">
            <select value={form.gender} onChange={set('gender')}>{GENDERS.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select>
          </Field>
          <Field label="Blood group">
            <select value={form.bloodGroup} onChange={set('bloodGroup')}>{BLOOD_GROUPS.map(item => <option key={item} value={item}>{bloodLabel(item)}</option>)}</select>
          </Field>
          <Field label="Phone" error={errors.phone}>
            <input value={form.phone} onChange={setDigits('phone')} maxLength={10} inputMode="numeric" placeholder="10-digit mobile number" />
          </Field>
          <Field label="Email" error={errors.email}>
            <input type="email" value={form.email} onChange={set('email')} placeholder="name@gmail.com" />
          </Field>
          <Field label="Emergency contact name" error={errors.emergencyContactName}>
            <input value={form.emergencyContactName} onChange={setName('emergencyContactName')} maxLength={120} placeholder="Letters only" />
          </Field>
          <Field label="Emergency contact phone" error={errors.emergencyContactPhone}>
            <input value={form.emergencyContactPhone} onChange={setDigits('emergencyContactPhone')} maxLength={10} inputMode="numeric" placeholder="10-digit mobile number" />
          </Field>
          <Field label="Address" wide><textarea value={form.address} onChange={set('address')} /></Field>
          <Field label="Known allergies" wide><textarea value={form.allergies} onChange={set('allergies')} /></Field>

          {canBook && (
            <div className="wide" style={{ borderTop: '1px solid var(--border)', paddingTop: 14, marginTop: 4 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, marginBottom: bookAppointment ? 12 : 0, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={bookAppointment}
                  onChange={event => setBookAppointment(event.target.checked)}
                />
                Book an appointment during registration
              </label>

              {bookAppointment && (
                <div className="hms-form-grid">
                  <ErrorBanner error={doctors.error} onRetry={doctors.reload} />
                  <Field
                    label="Doctor *"
                    wide
                    error={errors.doctorId}
                    hint={selectedDoctor ? availabilityText(selectedDoctor, appt.start) : undefined}
                  >
                    <select value={appt.doctorId} onChange={event => setAppt(prev => ({ ...prev, doctorId: event.target.value }))}>
                      <option value="">{doctors.loading ? 'Loading doctors…' : 'Select a doctor'}</option>
                      {(doctors.data || []).map(item => (
                        <option key={item.employeeId} value={item.employeeId}>
                          Dr. {fullName(item.employee)} — {item.specialization}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Appointment start *" error={errors.start}>
                    <input type="datetime-local" value={appt.start} onChange={event => setAppt(prev => ({ ...prev, start: event.target.value }))} />
                  </Field>
                  <Field label="Duration">
                    <select value={appt.minutes} onChange={event => setAppt(prev => ({ ...prev, minutes: Number(event.target.value) }))}>
                      {DURATIONS.map(item => <option key={item} value={item}>{item} minutes</option>)}
                    </select>
                  </Field>
                  <Field label="Type">
                    <select value={appt.type} onChange={event => setAppt(prev => ({ ...prev, type: event.target.value }))}>
                      {TYPES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
                    </select>
                  </Field>
                  <Field label="Reason for visit" wide>
                    <textarea value={appt.reason} onChange={event => setAppt(prev => ({ ...prev, reason: event.target.value }))} maxLength={500} placeholder="Symptoms or visit reason" />
                  </Field>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>
            {busy ? 'Saving…' : patient ? 'Save changes' : bookAppointment ? 'Register & Book Appointment' : 'Register patient'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default function Patients({ navigate, initialSection = 'patients' }) {
  const { can } = useAuth();
  const { toast, confirm } = useFeedback();
  const canAppointments = can('appointments:read');
  const [section, setSection] = useState(initialSection === 'appointments' && canAppointments ? 'appointments' : 'patients');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState('ALL');
  const [editing, setEditing] = useState(undefined); // undefined: closed, null: new, object: edit
  const [bookingFor, setBookingFor] = useState(null); // existing patient or 'pick'
  const [apptVersion, setApptVersion] = useState(0);
  const [printRx, setPrintRx] = useState(null);
  const query = useDebounced(search);

  const list = useAsync(() => api('/patients', { params: { page, limit: 15, search: query, filter } }), [page, query, filter]);
  const patients = list.data?.patients || [];

  async function archive(patient) {
    const ok = await confirm({
      title: 'Archive patient',
      message: `Archive ${fullName(patient)} (${patient.uhid})? The record is kept but hidden from the active list.`,
      confirmLabel: 'Archive',
      danger: true
    });

    if (!ok) return;

    try {
      const res = await api(`/patients/${patient.id}/archive`, { method: 'PATCH' });

      toast.success(res.message || 'Patient archived.');
      list.reload();
    } catch (err) {
      toast.error(err);
    }
  }

  return (
    <>
      <PageHeader
        title="Patients"
        subtitle="Register patients, manage records, and schedule appointments"
        actions={(
          <>
            {can('appointments:book') && (
              <button
                type="button"
                className="hms-btn ghost"
                onClick={() => setBookingFor('pick')}
              >
                + Book appointment
              </button>
            )}
            {can('patients:create') && (
              <button type="button" className="hms-btn primary" onClick={() => setEditing(null)}>
                + Register patient
              </button>
            )}
          </>
        )}
      />

      {canAppointments && (
        <div className="hms-tabs" role="tablist" aria-label="Patient workspace sections">
          <button
            type="button"
            role="tab"
            aria-selected={section === 'patients'}
            className={section === 'patients' ? 'active' : ''}
            onClick={() => setSection('patients')}
          >
            Patient Directory
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === 'appointments'}
            className={section === 'appointments' ? 'active' : ''}
            onClick={() => setSection('appointments')}
          >
            Appointments
          </button>
        </div>
      )}

      {section === 'appointments' && canAppointments ? (
        <AppointmentsPanel
          key={apptVersion}
          externalBooking={bookingFor === 'pick'}
          onExternalBookingClose={() => setBookingFor(null)}
        />
      ) : (
        <Panel flush>
          <div className="hms-panel-body">
            <div className="hms-toolbar">
              <div className="hms-tabs" role="tablist" aria-label="Patient filter">
                {[['ALL', 'All'], ['RETURNING', 'Existing / Returning'], ['ADMITTED', 'Admitted'], ['OUTPATIENT', 'Outpatients']].map(([value, label]) => (
                  <button key={value} type="button" role="tab" aria-selected={filter === value} className={filter === value ? 'active' : ''} onClick={() => { setFilter(value); setPage(1); }}>{label}</button>
                ))}
              </div>
              <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search by name, UHID or phone" />
            </div>
            <ErrorBanner error={list.error} onRetry={list.reload} />
          </div>

          {list.loading && !list.data ? <Spinner /> : patients.length === 0 && !list.error ? (
            <EmptyState
              title={query || filter !== 'ALL' ? 'No patients match your filter' : 'No patients yet'}
              hint={query || filter !== 'ALL' ? 'Try another search term or switch the filter tab.' : 'Register the first patient to get started.'}
              action={!query && filter === 'ALL' && can('patients:create') && <button type="button" className="hms-btn primary" onClick={() => setEditing(null)}>Register patient</button>}
            />
          ) : (
            <div className="hms-table-wrap">
              <table className="hms-table">
                <thead><tr><th>Patient ID (UHID)</th><th>Name</th><th>Gender</th><th>Date of birth</th><th>Blood group</th><th>Phone</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {patients.map(patient => (
                    <tr key={patient.id}>
                      <td>{patient.uhid}</td>
                      <td><button type="button" className="hms-link" onClick={() => navigate(`patients/${patient.id}`)}>{fullName(patient)}</button></td>
                      <td>{titleCase(patient.gender)}</td>
                      <td>{formatDate(patient.dateOfBirth)}</td>
                      <td>{bloodLabel(patient.bloodGroup)}</td>
                      <td>{patient.phone || '—'}</td>
                      <td><Badge value={patient.status} /></td>
                      <td className="actions">
                        {can('appointments:book') && (
                          <>
                            <button type="button" className="hms-btn small ghost" onClick={() => setBookingFor(patient)}>Book appointment</button>{' '}
                          </>
                        )}
                        <button type="button" className="hms-btn small ghost" onClick={() => navigate(`patients/${patient.id}`)}>View</button>{' '}
                        {can('patients:update') && <button type="button" className="hms-btn small ghost" onClick={() => setEditing(patient)}>Edit</button>}{' '}
                        {can('patients:archive') && <button type="button" className="hms-btn small danger-ghost" onClick={() => archive(patient)}>Archive</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <Pagination pagination={list.data?.pagination} onPage={setPage} />
        </Panel>
      )}

      {editing !== undefined && (
        <PatientFormModal
          patient={editing}
          onClose={() => setEditing(undefined)}
          onSaved={(_, createdAppt) => {
            setEditing(undefined);
            setApptVersion(v => v + 1);
            list.reload();
            if (createdAppt?.id) setPrintRx(buildAppointmentPrescription(createdAppt));
          }}
        />
      )}

      {bookingFor && (section !== 'appointments' || bookingFor !== 'pick') && (
        <AppointmentFormModal
          patient={bookingFor === 'pick' ? undefined : bookingFor}
          onClose={() => setBookingFor(null)}
          onSaved={createdAppt => {
            setBookingFor(null);
            setApptVersion(v => v + 1);
            list.reload();
            if (createdAppt?.id) setPrintRx(buildAppointmentPrescription(createdAppt));
          }}
        />
      )}

      {printRx && <PrescriptionSheet prescription={printRx} onClose={() => setPrintRx(null)} />}
    </>
  );
}
