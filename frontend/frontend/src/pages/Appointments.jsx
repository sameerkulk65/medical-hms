import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDateTime, fullName, titleCase, toLocalInput } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, useFeedback } from '../components/ui';
import PatientPicker from '../components/PatientPicker';
import { PrescriptionSheet } from '../components/RecordSheets';
import { usePrintedDocs } from '../utils/printedDocs';

export function buildAppointmentPrescription(payload) {
  const appt = payload?.appointment || payload;
  const rx = payload?.prescription || null;
  const docEmployee = appt?.doctor?.employee;
  const doctorName = rx?.doctorName || (docEmployee ? `Dr. ${docEmployee.firstName} ${docEmployee.lastName}` : 'Consulting Physician');

  return {
    id: rx?.id || null,
    appointmentId: appt.id,
    appointmentNumber: appt.appointmentNumber,
    prescriptionNumber: rx?.prescriptionNumber || null,
    issuedAt: rx?.issuedAt || appt.scheduledStart,
    scheduledStart: appt.scheduledStart,
    status: rx?.status || 'ACTIVE',
    patient: appt.patient,
    doctorName,
    doctorSpecialization: appt?.doctor?.specialization || null,
    doctorRegNo: rx?.doctorRegNo || appt?.doctor?.medicalRegistrationNumber || null,
    chiefComplaints: appt.reason || null,
    diagnosis: rx?.diagnosis || null,
    notes: rx?.notes || null,
    followUpDate: rx?.followUpDate || null,
    vitals: payload?.vitals || null,
    items: rx?.items || []
  };
}

export const TYPES = ['CONSULTATION', 'FOLLOW_UP', 'PROCEDURE', 'TELECONSULTATION'];
const STATUSES = ['SCHEDULED', 'CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'RESCHEDULED'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const DURATIONS = [15, 20, 30, 45, 60];

// Next status choices for a booking, as the backend allows them.
const NEXT = {
  SCHEDULED: [['CHECKED_IN', 'Check in'], ['NO_SHOW', 'No-show']],
  CHECKED_IN: [['IN_CONSULTATION', 'Start consult']],
  IN_CONSULTATION: [['COMPLETED', 'Complete']]
};

export function defaultStart() {
  const date = new Date(Date.now() + 60 * 60 * 1000);

  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0);

  return toLocalInput(date);
}

export const endFrom = (start, minutes) => new Date(new Date(start).getTime() + minutes * 60000).toISOString();

export function availabilityText(doctor, start) {
  const schedules = doctor?.schedules || [];

  if (!schedules.length) return 'No weekly availability has been set for this doctor.';

  const day = new Date(start).getDay();
  const today = schedules.filter(item => item.dayOfWeek === day);
  const week = [...schedules].sort((a, b) => a.dayOfWeek - b.dayOfWeek).map(item => `${DAYS[item.dayOfWeek]} ${item.startTime}–${item.endTime}`).join(', ');

  return today.length
    ? `Available on ${DAYS[day]}: ${today.map(item => `${item.startTime}–${item.endTime}`).join(', ')}. Weekly: ${week}`
    : `Not normally available on ${DAYS[day]}. Weekly: ${week}`;
}

