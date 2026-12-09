import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, formatDateTime, fullName, titleCase, toLocalInput } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, StatCard, Tabs, useFeedback } from '../components/ui';
import PatientPicker from '../components/PatientPicker';
import DocumentsPanel from '../components/DocumentsPanel';
import { CriticalSection } from '../components/CriticalPanel';

const SOURCES = ['OPD', 'EMERGENCY', 'REFERRAL', 'DIRECT'];
const CONDITIONS = ['RECOVERED', 'IMPROVED', 'UNCHANGED', 'REFERRED', 'LEFT_AGAINST_ADVICE'];
const WARD_TYPES = ['GENERAL', 'PRIVATE', 'ICU', 'EMERGENCY', 'MATERNITY', 'PEDIATRIC', 'ISOLATION', 'OPERATION_THEATRE'];
const statusLabel = status => ({ ADMITTED: 'Admitted', UNDER_TREATMENT: 'Under treatment', TRANSFERRED_OUT: 'Transferred', DISCHARGED: 'Discharged', LEFT_AGAINST_ADVICE: 'Left against advice', DECEASED: 'Deceased' }[status] || titleCase(status));
const bedLabel = bed => (bed ? `${bed.wardName} · ${bed.roomNumber ? `Room ${bed.roomNumber} · ` : ''}Bed ${bed.bedNumber}` : '—');

export function AdmissionBadge({ status }) {
  return <Badge value={status === 'UNDER_TREATMENT' ? 'IN_PROCESSING' : status === 'TRANSFERRED_OUT' ? 'RESCHEDULED' : status} label={statusLabel(status)} />;
}

function BedSelect({ value, onChange, wardId, beds }) {
  const options = (beds.data || []).filter(item => !wardId || item.wardId === wardId);

  return (
    <select value={value} onChange={event => onChange(event.target.value)}>
      <option value="">{beds.loading ? 'Loading beds…' : options.length ? 'Select a bed' : 'No free beds'}</option>
      {options.map(item => <option key={item.id} value={item.id}>{bedLabel(item)}</option>)}
    </select>
  );
}

