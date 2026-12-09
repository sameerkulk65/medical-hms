import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, useFeedback } from '../components/ui';

const GENDERS = ['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'];
const BLOOD_GROUPS = ['UNKNOWN', 'A_POS', 'A_NEG', 'B_POS', 'B_NEG', 'AB_POS', 'AB_NEG', 'O_POS', 'O_NEG'];
const PHONE = /^\+?[0-9][0-9\s\-()]{5,19}$/;

export const bloodLabel = value => String(value || 'UNKNOWN').replace('_POS', '+').replace('_NEG', '−').replace('UNKNOWN', 'Unknown');

const EMPTY = {
  firstName: '', lastName: '', dateOfBirth: '', gender: 'UNDISCLOSED', bloodGroup: 'UNKNOWN',
  phone: '', email: '', address: '', emergencyContactName: '', emergencyContactPhone: '', allergies: ''
};

function validate(form) {
  const errors = {};
  const today = new Date().toISOString().slice(0, 10);

  if (!form.firstName.trim()) errors.firstName = 'First name is required';
  if (!form.lastName.trim()) errors.lastName = 'Last name is required';
  if (form.dateOfBirth && (form.dateOfBirth > today || form.dateOfBirth < '1900-01-01')) errors.dateOfBirth = 'Enter a real date of birth, not in the future';
  if (form.phone && !PHONE.test(form.phone.trim())) errors.phone = 'Enter a valid phone number';
  if (form.emergencyContactPhone && !PHONE.test(form.emergencyContactPhone.trim())) errors.emergencyContactPhone = 'Enter a valid phone number';
  if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) errors.email = 'Enter a valid email address';

  return errors;
}

export function PatientFormModal({ patient, onClose, onSaved }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState(() => (patient
    ? Object.fromEntries(Object.keys(EMPTY).map(key => [key, key === 'dateOfBirth' ? (patient.dateOfBirth || '').slice(0, 10) : patient[key] || EMPTY[key]]))
    : EMPTY));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState('');

  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();

    const found = validate(form);

    setErrors(found);
    setServerError('');

    if (Object.keys(found).length) return;

    setBusy(true);

    try {
      const body = Object.fromEntries(Object.entries(form).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]));
      const res = patient
        ? await api(`/patients/${patient.id}`, { method: 'PATCH', body })
        : await api('/patients', { method: 'POST', body });

      toast.success(res.message || 'Patient saved.');
      onSaved(res.patient);
    } catch (err) {
      setServerError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={patient ? 'Edit patient' : 'Register patient'} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        {serverError && <div className="hms-error" role="alert">{serverError}</div>}

        <div className="hms-form-grid">
          <Field label="First name *" error={errors.firstName}><input value={form.firstName} onChange={set('firstName')} maxLength={80} /></Field>
          <Field label="Last name *" error={errors.lastName}><input value={form.lastName} onChange={set('lastName')} maxLength={80} /></Field>
          <Field label="Date of birth" error={errors.dateOfBirth}><input type="date" value={form.dateOfBirth} max={new Date().toISOString().slice(0, 10)} onChange={set('dateOfBirth')} /></Field>
          <Field label="Gender"><select value={form.gender} onChange={set('gender')}>{GENDERS.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select></Field>
          <Field label="Blood group"><select value={form.bloodGroup} onChange={set('bloodGroup')}>{BLOOD_GROUPS.map(item => <option key={item} value={item}>{bloodLabel(item)}</option>)}</select></Field>
          <Field label="Phone" error={errors.phone}><input value={form.phone} onChange={set('phone')} placeholder="+91 98765 43210" /></Field>
          <Field label="Email" error={errors.email}><input type="email" value={form.email} onChange={set('email')} /></Field>
          <Field label="Emergency contact name"><input value={form.emergencyContactName} onChange={set('emergencyContactName')} /></Field>
          <Field label="Emergency contact phone" error={errors.emergencyContactPhone}><input value={form.emergencyContactPhone} onChange={set('emergencyContactPhone')} /></Field>
          <Field label="Address" wide><textarea value={form.address} onChange={set('address')} /></Field>
          <Field label="Known allergies" wide><textarea value={form.allergies} onChange={set('allergies')} /></Field>
        </div>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : patient ? 'Save changes' : 'Register patient'}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function Patients({ navigate }) {
  const { can } = useAuth();
  const { toast, confirm } = useFeedback();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState('ALL');
  const [editing, setEditing] = useState(undefined); // undefined: closed, null: new, object: edit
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
        subtitle="Search, register and manage patient records"
        actions={can('patients:create') && <button type="button" className="hms-btn primary" onClick={() => setEditing(null)}>+ Register patient</button>}
      />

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
            title={query ? 'No patients match your search' : 'No patients yet'}
            hint={query ? 'Try a different name, UHID or phone number.' : 'Register the first patient to get started.'}
            action={!query && can('patients:create') && <button type="button" className="hms-btn primary" onClick={() => setEditing(null)}>Register patient</button>}
          />
        ) : (
          <div className="hms-table-wrap">
            <table className="hms-table">
              <thead><tr><th>UHID</th><th>Name</th><th>Gender</th><th>Born</th><th>Blood</th><th>Phone</th><th>Status</th><th /></tr></thead>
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

      {editing !== undefined && (
        <PatientFormModal
          patient={editing}
          onClose={() => setEditing(undefined)}
          onSaved={() => { setEditing(undefined); list.reload(); }}
        />
      )}
    </>
  );
}