export function AppointmentFormModal({ patient: presetPatient, onClose, onSaved }) {
  const { toast } = useFeedback();
  const doctors = useAsync(() => api('/appointments/doctors').then(res => res.data || res.doctors || []), []);
  const [patient, setPatient] = useState(presetPatient || null);
  const [doctorId, setDoctorId] = useState('');
  const [type, setType] = useState('CONSULTATION');
  const [start, setStart] = useState(defaultStart);
  const [minutes, setMinutes] = useState(30);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const doctor = (doctors.data || []).find(item => item.employeeId === doctorId);

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!patient) return setError('Select a patient.');
    if (!doctorId) return setError('Select a doctor.');
    if (!start || new Date(start) <= new Date()) return setError('Choose a start time in the future.');

    setBusy(true);

    try {
      const res = await api('/appointments', {
        method: 'POST',
        body: {
          patientId: patient.id,
          doctorId,
          departmentId: doctor?.employee?.departmentId || undefined,
          type,
          scheduledStart: new Date(start).toISOString(),
          scheduledEnd: endFrom(start, minutes),
          reason: reason.trim() || undefined
        }
      });

      toast.success(res.message || 'Appointment booked.');
      onSaved(res.data || res.appointment);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Book appointment" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <ErrorBanner error={doctors.error} onRetry={doctors.reload} />

        <div className="hms-form-grid">
          <Field label="Patient *" wide><PatientPicker value={patient} onSelect={setPatient} disabled={Boolean(presetPatient)} /></Field>

          <Field label="Doctor *" wide hint={doctor ? availabilityText(doctor, start) : undefined}>
            <select value={doctorId} onChange={event => setDoctorId(event.target.value)}>
              <option value="">{doctors.loading ? 'Loading doctors…' : 'Select a doctor'}</option>
              {(doctors.data || []).map(item => (
                <option key={item.employeeId} value={item.employeeId}>
                  Dr. {fullName(item.employee)} — {item.specialization}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Start *"><input type="datetime-local" value={start} onChange={event => setStart(event.target.value)} /></Field>
          <Field label="Duration">
            <select value={minutes} onChange={event => setMinutes(Number(event.target.value))}>
              {DURATIONS.map(item => <option key={item} value={item}>{item} minutes</option>)}
            </select>
          </Field>
          <Field label="Type">
            <select value={type} onChange={event => setType(event.target.value)}>
              {TYPES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
            </select>
          </Field>
          <Field label="Reason for visit" wide><textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={500} /></Field>
        </div>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Booking…' : 'Book appointment'}</button>
        </div>
      </form>
    </Modal>
  );
}

function RescheduleModal({ appointment, onClose, onSaved }) {
  const { toast } = useFeedback();
  const [start, setStart] = useState(defaultStart);
  const [minutes, setMinutes] = useState(30);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!start || Number.isNaN(new Date(start).getTime()) || new Date(start) <= new Date()) {
      return setError('Choose a valid start time in the future.');
    }

    setBusy(true);

    try {
      const res = await api(`/appointments/${appointment.id}/reschedule`, {
        method: 'PATCH',
        body: { scheduledStart: new Date(start).toISOString(), scheduledEnd: endFrom(start, minutes), reason: reason.trim() || undefined }
      });

      toast.success(res.message || 'Appointment rescheduled.');
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Reschedule ${appointment.appointmentNumber}`} onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <p className="hms-muted">{fullName(appointment.patient)} with Dr. {fullName(appointment.doctor?.employee)}, currently {formatDateTime(appointment.scheduledStart)}.</p>
        <div className="hms-form-grid">
          <Field label="New start *"><input type="datetime-local" value={start} onChange={event => setStart(event.target.value)} /></Field>
          <Field label="Duration">
            <select value={minutes} onChange={event => setMinutes(Number(event.target.value))}>
              {DURATIONS.map(item => <option key={item} value={item}>{item} minutes</option>)}
            </select>
          </Field>
          <Field label="Reason" wide><textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={500} /></Field>
        </div>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Back</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Reschedule'}</button>
        </div>
      </form>
    </Modal>
  );
}

function CancelModal({ appointment, onClose, onSaved }) {
  const { toast } = useFeedback();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (reason.trim().length < 3) return setError('Give a reason (at least 3 characters).');

    setBusy(true);

    try {
      const res = await api(`/appointments/${appointment.id}/cancel`, { method: 'PATCH', body: { cancelReason: reason.trim() } });

      toast.success(res.message || 'Appointment cancelled.');
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Cancel ${appointment.appointmentNumber}`} onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <p className="hms-muted">{fullName(appointment.patient)}, {formatDateTime(appointment.scheduledStart)}</p>
        <Field label="Reason for cancelling *"><textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={500} /></Field>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Keep appointment</button>
          <button type="submit" className="hms-btn danger" disabled={busy}>{busy ? 'Cancelling…' : 'Cancel appointment'}</button>
        </div>
      </form>
    </Modal>
  );
}

// Reusable table, also shown on the patient profile.
export function AppointmentTable({ rows, onChanged, compact }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const [dialog, setDialog] = useState(null);
  const [printData, setPrintData] = useState(null);
  const [loadingRx, setLoadingRx] = useState(null);
  const { isPrinted } = usePrintedDocs(rows.map(item => `appointment-rx:${item.id}`));

  async function setStatus(item, status) {
    try {
      const res = await api(`/appointments/${item.id}/status`, { method: 'PATCH', body: { status } });

      toast.success(res.message || 'Status updated.');
      onChanged();
    } catch (err) {
      toast.error(err);
    }
  }

  async function openPrescription(item) {
    setLoadingRx(item.id);

    try {
      const res = await api(`/appointments/${item.id}/prescription-sheet`);
      setPrintData(buildAppointmentPrescription(res.data));
    } catch (err) {
      toast.error(err);
    } finally {
      setLoadingRx(null);
    }
  }

  const closed = ['COMPLETED', 'CANCELLED', 'NO_SHOW', 'RESCHEDULED'];

  return (
    <>
      <div className="hms-table-wrap">
        <table className="hms-table">
          <thead>
            <tr><th>Appointment</th><th>Appointment Date</th>{!compact && <th>Patient</th>}<th>Doctor</th><th>Type</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {rows.map(item => {
              const rxPrinted = isPrinted(`appointment-rx:${item.id}`);

              return (
                <tr key={item.id}>
                  <td>{item.appointmentNumber}</td>
                  <td>{formatDateTime(item.scheduledStart)}</td>
                  {!compact && <td>{fullName(item.patient)}</td>}
                  <td>Dr. {fullName(item.doctor?.employee)}</td>
                  <td>{titleCase(item.type)}</td>
                  <td><Badge value={item.status} /></td>
                  <td className="actions">
                    {item.status !== 'CANCELLED' && (
                      <>
                        <button
                          type="button"
                          className="hms-btn small ghost"
                          disabled={loadingRx === item.id}
                          onClick={() => openPrescription(item)}
                        >
                          {loadingRx === item.id ? 'Loading…' : rxPrinted ? 'Print prescription (Printed)' : 'Print prescription'}
                        </button>{' '}
                      </>
                    )}
                    {can('appointments:update_status') && (NEXT[item.status] || []).map(([status, label]) => (
                      <button key={status} type="button" className="hms-btn small ghost" onClick={() => setStatus(item, status)}>{label}</button>
                    ))}{' '}
                    {can('appointments:change') && !closed.includes(item.status) && (
                      <>
                        <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'reschedule', item })}>Reschedule</button>{' '}
                        <button type="button" className="hms-btn small danger-ghost" onClick={() => setDialog({ kind: 'cancel', item })}>Cancel</button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {dialog?.kind === 'reschedule' && <RescheduleModal appointment={dialog.item} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); onChanged(); }} />}
      {dialog?.kind === 'cancel' && <CancelModal appointment={dialog.item} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); onChanged(); }} />}
      {printData && <PrescriptionSheet prescription={printData} onClose={() => setPrintData(null)} />}
    </>
  );
}

