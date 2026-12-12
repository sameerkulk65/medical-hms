import { useEffect, useRef, useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, formatDateTime, fullName, titleCase, toLocalInput } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, StatCard, Tabs, useFeedback } from '../components/ui';
import PatientPicker from '../components/PatientPicker';
import DocumentsPanel from '../components/DocumentsPanel';
import { CriticalSection } from '../components/CriticalPanel';
import { ageText, DEFAULT_HOSPITAL } from '../components/RecordSheets';
import hospitalLogo from '../assets/shri-krishna-logo.jpeg';
import { downloadPrintableHtml, markDocumentPrinted, printWithTitle, usePrintedDocs } from '../utils/printedDocs';
import BedMap, { bedCounts } from '../components/BedMap';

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

    if (!form.dischargedAt || Number.isNaN(new Date(form.dischargedAt).getTime())) return setError('Enter a valid discharge date and time.');
    if (!isDoctor && !form.dischargingDoctorId) return setError('Select the discharging doctor.');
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

const KANNADA_DISCLAIMER = `ಸೂಚನೆ
ಇದು ಸಾರಾಂಶ ಪತ್ರವಾಗಿರುವುದರಿಂದ, ರೋಗಿಗೆ ನೀಡಲಾದ ನೈಜ ಚಿಕಿತ್ಸೆಯ ವಿವರಗಳು ಇದರಲ್ಲಿ ಬಿಟ್ಟುಹೋಗಿರಬಹುದು. ಆದ್ದರಿಂದ, ಇದನ್ನು ಯಾವುದೇ ವೈದ್ಯಕೀಯ-ಕಾನೂನು ಪ್ರಕ್ರಿಯೆಗಳಿಗೆ ಬಳಸುವಂತಿಲ್ಲ.
ಡಿಸ್ಚಾರ್ಜ್ ಸಾರಾಂಶದ ಜೊತೆಗೆ, ಔಷಧಿಗಳ ಸುರಕ್ಷಿತ ಬಳಕೆ, ಮನೆಯಲ್ಲಿ ಪಾಲಿಸಬೇಕಾದ ಸಾಮಾನ್ಯ ಸೋಂಕು ನಿಯಂತ್ರಣ ಕ್ರಮಗಳು, ಆಹಾರದ ಸಲಹೆಗಳು ಹಾಗೂ ತುರ್ತು ಪರಿಸ್ಥಿತಿಯಲ್ಲಿ ಅನುಸರಿಸಬೇಕಾದ ಸೂಚನೆಗಳನ್ನು ನನಗೆ/ನನ್ನ ರೋಗಿಗೆ ನನ್ನ ಮಾತೃಭಾಷೆಯಾದ ಕನ್ನಡದಲ್ಲಿ ವಿವರಿಸಲಾಗಿದೆ.
ನಡೆಸಲಾದ ಎಲ್ಲಾ ತಪಾಸಣೆಗಳ ವರದಿಗಳನ್ನು ನನಗೆ/ನನ್ನ ರೋಗಿಗೆ ಹಸ್ತಾಂತರಿಸಲಾಗಿದೆ.`;

function formatAdmissionVitals(vitals) {
  if (!vitals) return null;

  const lines = [];
  if (vitals.systolic && vitals.diastolic) lines.push(`Blood pressure: ${vitals.systolic}/${vitals.diastolic} mm of Hg`);
  if (vitals.pulse) lines.push(`Pulse Rate: ${vitals.pulse} bpm`);
  if (vitals.temperatureC !== null && vitals.temperatureC !== undefined) {
    const tempF = (Number(vitals.temperatureC) * 9 / 5 + 32).toFixed(1);
    lines.push(`Temperature: ${tempF} °F (${vitals.temperatureC} °C)`);
  }
  if (vitals.spo2) lines.push(`SpO2: ${vitals.spo2}%`);
  if (vitals.respiratoryRate) lines.push(`Respiratory rate: ${vitals.respiratoryRate}/min`);
  if (vitals.note) lines.push(`Examination notes: ${vitals.note}`);

  return lines.length ? lines.join('\n') : null;
}