export function AdmitModal({ patient: presetPatient, onClose, onSaved }) {
  const { toast } = useFeedback();
  const doctors = useAsync(() => api('/appointments/doctors').then(res => res.data || []), []);
  const departments = useAsync(() => api('/admissions/departments').then(res => res.data || []), []);
  const wards = useAsync(() => api('/admissions/wards').then(res => res.data || []), []);
  const beds = useAsync(() => api('/admissions/beds/available').then(res => res.data || []), []);

  const [patient, setPatient] = useState(presetPatient || null);
  const [form, setForm] = useState({ doctorId: '', departmentId: '', wardId: '', bedId: '', admittedAt: toLocalInput(new Date()), source: 'OPD', reason: '', diagnosisOnAdmission: '', notes: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!patient) return setError('Select a patient.');
    if (!form.doctorId) return setError('Select the admitting doctor.');
    if (!form.bedId) return setError('Select a bed.');
    if (!form.reason.trim()) return setError('Enter the reason for admission.');
    if (new Date(form.admittedAt) > new Date(Date.now() + 5 * 60000)) return setError('The admission time cannot be in the future.');

    setBusy(true);

    try {
      const res = await api('/admissions', {
        method: 'POST',
        body: {
          patientId: patient.id, doctorId: form.doctorId, departmentId: form.departmentId || undefined, wardId: form.wardId || undefined, bedId: form.bedId,
          admittedAt: new Date(form.admittedAt).toISOString(), source: form.source, reason: form.reason.trim(),
          diagnosisOnAdmission: form.diagnosisOnAdmission.trim(), notes: form.notes.trim()
        }
      });

      toast.success(res.message);
      onSaved(res.data);
    } catch (err) {
      setError(describeError(err));
      beds.reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Admit patient" onClose={onClose} size="large">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <ErrorBanner error={doctors.error || departments.error || wards.error || beds.error} onRetry={() => { doctors.reload(); departments.reload(); wards.reload(); beds.reload(); }} />

        <div className="hms-form-grid">
          <Field label="Patient *" wide><PatientPicker value={patient} onSelect={setPatient} disabled={Boolean(presetPatient)} /></Field>
          <Field label="Admitting doctor *">
            <select value={form.doctorId} onChange={set('doctorId')}>
              <option value="">{doctors.loading ? 'Loading…' : 'Select a doctor'}</option>
              {(doctors.data || []).map(item => <option key={item.employeeId} value={item.employeeId}>Dr. {fullName(item.employee)} · {item.specialization}</option>)}
            </select>
          </Field>
          <Field label="Department">
            <select value={form.departmentId} onChange={set('departmentId')}>
              <option value="">Not specified</option>
              {(departments.data || []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
          <Field label="Ward">
            <select value={form.wardId} onChange={event => setForm(previous => ({ ...previous, wardId: event.target.value, bedId: '' }))}>
              <option value="">Any ward</option>
              {(wards.data || []).map(item => <option key={item.id} value={item.id}>{item.name} ({titleCase(item.type)})</option>)}
            </select>
          </Field>
          <Field label="Room and bed *" hint="Only free, ready beds are listed"><BedSelect value={form.bedId} onChange={bedId => setForm(previous => ({ ...previous, bedId }))} wardId={form.wardId} beds={beds} /></Field>
          <Field label="Admission date and time *"><input type="datetime-local" value={form.admittedAt} max={toLocalInput(new Date(Date.now() + 5 * 60000))} onChange={set('admittedAt')} /></Field>
          <Field label="Admission source">
            <select value={form.source} onChange={set('source')}>{SOURCES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select>
          </Field>
          <Field label="Reason for admission *" wide><input value={form.reason} maxLength={500} onChange={set('reason')} /></Field>
          <Field label="Diagnosis on admission" wide><input value={form.diagnosisOnAdmission} maxLength={500} onChange={set('diagnosisOnAdmission')} /></Field>
          <Field label="Admission notes" wide><textarea value={form.notes} maxLength={2000} onChange={set('notes')} /></Field>
        </div>

        <p className="hms-muted">After admitting, you can upload admission forms, cards and identification from the admission record.</p>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Admitting…' : 'Admit patient'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function DischargeModal({ admission, onClose, onSaved }) {
  const { toast } = useFeedback();
  const { user } = useAuth();
  const isDoctor = user.role === 'DOCTOR';
  const doctors = useAsync(() => (isDoctor ? Promise.resolve([]) : api('/appointments/doctors').then(res => res.data || [])), []);
  const [form, setForm] = useState({ dischargedAt: toLocalInput(new Date()), conditionAtDischarge: 'RECOVERED', finalDiagnosis: admission.diagnosisOnAdmission || '', treatmentSummary: '', proceduresPerformed: '', medicinesAdvised: '', followUpInstructions: '', followUpDate: '', notes: '', dischargingDoctorId: admission.doctor.id });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!form.finalDiagnosis.trim()) return setError('Enter the discharge diagnosis.');
    if (!form.treatmentSummary.trim()) return setError('Enter the treatment summary.');
    if (new Date(form.dischargedAt) < new Date(admission.admittedAt)) return setError('The discharge time cannot be before the admission time.');
    if (new Date(form.dischargedAt) > new Date(Date.now() + 5 * 60000)) return setError('The discharge time cannot be in the future.');

    setBusy(true);

    try {
      const res = await api(`/admissions/${admission.id}/discharge`, {
        method: 'POST',
        body: {
          dischargedAt: new Date(form.dischargedAt).toISOString(), conditionAtDischarge: form.conditionAtDischarge,
          finalDiagnosis: form.finalDiagnosis.trim(), treatmentSummary: form.treatmentSummary.trim(), proceduresPerformed: form.proceduresPerformed.trim(),
          medicinesAdvised: form.medicinesAdvised.trim(), followUpInstructions: form.followUpInstructions.trim(), followUpDate: form.followUpDate || undefined,
          notes: form.notes.trim(), dischargingDoctorId: isDoctor ? undefined : form.dischargingDoctorId || undefined
        }
      });

      toast.success(res.message);
      onSaved(res.data);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Discharge ${fullName(admission.patient)}`} onClose={onClose} size="large">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <p className="hms-muted">{admission.admissionNumber} · admitted {formatDateTime(admission.admittedAt)} · {bedLabel(admission.bed)}</p>

        <div className="hms-form-grid">
          <Field label="Discharge date and time *"><input type="datetime-local" value={form.dischargedAt} onChange={set('dischargedAt')} /></Field>
          <Field label="Condition at discharge *">
            <select value={form.conditionAtDischarge} onChange={set('conditionAtDischarge')}>{CONDITIONS.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select>
          </Field>
          {!isDoctor && (
            <Field label="Discharging doctor *" wide>
              <select value={form.dischargingDoctorId} onChange={set('dischargingDoctorId')}>
                <option value="">{doctors.loading ? 'Loading…' : 'Select a doctor'}</option>
                {(doctors.data || []).map(item => <option key={item.employeeId} value={item.employeeId}>Dr. {fullName(item.employee)} · {item.specialization}</option>)}
              </select>
            </Field>
          )}
          <Field label="Discharge diagnosis *" wide><input value={form.finalDiagnosis} maxLength={500} onChange={set('finalDiagnosis')} /></Field>
          <Field label="Treatment summary *" wide><textarea value={form.treatmentSummary} maxLength={4000} onChange={set('treatmentSummary')} /></Field>
          <Field label="Procedures performed" wide><textarea value={form.proceduresPerformed} maxLength={2000} onChange={set('proceduresPerformed')} /></Field>
          <Field label="Medicines prescribed at discharge" wide><textarea value={form.medicinesAdvised} maxLength={2000} onChange={set('medicinesAdvised')} placeholder="One medicine per line, with dose and duration" /></Field>
          <Field label="Follow-up instructions" wide><textarea value={form.followUpInstructions} maxLength={2000} onChange={set('followUpInstructions')} /></Field>
          <Field label="Follow-up date"><input type="date" value={form.followUpDate} onChange={set('followUpDate')} /></Field>
          <Field label="Discharge notes" wide><textarea value={form.notes} maxLength={2000} onChange={set('notes')} /></Field>
        </div>

        <p className="hms-muted">Discharging closes the admission, frees the bed for cleaning and cannot be undone.</p>

        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Discharging…' : 'Discharge patient'}</button>
        </div>
      </form>
    </Modal>
  );
}

// Printable discharge summary. "Print" uses the browser, which can also save as PDF.
export function DischargeSummaryModal({ admissionId, onClose }) {
  const state = useAsync(() => api(`/admissions/${admissionId}/discharge-summary`).then(res => res.data), [admissionId]);
  const data = state.data;
  const row = (label, value) => value ? <tr><th style={{ width: 190, textAlign: 'left', verticalAlign: 'top', padding: '6px 0' }}>{label}</th><td style={{ padding: '6px 0', whiteSpace: 'pre-wrap' }}>{value}</td></tr> : null;

  return (
    <Modal title="Discharge summary" onClose={onClose} size="large">
      {state.loading && !data ? <Spinner /> : <ErrorBanner error={state.error} onRetry={state.reload} />}

      {data && (
        <>
          <div className="print-area" style={{ background: '#fff', color: '#111', padding: 24, borderRadius: 8 }}>
            <div style={{ textAlign: 'center', borderBottom: '2px solid #087e8b', paddingBottom: 10, marginBottom: 14 }}>
              <h2 style={{ margin: 0, color: '#073b55' }}>{data.hospital.name}</h2>
              {data.hospital.address && <div>{data.hospital.address}</div>}
              {data.hospital.phone && <div>Phone: {data.hospital.phone}</div>}
              <h3 style={{ margin: '10px 0 0' }}>DISCHARGE SUMMARY</h3>
            </div>

            <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
              <tbody>
                {row('Patient', `${fullName(data.admission.patient)} (${data.admission.patient.uhid})`)}
                {row('Gender / Date of birth', `${titleCase(data.admission.patient.gender)} · ${formatDate(data.admission.patient.dateOfBirth)}`)}
                {row('Admission number', data.admission.admissionNumber)}
                {row('Admitted', formatDateTime(data.admission.admittedAt))}
                {row('Discharged', formatDateTime(data.admission.dischargedAt))}
                {row('Ward / bed', bedLabel(data.admission.bed))}
                {row('Admitting doctor', data.admission.doctor.name)}
                {row('Department', data.admission.department?.name)}
                {row('Reason for admission', data.admission.reason)}
                {row('Diagnosis on admission', data.admission.diagnosisOnAdmission)}
              </tbody>
            </table>

            <table style={{ width: '100%', borderCollapse: 'collapse', borderTop: '1px solid #ccc' }}>
              <tbody>
                {row('Discharge diagnosis', data.summary.finalDiagnosis)}
                {row('Treatment summary', data.summary.treatmentSummary)}
                {row('Procedures performed', data.summary.proceduresPerformed)}
                {row('Condition at discharge', titleCase(data.summary.conditionAtDischarge))}
                {row('Medicines prescribed', data.summary.medicinesAdvised)}
                {row('Follow-up instructions', data.summary.followUpInstructions)}
                {row('Follow-up date', data.summary.followUpDate ? formatDate(data.summary.followUpDate) : null)}
                {row('Notes', data.summary.notes)}
              </tbody>
            </table>

            <div style={{ marginTop: 36, display: 'flex', justifyContent: 'space-between' }}>
              <div>Prepared {formatDateTime(data.summary.createdAt)}</div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ borderTop: '1px solid #111', paddingTop: 4, minWidth: 220 }}>{data.summary.doctorName}<br />Reg. no. {data.summary.doctorRegNo}</div>
              </div>
            </div>
          </div>

          <div className="hms-modal-actions">
            <button type="button" className="hms-btn ghost" onClick={onClose}>Close</button>
            <button type="button" className="hms-btn primary" onClick={() => window.print()}>Print / save as PDF</button>
          </div>
        </>
      )}
    </Modal>
  );
}

function TransferModal({ admission, onClose, onSaved }) {
  const { toast } = useFeedback();
  const beds = useAsync(() => api('/admissions/beds/available').then(res => res.data || []), []);
  const [bedId, setBedId] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!bedId) return setError('Select the new bed.');
    if (!reason.trim()) return setError('Give a reason for the move.');

    setBusy(true);

    try {
      const res = await api(`/admissions/${admission.id}/transfer`, { method: 'POST', body: { bedId, reason: reason.trim() } });

      toast.success(res.message);
      onSaved(res.data);
    } catch (err) {
      setError(describeError(err));
      beds.reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Move to another bed" onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <p className="hms-muted">Currently in {bedLabel(admission.bed)}. The old bed is set to cleaning.</p>
        <Field label="New bed *"><BedSelect value={bedId} onChange={setBedId} beds={beds} /></Field>
        <Field label="Reason *"><input value={reason} maxLength={300} onChange={event => setReason(event.target.value)} /></Field>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Moving…' : 'Move patient'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function AdmissionDetail({ admissionId, initialTab, onClose, onChanged }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const state = useAsync(() => api(`/admissions/${admissionId}`).then(res => res.data), [admissionId]);
  const [tab, setTab] = useState(initialTab || 'overview');
  const [dialog, setDialog] = useState(null);
  const admission = state.data;
  const open = admission && ['ADMITTED', 'UNDER_TREATMENT'].includes(admission.status);
  const refresh = () => { setDialog(null); state.reload(); onChanged && onChanged(); };

  async function setStatus(status) {
    try {
      const res = await api(`/admissions/${admissionId}/status`, { method: 'PATCH', body: { status } });

      toast.success(res.message);
      refresh();
    } catch (err) {
      toast.error(err);
    }
  }

  return (
    <Modal title={admission ? `Admission ${admission.admissionNumber}` : 'Admission'} onClose={onClose} size="large">
      {state.loading && !admission ? <Spinner /> : <ErrorBanner error={state.error} onRetry={state.reload} />}

      {admission && (
        <>
          <Tabs value={tab} onChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'documents', label: `Documents (${admission.documentCount})` }]} />

          {tab === 'overview' && (
            <>
              <dl className="hms-details">
                <div><dt>Patient</dt><dd>{fullName(admission.patient)} · {admission.patient.uhid}</dd></div>
                <div><dt>Status</dt><dd><AdmissionBadge status={admission.status} /></dd></div>
                <div><dt>Admitting doctor</dt><dd>{admission.doctor.name}</dd></div>
                <div><dt>Department</dt><dd>{admission.department?.name || '—'}</dd></div>
                <div><dt>Admitted</dt><dd>{formatDateTime(admission.admittedAt)}</dd></div>
                <div><dt>Discharged</dt><dd>{admission.dischargedAt ? formatDateTime(admission.dischargedAt) : '—'}</dd></div>
                <div><dt>Current bed</dt><dd>{bedLabel(admission.bed)}</dd></div>
                <div><dt>Source</dt><dd>{titleCase(admission.source)}</dd></div>
                <div style={{ gridColumn: '1 / -1' }}><dt>Reason</dt><dd>{admission.reason || '—'}</dd></div>
                <div style={{ gridColumn: '1 / -1' }}><dt>Diagnosis on admission</dt><dd>{admission.diagnosisOnAdmission || '—'}</dd></div>
                {admission.notes && <div style={{ gridColumn: '1 / -1' }}><dt>Admission notes</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{admission.notes}</dd></div>}
              </dl>

              <CriticalSection admission={admission} open={open} onChanged={onChanged} />

              <h4 style={{ margin: '20px 0 8px' }}>Bed history</h4>
              <div className="hms-table-wrap">
                <table className="hms-table">
                  <thead><tr><th>Bed</th><th>From</th><th>To</th><th>Reason</th></tr></thead>
                  <tbody>
                    {admission.bedHistory.map(item => (
                      <tr key={item.allocationId}><td>{bedLabel(item)}</td><td>{formatDateTime(item.from)}</td><td>{item.to ? formatDateTime(item.to) : 'Current'}</td><td>{item.transferReason || '—'}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="hms-modal-actions" style={{ flexWrap: 'wrap' }}>
                {open && can('admissions:create') && (
                  <button type="button" className="hms-btn ghost" onClick={() => setStatus(admission.status === 'ADMITTED' ? 'UNDER_TREATMENT' : 'ADMITTED')}>
                    {admission.status === 'ADMITTED' ? 'Mark under treatment' : 'Mark as admitted'}
                  </button>
                )}
                {open && can('beds:allocate') && <button type="button" className="hms-btn ghost" onClick={() => setDialog('transfer')}>Move bed</button>}
                {admission.hasDischargeSummary && can('discharge:read') && <button type="button" className="hms-btn ghost" onClick={() => setDialog('summary')}>View discharge summary</button>}
                {open && can('discharge:write') && <button type="button" className="hms-btn primary" onClick={() => setDialog('discharge')}>Discharge patient</button>}
              </div>
            </>
          )}

          {tab === 'documents' && (
            <DocumentsPanel patientId={admission.patient.id} admissionId={admission.id} defaultCategory={admission.hasDischargeSummary ? 'DISCHARGE_SUMMARY' : 'ADMISSION_FORM'} />
          )}

          {dialog === 'transfer' && <TransferModal admission={admission} onClose={() => setDialog(null)} onSaved={refresh} />}
          {dialog === 'discharge' && <DischargeModal admission={admission} onClose={() => setDialog(null)} onSaved={() => { refresh(); setDialog('summary'); }} />}
          {dialog === 'summary' && <DischargeSummaryModal admissionId={admission.id} onClose={() => setDialog(null)} />}
        </>
      )}
    </Modal>
  );
}

export function AdmissionTable({ rows, onOpen }) {
  return (
    <div className="hms-table-wrap">
      <table className="hms-table">
        <thead><tr><th>Admission</th><th>Patient</th><th>Doctor</th><th>Ward / bed</th><th>Admitted</th><th>Status</th><th /></tr></thead>
        <tbody>
          {rows.map(item => (
            <tr key={item.id}>
              <td><button type="button" className="hms-link" onClick={() => onOpen(item)}>{item.admissionNumber}</button></td>
              <td>{fullName(item.patient)}<br /><small className="hms-muted">{item.patient.uhid}</small></td>
              <td>{item.doctor.name}</td>
              <td>{bedLabel(item.bed)}</td>
              <td>{formatDateTime(item.admittedAt)}{item.dischargedAt && <><br /><small className="hms-muted">Discharged {formatDate(item.dischargedAt)}</small></>}</td>
              <td><AdmissionBadge status={item.status} /></td>
              <td className="actions"><button type="button" className="hms-btn small ghost" onClick={() => onOpen(item)}>Open</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WardModal({ ward, onClose, onSaved }) {
  const { toast } = useFeedback();
  const departments = useAsync(() => api('/admissions/departments').then(res => res.data || []), []);
  const [form, setForm] = useState({ code: '', name: '', type: 'GENERAL', floor: '', departmentId: '', bedNumber: '', roomNumber: '', dailyRate: '0' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (ward) {
      if (!form.bedNumber.trim()) return setError('Enter the bed number.');
    } else if (!form.code.trim() || !form.name.trim()) {
      return setError('Ward code and name are required.');
    }

    setBusy(true);

    try {
      const res = ward
        ? await api(`/admissions/wards/${ward.id}/beds`, { method: 'POST', body: { bedNumber: form.bedNumber.trim(), roomNumber: form.roomNumber.trim(), dailyRate: Number(form.dailyRate || 0) } })
        : await api('/admissions/wards', { method: 'POST', body: { code: form.code.trim(), name: form.name.trim(), type: form.type, floor: form.floor.trim(), departmentId: form.departmentId || undefined } });

      toast.success(res.message);
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={ward ? `Add a bed to ${ward.name}` : 'Add ward'} onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <div className="hms-form-grid">
          {ward ? (
            <>
              <Field label="Bed number *"><input value={form.bedNumber} onChange={set('bedNumber')} placeholder="B-1" /></Field>
              <Field label="Room number"><input value={form.roomNumber} onChange={set('roomNumber')} placeholder="101" /></Field>
              <Field label="Daily rate"><input type="number" min="0" step="0.01" value={form.dailyRate} onChange={set('dailyRate')} /></Field>
            </>
          ) : (
            <>
              <Field label="Code *"><input value={form.code} onChange={set('code')} placeholder="GW1" /></Field>
              <Field label="Name *"><input value={form.name} onChange={set('name')} placeholder="General Ward 1" /></Field>
              <Field label="Type"><select value={form.type} onChange={set('type')}>{WARD_TYPES.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}</select></Field>
              <Field label="Floor"><input value={form.floor} onChange={set('floor')} /></Field>
              <Field label="Department" wide>
                <select value={form.departmentId} onChange={set('departmentId')}><option value="">None</option>{(departments.data || []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
              </Field>
            </>
          )}
        </div>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

const BED_TONE = { AVAILABLE: 'success', OCCUPIED: 'danger', CLEANING: 'warning', MAINTENANCE: 'neutral', RESERVED: 'info' };

function WardsTab({ onOpenAdmission }) {
  const { user, can } = useAuth();
  const { toast } = useFeedback();
  const wards = useAsync(() => api('/admissions/wards').then(res => res.data || []), []);
  const [dialog, setDialog] = useState(null);
  const isAdmin = user.role === 'SUPER_ADMIN' || user.role === 'HOSPITAL_ADMIN';
  const canMarkClean = isAdmin || can('beds:mark_clean');
  const canRequestCleaning = isAdmin || can('beds:request_cleaning');

  async function bedAction(bed, path) {
    try {
      const res = await api(`/admissions/beds/${bed.id}/${path}`, { method: 'POST' });

      toast.success(res.message);
      wards.reload();
    } catch (err) {
      toast.error(err);
    }
  }

  async function setBedStatus(bed, status) {
    try {
      const res = await api(`/admissions/beds/${bed.id}/status`, { method: 'PATCH', body: { status } });

      toast.success(res.message);
      wards.reload();
    } catch (err) {
      toast.error(err);
    }
  }

  return (
    <>
      <div className="hms-toolbar">
        {can('wards:manage') && <button type="button" className="hms-btn primary" onClick={() => setDialog({ kind: 'ward' })}>+ Add ward</button>}
      </div>
      <ErrorBanner error={wards.error} onRetry={wards.reload} />

      {wards.loading && !wards.data ? <Spinner /> : (wards.data || []).length === 0 && !wards.error ? (
        <EmptyState title="No wards configured" hint={can('wards:manage') ? 'Add a ward, then add its beds.' : 'An administrator needs to add wards and beds.'} />
      ) : (wards.data || []).map(ward => (
        <Panel
          key={ward.id}
          title={`${ward.name} · ${titleCase(ward.type)}`}
          subtitle={`${ward.beds.filter(bed => bed.status === 'AVAILABLE').length} of ${ward.beds.length} beds free${ward.floor ? ` · floor ${ward.floor}` : ''}${ward.department ? ` · ${ward.department}` : ''}`}
          actions={can('wards:manage') && <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'bed', ward })}>+ Add bed</button>}
        >
          {ward.beds.length === 0 ? <p className="hms-muted">No beds yet.</p> : (
            <div className="hms-table-wrap">
              <table className="hms-table">
                <thead><tr><th>Room</th><th>Bed</th><th>Status</th><th>Patient</th><th className="num">Daily rate</th><th /></tr></thead>
                <tbody>
                  {ward.beds.map(bed => (
                    <tr key={bed.id}>
                      <td>{bed.roomNumber || '—'}</td>
                      <td>{bed.bedNumber}</td>
                      <td><span className={`hms-badge ${BED_TONE[bed.status]}`}>{titleCase(bed.status)}</span></td>
                      <td>{bed.occupant ? <button type="button" className="hms-link" onClick={() => onOpenAdmission(bed.occupant.admissionId)}>{fullName(bed.occupant.patient)}</button> : '—'}</td>
                      <td className="num">{Number(bed.dailyRate) ? Number(bed.dailyRate).toLocaleString('en-IN') : '—'}</td>
                      <td className="actions">
                        {!bed.occupant && bed.status === 'CLEANING' && canMarkClean && (
                          <button type="button" className="hms-btn small primary" onClick={() => bedAction(bed, 'mark-clean')}>Mark clean</button>
                        )}
                        {!bed.occupant && bed.status === 'AVAILABLE' && canRequestCleaning && (
                          <button type="button" className="hms-btn small ghost" onClick={() => bedAction(bed, 'request-cleaning')}>Request cleaning</button>
                        )}
                        {can('beds:update_status') && !bed.occupant && !(bed.status === 'CLEANING' && !canMarkClean) && (
                          <select className="hms-input" style={{ width: 'auto' }} value={bed.status} onChange={event => setBedStatus(bed, event.target.value)} aria-label={`Status of bed ${bed.bedNumber}`}>
                            {['AVAILABLE', 'CLEANING', 'MAINTENANCE', 'RESERVED'].map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
                          </select>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      ))}

      {dialog && <WardModal ward={dialog.ward} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); wards.reload(); }} />}
    </>
  );
}

export default function Admissions() {
  const { can } = useAuth();
  const [tab, setTab] = useState('current');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [admitting, setAdmitting] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [initialTab, setInitialTab] = useState('overview');
  const query = useDebounced(search);

  const summary = useAsync(() => api('/admissions/summary').then(res => res.data), []);
  const status = tab === 'current' ? 'ACTIVE' : '';
  const list = useAsync(() => (tab === 'wards' ? Promise.resolve(null) : api('/admissions', { params: { page, limit: 12, status, search: query } })), [tab, page, query]);
  const rows = list.data?.data || [];
  const refresh = () => { list.reload(); summary.reload(); };

  return (
    <>
      <PageHeader
        title="Admissions"
        subtitle="Admit patients, assign beds and follow every stay"
        actions={can('admissions:create') && <button type="button" className="hms-btn primary" onClick={() => setAdmitting(true)}>+ Admit patient</button>}
      />

      <div className="hms-stats">
        <StatCard label="Currently admitted" value={summary.data?.currentlyAdmitted ?? 0} hint={`${summary.data?.underTreatment ?? 0} under treatment`} loading={summary.loading && !summary.data} />
        <StatCard label="Discharged today" value={summary.data?.dischargedToday ?? 0} tone="success" loading={summary.loading && !summary.data} />
        <StatCard label="Free beds" value={summary.data?.availableBeds ?? 0} hint={`of ${summary.data?.totalBeds ?? 0} beds`} tone={summary.data?.availableBeds ? 'success' : 'warning'} loading={summary.loading && !summary.data} />
        <StatCard label="Bed occupancy" value={`${summary.data?.occupancyPercent ?? 0}%`} hint={`${summary.data?.occupiedBeds ?? 0} occupied`} loading={summary.loading && !summary.data} />
      </div>

      <Tabs value={tab} onChange={value => { setTab(value); setPage(1); }} tabs={[{ value: 'current', label: 'Current admissions' }, { value: 'all', label: 'All admissions' }, ...(can('wards:read') ? [{ value: 'wards', label: 'Wards & beds' }] : [])]} />

      {tab === 'wards' ? <WardsTab onOpenAdmission={id => { setInitialTab('overview'); setOpenId(id); }} /> : (
        <Panel flush>
          <div className="hms-panel-body">
            <div className="hms-toolbar"><SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search patient, UHID or admission number" /></div>
            <ErrorBanner error={list.error} onRetry={list.reload} />
          </div>

          {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
            <EmptyState
              title={query ? 'No admissions match' : tab === 'current' ? 'No patients are admitted right now' : 'No admissions recorded yet'}
              action={can('admissions:create') && !query && <button type="button" className="hms-btn primary" onClick={() => setAdmitting(true)}>Admit a patient</button>}
            />
          ) : <AdmissionTable rows={rows} onOpen={item => { setInitialTab('overview'); setOpenId(item.id); }} />}
          <Pagination pagination={list.data?.pagination} onPage={setPage} />
        </Panel>
      )}

      {admitting && <AdmitModal onClose={() => setAdmitting(false)} onSaved={admission => { setAdmitting(false); refresh(); setInitialTab('documents'); setOpenId(admission.id); }} />}
      {openId && <AdmissionDetail admissionId={openId} initialTab={initialTab} onClose={() => { setOpenId(null); refresh(); }} onChanged={refresh} />}
    </>
  );
}