export function AppointmentsPanel({ externalBooking, onExternalBookingClose }) {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [booking, setBooking] = useState(false);
  const [printRx, setPrintRx] = useState(null);
  const query = useDebounced(search);

  const badRange = Boolean(from && to && from > to);
  const list = useAsync(
    () => (badRange ? Promise.resolve({ data: [], pagination: null }) : api('/appointments', {
      params: {
        page, limit: 12, search: query, status,
        from: from ? new Date(`${from}T00:00:00`).toISOString() : '',
        to: to ? new Date(`${to}T23:59:59`).toISOString() : ''
      }
    })),
    [page, query, status, from, to, badRange]
  );

  const rows = list.data?.data || [];
  const filtered = Boolean(query || status || from || to);
  const showBooking = booking || Boolean(externalBooking);

  return (
    <>
      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search by patient or appointment number" />
            <select className="hms-input" style={{ width: 'auto' }} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} aria-label="Filter by status">
              <option value="">All statuses</option>
              {STATUSES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
            </select>
            <input type="date" className="hms-input" style={{ width: 'auto' }} value={from} max={to || undefined} onChange={event => { setFrom(event.target.value); setPage(1); }} aria-label="From date" />
            <input type="date" className="hms-input" style={{ width: 'auto' }} value={to} min={from || undefined} onChange={event => { setTo(event.target.value); setPage(1); }} aria-label="To date" />
            {filtered && <button type="button" className="hms-btn small ghost" onClick={() => { setSearch(''); setStatus(''); setFrom(''); setTo(''); setPage(1); }}>Clear filters</button>}
          </div>
          {badRange && <div className="hms-error" role="alert">End date must not be before the start date.</div>}
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState
            title={filtered ? 'No appointments match these filters' : 'No appointments yet'}
            hint={filtered ? 'Clear the filters to see everything.' : 'Booked appointments will appear here.'}
            action={!filtered && can('appointments:book') && <button type="button" className="hms-btn primary" onClick={() => setBooking(true)}>Book the first appointment</button>}
          />
        ) : (
          <AppointmentTable rows={rows} onChanged={list.reload} />
        )}

        <Pagination pagination={list.data?.pagination} onPage={setPage} />
      </Panel>

      {showBooking && (
        <AppointmentFormModal
          onClose={() => {
            setBooking(false);
            if (onExternalBookingClose) onExternalBookingClose();
          }}
          onSaved={created => {
            setBooking(false);
            if (onExternalBookingClose) onExternalBookingClose();
            list.reload();
            if (created?.id) setPrintRx(buildAppointmentPrescription(created));
          }}
        />
      )}
      {printRx && <PrescriptionSheet prescription={printRx} onClose={() => setPrintRx(null)} />}
    </>
  );
}

export default function Appointments() {
  const { can } = useAuth();
  const [booking, setBooking] = useState(false);

  return (
    <>
      <PageHeader
        title="Appointments"
        subtitle="Book, reschedule, cancel and track appointments"
        actions={can('appointments:book') && <button type="button" className="hms-btn primary" onClick={() => setBooking(true)}>+ Book appointment</button>}
      />

      <AppointmentsPanel externalBooking={booking} onExternalBookingClose={() => setBooking(false)} />
    </>
  );
}
