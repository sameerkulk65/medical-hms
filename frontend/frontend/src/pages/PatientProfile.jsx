import { useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, formatDate, formatDateTime, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, PageHeader, Panel, Spinner, Tabs, useFeedback } from '../components/ui';
import { PatientFormModal, bloodLabel } from './Patients';
import { PrescriptionSheet, RegistrationSheet } from '../components/RecordSheets';
import { usePrintedDocs } from '../utils/printedDocs';
import ClinicalPanel from '../components/ClinicalPanel';
import { AppointmentFormModal, AppointmentTable } from './Appointments';
import { LabOrderModal, LabOrderDetail, LabOrdersTable } from './Laboratory';
import { PrescriptionModal } from './Pharmacy';
import { InvoiceModal, InvoiceDetail, InvoiceTable } from './Billing';
import DocumentsPanel from '../components/DocumentsPanel';
import { AdmitModal, AdmissionDetail, AdmissionTable } from './Admissions';
import { PolicyModal } from './Insurance';

function age(dateOfBirth) {
  if (!dateOfBirth) return '—';

  const born = new Date(dateOfBirth);
  if (Number.isNaN(born.getTime())) return '—';
  const now = new Date();
  let years = now.getFullYear() - born.getFullYear();

  if (now < new Date(now.getFullYear(), born.getMonth(), born.getDate())) years -= 1;

  return years >= 0 ? `${years} years` : '—';
}

function TabData({ loader, deps, empty, children }) {
  const state = useAsync(loader, deps);

  if (state.loading && !state.data) return <Spinner />;
  if (state.error) return <ErrorBanner error={state.error} onRetry={state.reload} />;
  if (!state.data || state.data.length === 0) return <EmptyState title={empty} />;

  return children(state.data, state.reload);
}