// Printable & downloadable discharge summary matching the hospital template.
export function DischargeSummaryModal({ admissionId, autoDownload = false, onClose }) {
  const state = useAsync(() => api(`/admissions/${admissionId}/discharge-summary`).then(res => res.data), [admissionId]);
  const data = state.data;
  const docKey = `discharge:${admissionId}`;
  const { isPrinted } = usePrintedDocs([docKey]);
  const printed = isPrinted(docKey);
  const sheetRef = useRef(null);
  const autoTriggered = useRef(false);

  const patientName = data ? fullName(data.admission.patient) : 'Patient';
  const fileBase = data ? `${patientName} - Discharge Summary (${data.admission.admissionNumber})` : 'Discharge Summary';

  function downloadFile() {
    if (!sheetRef.current || !data) return;
    if (downloadPrintableHtml(fileBase, sheetRef.current)) {
      markDocumentPrinted(docKey, `Discharge summary · ${patientName}`);
    }
  }

  function printSheet() {
    printWithTitle(fileBase, () => markDocumentPrinted(docKey, `Discharge summary · ${patientName}`));
  }

  useEffect(() => {
    if (autoDownload && data && sheetRef.current && !autoTriggered.current) {
      autoTriggered.current = true;
      if (downloadPrintableHtml(fileBase, sheetRef.current)) {
        markDocumentPrinted(docKey, `Discharge summary · ${patientName}`);
      }
    }
  }, [autoDownload, data, fileBase, docKey, patientName]);

  const cellStyle = { padding: '5px 8px', verticalAlign: 'top', border: '1px solid #b4c2c9', fontSize: 13 };
  const sectionHead = { fontWeight: 700, color: '#073b55', margin: '12px 0 4px', fontSize: 14, borderBottom: '1px solid #d7e1e6', paddingBottom: 2 };
  const vitalsText = data ? formatAdmissionVitals(data.vitals) : null;

  return (
    <Modal title={`Discharge summary · ${patientName}`} onClose={onClose} size="large">
      {state.loading && !data ? <Spinner /> : <ErrorBanner error={state.error} onRetry={state.reload} />}

      {data && (
        <>
          <div ref={sheetRef} className="print-area" style={{ background: '#fff', color: '#111', padding: 24, borderRadius: 8, fontSize: 13, lineHeight: 1.5 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, borderBottom: '2px solid #087e8b', paddingBottom: 10, marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <img src={hospitalLogo} alt={data.hospital.name} style={{ width: 64, height: 64, objectFit: 'contain', borderRadius: '50%' }} />
                <div>
                  <h2 style={{ margin: 0, color: '#073b55', textTransform: 'uppercase' }}>{data.hospital.name || DEFAULT_HOSPITAL.name}</h2>
                  <div style={{ fontSize: 12, color: '#334' }}>{data.hospital.address || DEFAULT_HOSPITAL.address}</div>
                  <div style={{ fontSize: 12, color: '#334' }}>
                    Ph: {data.hospital.phone || DEFAULT_HOSPITAL.phone} · Reg. No.: {data.hospital.legalName || DEFAULT_HOSPITAL.legalName}
                  </div>
                </div>
              </div>
              <h3 style={{ margin: 0, letterSpacing: 1, color: '#073b55', textAlign: 'right' }}>Discharge Summary</h3>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
                <tbody>
                  <tr>
                    <td style={{ ...cellStyle, width: '50%' }}><strong>Patient ID (UHID):</strong> {data.admission.patient.uhid}</td>
                    <td style={{ ...cellStyle, width: '50%' }}><strong>IPD No.:</strong> {data.admission.admissionNumber}</td>
                  </tr>
                  <tr>
                    <td style={cellStyle}><strong>Patient Name:</strong> {patientName}</td>
                    <td style={cellStyle}><strong>Admission Type:</strong> {titleCase(data.admission.source)}{data.admission.bed?.wardName ? ` (${data.admission.bed.wardName})` : ''}</td>
                  </tr>
                  <tr>
                    <td style={cellStyle}><strong>Age / Gender:</strong> {ageText(data.admission.patient.dateOfBirth)} / {titleCase(data.admission.patient.gender)}</td>
                    <td style={cellStyle}><strong>Admission Date (DOA):</strong> {formatDateTime(data.admission.admittedAt)}</td>
                  </tr>
                  <tr>
                    <td style={cellStyle}><strong>Consultant Name:</strong> {data.summary.doctorName || data.admission.doctor.name}</td>
                    <td style={cellStyle}><strong>Procedures:</strong> {data.summary.proceduresPerformed ? 'Performed (see details)' : 'None'}</td>
                  </tr>
                  <tr>
                    <td style={cellStyle}><strong>Mobile No.:</strong> {data.admission.patient.phone || '—'}</td>
                    <td style={cellStyle}><strong>Discharge Date (DOD):</strong> {formatDateTime(data.admission.dischargedAt)}</td>
                  </tr>
                  <tr>
                    <td style={cellStyle} colSpan={2}><strong>Address:</strong> {data.admission.patient.address || '—'}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div style={sectionHead}>Final Diagnosis</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{data.summary.finalDiagnosis}</div>

            <div style={sectionHead}>Clinical History &amp; Treatment Summary</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>
              {data.admission.reason && <><strong>Admission complaint:</strong> {data.admission.reason}{'\n'}</>}
              {data.admission.diagnosisOnAdmission && <><strong>Diagnosis on admission:</strong> {data.admission.diagnosisOnAdmission}{'\n'}</>}
              {data.summary.treatmentSummary}
            </div>

            <div style={sectionHead}>Physical Findings on Admission</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>
              {vitalsText || 'Vitals recorded in inpatient chart.'}
              {data.summary.notes ? `\n${data.summary.notes}` : ''}
            </div>

            {data.summary.proceduresPerformed && (
              <>
                <div style={sectionHead}>Operation Details</div>
                <div style={{ whiteSpace: 'pre-wrap' }}>{data.summary.proceduresPerformed}</div>
              </>
            )}

            <div style={sectionHead}>Treatment on Discharge</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>
              {data.summary.medicinesAdvised || 'Continue advised medications.'}
              {data.summary.followUpInstructions ? `\n\n${data.summary.followUpInstructions}` : ''}
              {data.hospital.phone ? `\nIn case of any deviation, extreme pain, or emergency, visit ${data.hospital.name}.\nEmergency number: ${data.hospital.phone}` : ''}
            </div>

            <div style={sectionHead}>Condition on Discharge</div>
            <div>{titleCase(data.summary.conditionAtDischarge)}</div>

            <div style={sectionHead}>Follow-Up Date</div>
            <div>{data.summary.followUpDate ? formatDate(data.summary.followUpDate) : 'As advised / Review on SOS'}</div>

            <div style={sectionHead}>Disclaimer</div>
            <div style={{ fontSize: 12, color: '#333' }}>
              As this is a summary sheet, there will be omission of details of the actual treatment given to the patient. Hence, this cannot be used for medicolegal procedures. The discharge summary along with safe medication administration, general infection control practices at home, diet advice, and emergency instructions have been explained to me/my patient in my native language Kannada. All investigations done and reports have been handed to me/my patient.
            </div>
            <div style={{ fontSize: 12, color: '#222', marginTop: 6, whiteSpace: 'pre-wrap' }}>{KANNADA_DISCLAIMER}</div>

            <div style={{ marginTop: 32, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 24 }}>
              <div>Prepared {formatDateTime(data.summary.createdAt)}</div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ borderTop: '1px solid #111', paddingTop: 4, minWidth: 180 }}>
                  {data.summary.doctorName}{data.summary.doctorRegNo ? (<><br />Reg. No.: {data.summary.doctorRegNo}</>) : null}
                </div>
              </div>
            </div>
          </div>

          <div className="hms-modal-actions no-print" style={{ flexWrap: 'wrap' }}>
            {printed && <Badge value="VERIFIED" label="Printed" />}
            <button type="button" className="hms-btn ghost" onClick={onClose}>Close</button>
            <button type="button" className="hms-btn ghost" onClick={downloadFile}>
              Download ({patientName})
            </button>
            <button type="button" className="hms-btn primary" onClick={printSheet}>
              {printed ? 'Print / Save PDF (Printed)' : 'Print / Save PDF'}
            </button>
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
  const { isPrinted } = usePrintedDocs(admission ? [`discharge:${admission.id}`] : []);
  const summaryPrinted = admission ? isPrinted(`discharge:${admission.id}`) : false;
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
                {admission.hasDischargeSummary && can('discharge:read') && (
                  <button type="button" className="hms-btn ghost" onClick={() => setDialog('summary')}>
                    {summaryPrinted ? 'View discharge summary (Printed)' : 'View discharge summary'}
                  </button>
                )}
                {open && can('discharge:write') && <button type="button" className="hms-btn primary" onClick={() => setDialog('discharge')}>Discharge patient</button>}
              </div>
            </>
          )}

          {tab === 'documents' && (
            <DocumentsPanel patientId={admission.patient.id} admissionId={admission.id} defaultCategory={admission.hasDischargeSummary ? 'DISCHARGE_SUMMARY' : 'ADMISSION_FORM'} />
          )}

          {dialog === 'transfer' && <TransferModal admission={admission} onClose={() => setDialog(null)} onSaved={refresh} />}
          {dialog === 'discharge' && <DischargeModal admission={admission} onClose={() => setDialog(null)} onSaved={() => { refresh(); setDialog('summary-auto'); }} />}
          {(dialog === 'summary' || dialog === 'summary-auto') && (
            <DischargeSummaryModal admissionId={admission.id} autoDownload={dialog === 'summary-auto'} onClose={() => setDialog(null)} />
          )}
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

function WardsTab({ onOpenAdmission, onWardsChanged, refreshKey }) {
  const { user, can } = useAuth();
  const { toast } = useFeedback();
  const wards = useAsync(() => api('/admissions/wards').then(res => res.data || []), [refreshKey]);
  const [dialog, setDialog] = useState(null);
  const [showBedMap, setShowBedMap] = useState(false);
  const isAdmin = user.role === 'SUPER_ADMIN' || user.role === 'HOSPITAL_ADMIN';
  const canMarkClean = isAdmin || can('beds:mark_clean');
  const canRequestCleaning = isAdmin || can('beds:request_cleaning');
  const reloadWards = () => {
    wards.reload();
    onWardsChanged?.();
  };

  async function bedAction(bed, path) {
    try {
      const res = await api(`/admissions/beds/${bed.id}/${path}`, { method: 'POST' });

      toast.success(res.message);
      reloadWards();
    } catch (err) {
      toast.error(err);
    }
  }

  async function setBedStatus(bed, status) {
    try {
      const res = await api(`/admissions/beds/${bed.id}/status`, { method: 'PATCH', body: { status } });

      toast.success(res.message);
      reloadWards();
    } catch (err) {
      toast.error(err);
    }
  }

  const wardList = wards.data || [];
  const counts = bedCounts(wardList);

  return (
    <>
      <div className="hms-toolbar" style={{ justifyContent: 'space-between' }}>
        <div>
          {can('wards:manage') && <button type="button" className="hms-btn primary" onClick={() => setDialog({ kind: 'ward' })}>+ Add ward</button>}
        </div>
        {wardList.length > 0 && (
          <button type="button" className="hms-btn ghost" onClick={() => setShowBedMap(true)}>
            Bed Map ({counts.occupied}/{counts.total})
          </button>
        )}
      </div>
      <ErrorBanner error={wards.error} onRetry={wards.reload} />

      {wards.loading && !wards.data ? <Spinner /> : wardList.length === 0 && !wards.error ? (
        <EmptyState title="No wards configured" hint={can('wards:manage') ? 'Add a ward, then add its beds.' : 'An administrator needs to add wards and beds.'} />
      ) : (
        <>
          {wardList.map(ward => {
            const occupiedCount = ward.beds.filter(bed => bed.status === 'OCCUPIED').length;
            const freeCount = ward.beds.filter(bed => bed.status === 'AVAILABLE').length;

            return (
              <Panel
                key={ward.id}
                title={`${ward.name} · ${titleCase(ward.type)}`}
                subtitle={`${occupiedCount} occupied · ${freeCount} of ${ward.beds.length} beds free${ward.floor ? ` · floor ${ward.floor}` : ''}${ward.department ? ` · ${ward.department}` : ''}`}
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
            );
          })}
        </>
      )}

      {showBedMap && (
        <Modal title="Bed Map" size="large" onClose={() => setShowBedMap(false)}>
          <BedMap
            wards={wardList}
            onChanged={reloadWards}
            onOpenAdmission={id => {
              setShowBedMap(false);
              onOpenAdmission(id);
            }}
          />
        </Modal>
      )}
      {dialog && <WardModal ward={dialog.ward} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); reloadWards(); }} />}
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
  const [wardsVersion, setWardsVersion] = useState(0);
  const query = useDebounced(search);

  const summary = useAsync(() => api('/admissions/summary').then(res => res.data), []);
  const status = tab === 'current' ? 'ACTIVE' : '';
  const list = useAsync(() => (tab === 'wards' ? Promise.resolve(null) : api('/admissions', { params: { page, limit: 12, status, search: query } })), [tab, page, query]);
  const rows = list.data?.data || [];
  const refresh = () => { list.reload(); summary.reload(); setWardsVersion(v => v + 1); };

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

      {tab === 'wards' ? <WardsTab onOpenAdmission={id => { setInitialTab('overview'); setOpenId(id); }} onWardsChanged={summary.reload} refreshKey={wardsVersion} /> : (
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