function PatientPrescriptionTable({ rows, onPrint }) {
  const { isPrinted } = usePrintedDocs(rows.map(item => `prescription:${item.id}`));

  return (
    <div className="hms-table-wrap">
      <table className="hms-table">
        <thead><tr><th>Number</th><th>Issued</th><th>Doctor</th><th>Medicines</th><th>Status</th><th /></tr></thead>
        <tbody>
          {rows.map(item => (
            <tr key={item.id}>
              <td>{item.prescriptionNumber}</td><td>{formatDateTime(item.issuedAt)}</td><td>{item.doctorName}</td>
              <td>{item.items.map(row => `${row.medicine.name} × ${row.quantity}`).join(', ')}</td><td><Badge value={item.status} /></td>
              <td>
                <button type="button" className="hms-btn small ghost" onClick={() => onPrint(item)}>
                  {isPrinted(`prescription:${item.id}`) ? 'Print (Printed)' : 'Print'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function PatientProfile({ patientId, navigate }) {
  const { user, can } = useAuth();
  const { toast, confirm } = useFeedback();
  const [tab, setTab] = useState('overview');
  const [dialog, setDialog] = useState(null);
  const [version, setVersion] = useState(0); // bump to reload the tab data
  const [openLab, setOpenLab] = useState(null);
  const [openInvoice, setOpenInvoice] = useState(null);
  const [openAdmission, setOpenAdmission] = useState(null);
  const [printRx, setPrintRx] = useState(null);
  const [printRegistration, setPrintRegistration] = useState(false);

  const patientState = useAsync(() => api(`/patients/${patientId}`).then(res => res.patient), [patientId]);
  const patient = patientState.data;
  const { isPrinted } = usePrintedDocs(patient ? [`registration:${patient.id}`] : []);
  const bump = () => { setDialog(null); setVersion(value => value + 1); };

  const tabs = [
    { value: 'overview', label: 'Overview' },
    ...(can('reports:read') ? [{ value: 'clinical', label: 'Medical records' }] : []),
    ...(can('appointments:read') ? [{ value: 'appointments', label: 'Appointments' }] : []),
    ...(can('lab:read') ? [{ value: 'lab', label: 'Laboratory tests' }] : []),
    ...(can('prescriptions:read') ? [{ value: 'prescriptions', label: 'Prescriptions' }] : []),
    ...(can('billing:read') ? [{ value: 'billing', label: 'Invoices' }] : []),
    ...(['reports:read', 'reports:upload', 'admissions:read', 'discharge:read', 'insurance:read', 'lab:read', 'prescriptions:read'].some(key => can(key)) ? [{ value: 'documents', label: 'Documents' }] : []),
    ...(can('admissions:read') ? [{ value: 'admissions', label: 'Admissions' }] : []),
    ...(can('insurance:read') ? [{ value: 'insurance', label: 'Insurance' }] : [])
  ];

  async function archive() {
    const ok = await confirm({ title: 'Archive patient', message: `Archive ${fullName(patient)}? The record is kept but hidden from the active list.`, confirmLabel: 'Archive', danger: true });

    if (!ok) return;

    try {
      const res = await api(`/patients/${patientId}/archive`, { method: 'PATCH' });

      toast.success(res.message);
      navigate('patients');
    } catch (err) {
      toast.error(err);
    }
  }

  if (patientState.loading && !patient) return <Spinner />;

  if (patientState.error || !patient) {
    return (
      <>
        <PageHeader title="Patient" actions={<button type="button" className="hms-btn ghost" onClick={() => navigate('patients')}>Back to patients</button>} />
        <ErrorBanner error={patientState.error || new Error('Patient not found.')} onRetry={patientState.reload} />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={fullName(patient)}
        subtitle={`${patient.uhid} · ${titleCase(patient.gender)} · ${age(patient.dateOfBirth)}`}
        actions={(
          <>
            <button type="button" className="hms-btn ghost" onClick={() => navigate('patients')}>← Patients</button>
            <button type="button" className="hms-btn ghost" onClick={() => setPrintRegistration(true)}>
              {isPrinted(`registration:${patient.id}`) ? 'Print registration form (Printed)' : 'Print registration form'}
            </button>
            {can('appointments:book') && <button type="button" className="hms-btn ghost" onClick={() => setDialog('appointment')}>Book appointment</button>}
            {can('lab:order') && <button type="button" className="hms-btn ghost" onClick={() => setDialog('lab')}>Order lab test</button>}
            {can('prescriptions:write') && Boolean(user?.employeeId) && <button type="button" className="hms-btn ghost" onClick={() => setDialog('prescription')}>New prescription</button>}
            {can('billing:create') && <button type="button" className="hms-btn ghost" onClick={() => setDialog('invoice')}>Create invoice</button>}
            {can('admissions:create') && can('beds:allocate') && <button type="button" className="hms-btn ghost" onClick={() => setDialog('admit')}>Admit patient</button>}
            {can('patients:update') && <button type="button" className="hms-btn primary" onClick={() => setDialog('edit')}>Edit</button>}
            {can('patients:archive') && <button type="button" className="hms-btn danger-ghost" onClick={archive}>Archive</button>}
          </>
        )}
      />

      <Tabs tabs={tabs} value={tab} onChange={setTab} />

      {tab === 'overview' && (
        <div className="hms-split">
          <Panel title="Personal details">
            <dl className="hms-details">
              <div><dt>Status</dt><dd><Badge value={patient.status} /></dd></div>
              <div><dt>Date of birth</dt><dd>{formatDate(patient.dateOfBirth)}</dd></div>
              <div><dt>Blood group</dt><dd>{bloodLabel(patient.bloodGroup)}</dd></div>
              <div><dt>Phone</dt><dd>{patient.phone || '—'}</dd></div>
              <div><dt>Email</dt><dd>{patient.email || '—'}</dd></div>
              <div><dt>Registered</dt><dd>{formatDate(patient.createdAt)}</dd></div>
              <div style={{ gridColumn: '1 / -1' }}><dt>Address</dt><dd>{patient.address || '—'}</dd></div>
            </dl>
          </Panel>
          <Panel title="Medical & emergency contacts">
            <dl className="hms-details">
              <div style={{ gridColumn: '1 / -1' }}><dt>Known allergies</dt><dd>{patient.allergies || 'None recorded'}</dd></div>
              <div><dt>Emergency contact</dt><dd>{patient.emergencyContactName || '—'}</dd></div>
              <div><dt>Emergency phone</dt><dd>{patient.emergencyContactPhone || '—'}</dd></div>
            </dl>
          </Panel>
        </div>
      )}

      {tab === 'clinical' && <ClinicalPanel patientId={patientId} />}

      {tab === 'appointments' && (
        <Panel title="Appointment history" flush>
          <TabData loader={() => api('/appointments', { params: { patientId, limit: 50 } }).then(res => res.data)} deps={[patientId, version]} empty="No appointments for this patient">
            {(rows, reload) => <AppointmentTable rows={rows} compact onChanged={reload} />}
          </TabData>
        </Panel>
      )}

      {tab === 'lab' && (
        <Panel title="Laboratory tests" flush>
          <TabData loader={() => api('/lab/orders', { params: { patientId, limit: 50 } }).then(res => res.data)} deps={[patientId, version]} empty="No lab tests for this patient">
            {rows => <LabOrdersTable rows={rows} onOpen={setOpenLab} />}
          </TabData>
        </Panel>
      )}

      {tab === 'prescriptions' && (
        <Panel title="Prescriptions" flush>
          <TabData loader={() => api('/pharmacy/prescriptions', { params: { patientId, limit: 50 } }).then(res => res.data)} deps={[patientId, version]} empty="No prescriptions for this patient">
            {rows => <PatientPrescriptionTable rows={rows} onPrint={setPrintRx} />}
          </TabData>
        </Panel>
      )}

      {tab === 'billing' && (
        <Panel title="Invoices" flush>
          <TabData loader={() => api('/billing/invoices', { params: { patientId, limit: 50 } }).then(res => res.data)} deps={[patientId, version]} empty="No invoices for this patient">
            {rows => <InvoiceTable rows={rows} onOpen={item => setOpenInvoice(item.id)} />}
          </TabData>
        </Panel>
      )}

      {tab === 'documents' && (
        <Panel title="Patient documents" subtitle="Scanned documents and photographs, stored privately">
          <DocumentsPanel patientId={patientId} onOpenTab={setTab} />
        </Panel>
      )}

      {tab === 'admissions' && (
        <Panel title="Admissions and discharges" flush>
          <TabData loader={() => api('/admissions', { params: { patientId, limit: 50 } }).then(res => res.data)} deps={[patientId, version]} empty="This patient has not been admitted">
            {rows => <AdmissionTable rows={rows} onOpen={item => setOpenAdmission(item.id)} />}
          </TabData>
        </Panel>
      )}

      {tab === 'insurance' && (
        <Panel title="Insurance policies" actions={can('insurance:manage') && <button type="button" className="hms-btn small primary" onClick={() => setDialog('policy')}>+ Add policy</button>} flush>
          <TabData loader={() => api('/insurance/policies', { params: { patientId, limit: 50 } }).then(res => res.data)} deps={[patientId, version]} empty="No insurance policies registered">
            {rows => (
              <div className="hms-table-wrap">
                <table className="hms-table">
                  <thead><tr><th>Policy</th><th>Provider</th><th>Valid until</th><th className="num">Remaining coverage</th><th>Status</th></tr></thead>
                  <tbody>{rows.map(item => <tr key={item.id}><td>{item.policyNumber}</td><td>{item.provider?.name}</td><td>{formatDate(item.validTo)}</td><td className="num">{item.remainingCoverage === null ? '—' : Number(item.remainingCoverage).toLocaleString('en-IN')}</td><td><Badge value={item.status === 'ACTIVE' ? 'ACTIVE' : 'CANCELLED'} label={titleCase(item.status)} /></td></tr>)}</tbody>
                </table>
              </div>
            )}
          </TabData>
        </Panel>
      )}

      {printRx && <PrescriptionSheet prescription={printRx} onClose={() => setPrintRx(null)} />}
      {printRegistration && <RegistrationSheet patient={patient} onClose={() => setPrintRegistration(false)} />}
      {dialog === 'admit' && <AdmitModal patient={patient} onClose={() => setDialog(null)} onSaved={admission => { bump(); setTab('admissions'); setOpenAdmission(admission.id); }} />}
      {dialog === 'policy' && <PolicyModal patient={patient} onClose={() => setDialog(null)} onSaved={() => { bump(); setTab('insurance'); }} />}
      {openAdmission && <AdmissionDetail admissionId={openAdmission} onClose={() => setOpenAdmission(null)} onChanged={() => setVersion(value => value + 1)} />}
      {dialog === 'edit' && <PatientFormModal patient={patient} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); patientState.reload(); }} />}
      {dialog === 'appointment' && <AppointmentFormModal patient={patient} onClose={() => setDialog(null)} onSaved={() => { bump(); setTab('appointments'); }} />}
      {dialog === 'lab' && <LabOrderModal patient={patient} onClose={() => setDialog(null)} onSaved={invoice => { bump(); setTab('lab'); if (invoice?.id) setOpenInvoice(invoice.id); }} />}
      {dialog === 'prescription' && <PrescriptionModal patient={patient} onClose={() => setDialog(null)} onSaved={() => { bump(); setTab('prescriptions'); }} />}
      {dialog === 'invoice' && <InvoiceModal patient={patient} onClose={() => setDialog(null)} onSaved={invoice => { bump(); setTab('billing'); setOpenInvoice(invoice.id); }} />}
      {openLab && <LabOrderDetail order={openLab} onClose={() => { setOpenLab(null); setVersion(value => value + 1); }} onChanged={() => setVersion(value => value + 1)} />}
      {openInvoice && <InvoiceDetail invoiceId={openInvoice} onClose={() => { setOpenInvoice(null); setVersion(value => value + 1); }} onChanged={() => setVersion(value => value + 1)} />}
    </>
  );
}
