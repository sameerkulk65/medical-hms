import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, formatDateTime, formatMoney, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, StatCard, Tabs, useFeedback } from '../components/ui';
import PatientPicker from '../components/PatientPicker';
import DocumentsPanel from '../components/DocumentsPanel';

const RELATIONS = ['SELF', 'SPOUSE', 'CHILD', 'PARENT', 'OTHER'];
const CLAIM_STATUSES = ['DRAFT', 'READY_FOR_SUBMISSION', 'SUBMITTED', 'UNDER_REVIEW', 'QUERY_RAISED', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'SETTLED'];
const PREAUTH_STATUSES = ['DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'MORE_INFO_REQUIRED'];
const INSURANCE_CATEGORIES = ['INSURANCE_DOCUMENT', 'INSURANCE_APPROVAL', 'INSURANCE_CLAIM', 'PATIENT_ID', 'ADMISSION_FORM', 'DISCHARGE_SUMMARY', 'MEDICAL_REPORT', 'PRESCRIPTION', 'LAB_DOCUMENT', 'OTHER'];
const label = value => titleCase(value);

function StatusBadge({ value }) {
  const tone = { READY_FOR_SUBMISSION: 'ISSUED', QUERY_RAISED: 'IN_PROCESSING', MORE_INFO_REQUIRED: 'IN_PROCESSING', UNDER_REVIEW: 'IN_PROCESSING', PARTIALLY_APPROVED: 'PARTIALLY_PAID', SETTLED: 'PAID', APPROVED: 'COMPLETED', REJECTED: 'CANCELLED', SUBMITTED: 'ISSUED', EXPIRED: 'CANCELLED', SUSPENDED: 'IN_PROCESSING' }[value] || value;

  return <Badge value={tone} label={label(value)} />;
}

const money = value => (value === null || value === undefined ? '—' : formatMoney(value));
const asNumber = value => (value === '' || value === undefined ? undefined : Number(value));

// ---- Providers -----------------------------------------------------------------------------------

function ProviderModal({ provider, onClose, onSaved }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ name: provider?.name || '', code: provider?.code || '', phone: provider?.phone || '', email: provider?.email || '', address: provider?.address || '', supportContact: provider?.supportContact || '', isActive: provider ? provider.isActive : true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!form.name.trim()) return setError('Enter the insurance company name.');
    if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return setError('Enter a valid email address.');

    setBusy(true);

    try {
      const body = { name: form.name.trim(), code: form.code.trim(), phone: form.phone.trim(), email: form.email.trim(), address: form.address.trim(), supportContact: form.supportContact.trim(), ...(provider ? { isActive: form.isActive } : {}) };
      const res = provider ? await api(`/insurance/providers/${provider.id}`, { method: 'PATCH', body }) : await api('/insurance/providers', { method: 'POST', body });

      toast.success(res.message);
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={provider ? 'Edit insurance provider' : 'Register insurance provider'} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <div className="hms-form-grid">
          <Field label="Company name *"><input value={form.name} onChange={set('name')} maxLength={120} /></Field>
          <Field label="Provider ID"><input value={form.code} onChange={set('code')} maxLength={30} placeholder="e.g. HSI" /></Field>
          <Field label="Phone"><input value={form.phone} onChange={set('phone')} /></Field>
          <Field label="Email"><input type="email" value={form.email} onChange={set('email')} /></Field>
          <Field label="Support contact" wide><input value={form.supportContact} onChange={set('supportContact')} placeholder="Name and number of the claims desk" /></Field>
          <Field label="Address" wide><textarea value={form.address} onChange={set('address')} /></Field>
          {provider && (
            <Field label="Status"><select value={String(form.isActive)} onChange={event => setForm(previous => ({ ...previous, isActive: event.target.value === 'true' }))}><option value="true">Active</option><option value="false">Inactive</option></select></Field>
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

function ProvidersTab() {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState(undefined);
  const query = useDebounced(search);
  const list = useAsync(() => api('/insurance/providers', { params: { search: query, includeInactive: 'true' } }).then(res => res.data), [query]);
  const rows = list.data || [];

  return (
    <Panel flush>
      <div className="hms-panel-body">
        <div className="hms-toolbar">
          <SearchBox value={search} onChange={setSearch} placeholder="Search providers" />
          {can('insurance:manage') && <button type="button" className="hms-btn primary" onClick={() => setDialog(null)}>+ Register provider</button>}
        </div>
        <ErrorBanner error={list.error} onRetry={list.reload} />
      </div>

      {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? <EmptyState title="No insurance providers" hint="Register the companies your hospital works with." /> : (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>Provider</th><th>ID</th><th>Contact</th><th>Support</th><th className="num">Policies</th><th>Status</th><th /></tr></thead>
            <tbody>
              {rows.map(item => (
                <tr key={item.id}>
                  <td><strong>{item.name}</strong>{item.address && <><br /><small className="hms-muted">{item.address}</small></>}</td>
                  <td>{item.code || '—'}</td>
                  <td>{item.phone || '—'}<br /><small className="hms-muted">{item.email}</small></td>
                  <td>{item.supportContact || '—'}</td>
                  <td className="num">{item._count?.policies ?? 0}</td>
                  <td><Badge value={item.isActive ? 'ACTIVE' : 'INACTIVE'} /></td>
                  <td className="actions">{can('insurance:manage') && <button type="button" className="hms-btn small ghost" onClick={() => setDialog(item)}>Edit</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {dialog !== undefined && <ProviderModal provider={dialog} onClose={() => setDialog(undefined)} onSaved={() => { setDialog(undefined); list.reload(); }} />}
    </Panel>
  );
}

// ---- Policies ------------------------------------------------------------------------------------

export function PolicyModal({ patient: presetPatient, onClose, onSaved }) {
  const { toast } = useFeedback();
  const providers = useAsync(() => api('/insurance/providers').then(res => res.data), []);
  const [patient, setPatient] = useState(presetPatient || null);
  const [form, setForm] = useState({ providerId: '', policyNumber: '', memberId: '', planName: '', policyholderName: presetPatient ? fullName(presetPatient) : '', relationship: 'SELF', validFrom: '', validTo: '', sumInsured: '', coverageAmount: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!patient) return setError('Select a patient.');
    if (!form.providerId) return setError('Select the insurance provider.');
    if (!form.policyNumber.trim()) return setError('Enter the policy number.');
    if (!form.policyholderName.trim()) return setError('Enter the policyholder name.');
    if (form.validFrom && form.validTo && form.validTo < form.validFrom) return setError('The expiry date cannot be before the start date.');
    if (form.sumInsured !== '' && form.coverageAmount !== '' && Number(form.coverageAmount) > Number(form.sumInsured)) return setError('The coverage amount cannot be more than the sum insured.');

    setBusy(true);

    try {
      const res = await api('/insurance/policies', {
        method: 'POST',
        body: {
          patientId: patient.id, providerId: form.providerId, policyNumber: form.policyNumber.trim(), memberId: form.memberId.trim(), planName: form.planName.trim(),
          policyholderName: form.policyholderName.trim(), relationship: form.relationship, validFrom: form.validFrom || undefined, validTo: form.validTo || undefined,
          sumInsured: asNumber(form.sumInsured), coverageAmount: asNumber(form.coverageAmount)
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
    <Modal title="Register insurance policy" onClose={onClose} size="large">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <ErrorBanner error={providers.error} onRetry={providers.reload} />
        <div className="hms-form-grid">
          <Field label="Patient *" wide><PatientPicker value={patient} onSelect={value => { setPatient(value); if (value) setForm(previous => ({ ...previous, policyholderName: previous.policyholderName || fullName(value) })); }} disabled={Boolean(presetPatient)} /></Field>
          <Field label="Insurance provider *">
            <select value={form.providerId} onChange={set('providerId')}>
              <option value="">{providers.loading ? 'Loading…' : (providers.data || []).length ? 'Select a provider' : 'No providers registered'}</option>
              {(providers.data || []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
          <Field label="Plan name"><input value={form.planName} onChange={set('planName')} /></Field>
          <Field label="Policy number *"><input value={form.policyNumber} onChange={set('policyNumber')} /></Field>
          <Field label="Member ID"><input value={form.memberId} onChange={set('memberId')} /></Field>
          <Field label="Policyholder name *"><input value={form.policyholderName} onChange={set('policyholderName')} /></Field>
          <Field label="Relationship to patient"><select value={form.relationship} onChange={set('relationship')}>{RELATIONS.map(item => <option key={item} value={item}>{label(item)}</option>)}</select></Field>
          <Field label="Policy start date"><input type="date" value={form.validFrom} onChange={set('validFrom')} /></Field>
          <Field label="Policy expiry date"><input type="date" value={form.validTo} onChange={set('validTo')} /></Field>
          <Field label="Sum insured"><input type="number" min="0" step="0.01" value={form.sumInsured} onChange={set('sumInsured')} /></Field>
          <Field label="Coverage amount" hint="Remaining coverage is worked out from approved claims"><input type="number" min="0" step="0.01" value={form.coverageAmount} onChange={set('coverageAmount')} /></Field>
        </div>
        <p className="hms-muted">Upload the insurance card from the policy record after saving.</p>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Register policy'}</button>
        </div>
      </form>
    </Modal>
  );
}

function VerificationForm({ policyId, onSaved }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({ isPolicyValid: true, coverageAvailable: true, isEligible: true, notes: '' });
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);

    try {
      const res = await api(`/insurance/policies/${policyId}/verifications`, { method: 'POST', body: { ...form, notes: form.notes.trim() } });

      toast.success(`${res.message} ${res.data.note}`);
      setForm(previous => ({ ...previous, notes: '' }));
      onSaved();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  const yesNo = key => (
    <Field label={{ isPolicyValid: 'Policy valid?', coverageAvailable: 'Coverage available?', isEligible: 'Patient eligible?' }[key]}>
      <select value={String(form[key])} onChange={event => setForm(previous => ({ ...previous, [key]: event.target.value === 'true' }))}><option value="true">Yes</option><option value="false">No</option></select>
    </Field>
  );

  return (
    <form onSubmit={submit} className="hms-inline-form">
      {yesNo('isPolicyValid')}{yesNo('coverageAvailable')}{yesNo('isEligible')}
      <Field label="Verification notes"><input value={form.notes} maxLength={1000} onChange={event => setForm(previous => ({ ...previous, notes: event.target.value }))} placeholder="Who confirmed it, and how" /></Field>
      <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Record verification'}</button>
    </form>
  );
}

function PolicyDetail({ policyId, onClose, onChanged }) {
  const { can } = useAuth();
  const state = useAsync(() => api(`/insurance/policies/${policyId}`).then(res => res.data), [policyId]);
  const [tab, setTab] = useState('overview');
  const policy = state.data;

  return (
    <Modal title={policy ? `Policy ${policy.policyNumber}` : 'Policy'} onClose={onClose} size="large">
      {state.loading && !policy ? <Spinner /> : <ErrorBanner error={state.error} onRetry={state.reload} />}

      {policy && (
        <>
          <Tabs value={tab} onChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'verify', label: 'Eligibility' }, { value: 'documents', label: 'Insurance card & documents' }]} />

          {tab === 'overview' && (
            <>
              <dl className="hms-details">
                <div><dt>Patient</dt><dd>{fullName(policy.patient)} · {policy.patient.uhid}</dd></div>
                <div><dt>Provider</dt><dd>{policy.provider?.name}</dd></div>
                <div><dt>Status</dt><dd><StatusBadge value={policy.status} /></dd></div>
                <div><dt>Plan</dt><dd>{policy.planName || '—'}</dd></div>
                <div><dt>Member ID</dt><dd>{policy.memberId || '—'}</dd></div>
                <div><dt>Policyholder</dt><dd>{policy.policyholderName || '—'} ({label(policy.relationship || 'SELF')})</dd></div>
                <div><dt>Valid</dt><dd>{formatDate(policy.validFrom)} – {formatDate(policy.validTo)}</dd></div>
                <div><dt>Sum insured</dt><dd>{money(policy.sumInsured)}</dd></div>
                <div><dt>Coverage amount</dt><dd>{money(policy.coverageAmount)}</dd></div>
                <div><dt>Approved to date</dt><dd>{money(policy.approvedToDate)}</dd></div>
                <div><dt>Remaining coverage</dt><dd><strong>{money(policy.remainingCoverage)}</strong></dd></div>
              </dl>

              <h4 style={{ margin: '18px 0 8px' }}>Claims on this policy</h4>
              {policy.claims.length === 0 ? <p className="hms-muted">No claims yet.</p> : (
                <div className="hms-table-wrap">
                  <table className="hms-table">
                    <thead><tr><th>Claim no.</th><th>Invoice</th><th className="num">Claimed</th><th>Status</th></tr></thead>
                    <tbody>{policy.claims.map(item => <tr key={item.id}><td>{item.claimNumber}</td><td>{item.invoiceNumber}</td><td className="num">{money(item.claimedAmount)}</td><td><StatusBadge value={item.status} /></td></tr>)}</tbody>
                  </table>
                </div>
              )}
              <h4 style={{ margin: '18px 0 8px' }}>Pre-authorizations</h4>
              {policy.preAuthorizations.length === 0 ? <p className="hms-muted">None.</p> : (
                <div className="hms-table-wrap">
                  <table className="hms-table">
                    <thead><tr><th>Pre-auth no.</th><th className="num">Requested</th><th>Status</th></tr></thead>
                    <tbody>{policy.preAuthorizations.map(item => <tr key={item.id}><td>{item.preAuthNumber}</td><td className="num">{money(item.requestedAmount)}</td><td><StatusBadge value={item.status} /></td></tr>)}</tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {tab === 'verify' && (
            <>
              <p className="hms-muted">Record what the insurer confirmed (phone, portal, or letter). This system does not contact insurers, so nothing here is a live check.</p>
              {can('insurance:manage') && <VerificationForm policyId={policy.id} onSaved={() => { state.reload(); onChanged(); }} />}
              <h4 style={{ margin: '18px 0 8px' }}>Verification history</h4>
              {policy.verifications.length === 0 ? <EmptyState title="Not verified yet" /> : (
                <div className="hms-table-wrap">
                  <table className="hms-table">
                    <thead><tr><th>When</th><th>Valid</th><th>Coverage</th><th>Eligible</th><th>By</th><th>Notes</th></tr></thead>
                    <tbody>
                      {policy.verifications.map(item => (
                        <tr key={item.id}><td>{formatDateTime(item.verifiedAt)}</td><td>{item.isPolicyValid ? 'Yes' : 'No'}</td><td>{item.coverageAvailable ? 'Yes' : 'No'}</td><td>{item.isEligible ? 'Yes' : 'No'}</td><td>{item.verifiedBy || '—'}</td><td>{item.notes || '—'}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {tab === 'documents' && <DocumentsPanel patientId={policy.patient.id} patientInsuranceId={policy.id} categories={INSURANCE_CATEGORIES} defaultCategory="INSURANCE_DOCUMENT" />}
        </>
      )}
    </Modal>
  );
}

function PoliciesTab() {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState(null);
  const query = useDebounced(search);
  const list = useAsync(() => api('/insurance/policies', { params: { page, limit: 12, search: query, status } }), [page, query, status]);
  const rows = list.data?.data || [];

  return (
    <Panel flush>
      <div className="hms-panel-body">
        <div className="hms-toolbar">
          <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search patient, UHID, policy or member ID" />
          <select className="hms-input" style={{ width: 'auto' }} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} aria-label="Filter by status">
            <option value="">All policies</option>{['ACTIVE', 'EXPIRED', 'CANCELLED', 'SUSPENDED'].map(item => <option key={item} value={item}>{label(item)}</option>)}
          </select>
          {can('insurance:manage') && <button type="button" className="hms-btn primary" onClick={() => setCreating(true)}>+ Register policy</button>}
        </div>
        <ErrorBanner error={list.error} onRetry={list.reload} />
      </div>

      {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? <EmptyState title={query || status ? 'No policies match' : 'No policies registered'} /> : (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>Policy</th><th>Patient</th><th>Provider</th><th>Valid until</th><th className="num">Remaining coverage</th><th>Status</th><th /></tr></thead>
            <tbody>
              {rows.map(item => (
                <tr key={item.id}>
                  <td><button type="button" className="hms-link" onClick={() => setOpenId(item.id)}>{item.policyNumber}</button><br /><small className="hms-muted">{item.planName || ''}</small></td>
                  <td>{fullName(item.patient)}<br /><small className="hms-muted">{item.patient.uhid}</small></td>
                  <td>{item.provider?.name}</td>
                  <td>{formatDate(item.validTo)}</td>
                  <td className="num">{money(item.remainingCoverage)}</td>
                  <td><StatusBadge value={item.status} /></td>
                  <td className="actions"><button type="button" className="hms-btn small ghost" onClick={() => setOpenId(item.id)}>Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination pagination={list.data?.pagination} onPage={setPage} />

      {creating && <PolicyModal onClose={() => setCreating(false)} onSaved={policy => { setCreating(false); list.reload(); setOpenId(policy.id); }} />}
      {openId && <PolicyDetail policyId={openId} onClose={() => { setOpenId(null); list.reload(); }} onChanged={list.reload} />}
    </Panel>
  );
}

// ---- Pre-authorizations -----------------------------------------------------------------------------

function PreAuthModal({ onClose, onSaved }) {
  const { toast } = useFeedback();
  const [patient, setPatient] = useState(null);
  const policies = useAsync(() => (patient ? api('/insurance/policies', { params: { patientId: patient.id, status: 'ACTIVE', limit: 50 } }).then(res => res.data) : Promise.resolve([])), [patient?.id]);
  const admissions = useAsync(() => (patient ? api('/admissions', { params: { search: patient.uhid, limit: 20 } }).then(res => res.data).catch(() => []) : Promise.resolve([])), [patient?.id]);
  const [form, setForm] = useState({ patientInsuranceId: '', admissionId: '', requestedTreatment: '', estimatedCost: '', requestedAmount: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!patient) return setError('Select a patient.');
    if (!form.patientInsuranceId) return setError('Select an active policy.');
    if (!form.requestedTreatment.trim()) return setError('Describe the requested treatment.');
    if (!(Number(form.estimatedCost) > 0)) return setError('Enter the estimated treatment cost.');
    if (!(Number(form.requestedAmount) > 0)) return setError('Enter the requested amount.');
    if (Number(form.requestedAmount) > Number(form.estimatedCost)) return setError('The requested amount cannot be more than the estimated cost.');

    setBusy(true);

    try {
      const res = await api('/insurance/preauths', {
        method: 'POST',
        body: { patientId: patient.id, patientInsuranceId: form.patientInsuranceId, admissionId: form.admissionId || undefined, requestedTreatment: form.requestedTreatment.trim(), estimatedCost: Number(form.estimatedCost), requestedAmount: Number(form.requestedAmount) }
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
    <Modal title="New pre-authorization request" onClose={onClose} size="large">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <div className="hms-form-grid">
          <Field label="Patient *" wide><PatientPicker value={patient} onSelect={value => { setPatient(value); setForm(previous => ({ ...previous, patientInsuranceId: '', admissionId: '' })); }} /></Field>
          <Field label="Insurance policy *" hint={patient && !policies.loading && (policies.data || []).length === 0 ? 'This patient has no active policy. Register one first.' : undefined}>
            <select value={form.patientInsuranceId} onChange={set('patientInsuranceId')} disabled={!patient}>
              <option value="">{!patient ? 'Select a patient first' : policies.loading ? 'Loading…' : 'Select a policy'}</option>
              {(policies.data || []).map(item => <option key={item.id} value={item.id}>{item.provider?.name} · {item.policyNumber}</option>)}
            </select>
          </Field>
          <Field label="Admission (optional)">
            <select value={form.admissionId} onChange={set('admissionId')} disabled={!patient}>
              <option value="">Not linked</option>
              {(admissions.data || []).filter(item => item.patient.id === patient?.id).map(item => <option key={item.id} value={item.id}>{item.admissionNumber} · {formatDate(item.admittedAt)}</option>)}
            </select>
          </Field>
          <Field label="Requested treatment *" wide><textarea value={form.requestedTreatment} maxLength={500} onChange={set('requestedTreatment')} /></Field>
          <Field label="Estimated treatment cost *"><input type="number" min="0" step="0.01" value={form.estimatedCost} onChange={set('estimatedCost')} /></Field>
          <Field label="Requested amount *"><input type="number" min="0" step="0.01" value={form.requestedAmount} onChange={set('requestedAmount')} /></Field>
        </div>
        <p className="hms-muted">The request is saved as a draft. Supporting medical documents can be attached from the request record. Submitting it to the insurer happens outside this system.</p>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Create request'}</button>
        </div>
      </form>
    </Modal>
  );
}

function PreAuthDetail({ id, onClose, onChanged }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const state = useAsync(() => api(`/insurance/preauths/${id}`).then(res => res.data), [id]);
  const [tab, setTab] = useState('overview');
  const [step, setStep] = useState(null);
  const [form, setForm] = useState({ note: '', authorizationReference: '', approvedAmount: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const item = state.data;

  async function apply(event) {
    event.preventDefault();
    setError('');
    setBusy(true);

    try {
      const res = await api(`/insurance/preauths/${id}/status`, { method: 'POST', body: { status: step, note: form.note.trim(), authorizationReference: form.authorizationReference.trim(), approvedAmount: asNumber(form.approvedAmount) } });

      toast.success(res.message);
      setStep(null);
      setForm({ note: '', authorizationReference: '', approvedAmount: '' });
      state.reload();
      onChanged();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const decision = ['APPROVED', 'PARTIALLY_APPROVED'].includes(step);

  return (
    <Modal title={item ? `Pre-authorization ${item.preAuthNumber}` : 'Pre-authorization'} onClose={onClose} size="large">
      {state.loading && !item ? <Spinner /> : <ErrorBanner error={state.error} onRetry={state.reload} />}

      {item && (
        <>
          <Tabs value={tab} onChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'documents', label: `Supporting documents (${item.documents.length})` }]} />

          {tab === 'overview' && (
            <>
              <dl className="hms-details">
                <div><dt>Patient</dt><dd>{fullName(item.patient)} · {item.patient.uhid}</dd></div>
                <div><dt>Status</dt><dd><StatusBadge value={item.status} /></dd></div>
                <div><dt>Policy</dt><dd>{item.provider?.name} · {item.policyNumber}</dd></div>
                <div><dt>Admission</dt><dd>{item.admission?.admissionNumber || '—'}</dd></div>
                <div><dt>Estimated cost</dt><dd>{money(item.estimatedCost)}</dd></div>
                <div><dt>Requested amount</dt><dd>{money(item.requestedAmount)}</dd></div>
                <div><dt>Approved amount</dt><dd>{money(item.approvedAmount)}</dd></div>
                <div><dt>Authorization reference</dt><dd>{item.authorizationReference || '—'}</dd></div>
                <div><dt>Requested</dt><dd>{formatDateTime(item.requestedAt)}</dd></div>
                <div><dt>Decided</dt><dd>{item.decidedAt ? formatDateTime(item.decidedAt) : '—'}</dd></div>
                <div style={{ gridColumn: '1 / -1' }}><dt>Requested treatment</dt><dd>{item.requestedTreatment}</dd></div>
                {item.decisionNotes && <div style={{ gridColumn: '1 / -1' }}><dt>Decision notes</dt><dd>{item.decisionNotes}</dd></div>}
              </dl>

              <h4 style={{ margin: '18px 0 8px' }}>History</h4>
              <div className="hms-table-wrap">
                <table className="hms-table">
                  <thead><tr><th>When</th><th>Status</th><th>Note</th><th>By</th></tr></thead>
                  <tbody>{item.events.map(event => <tr key={event.id}><td>{formatDateTime(event.at)}</td><td><StatusBadge value={event.status} /></td><td>{event.note || '—'}</td><td>{event.by || '—'}</td></tr>)}</tbody>
                </table>
              </div>

              {can('insurance:manage') && item.nextStatuses.length > 0 && !step && (
                <div className="hms-modal-actions" style={{ flexWrap: 'wrap' }}>
                  {item.nextStatuses.map(next => <button key={next} type="button" className={`hms-btn ${next === 'REJECTED' ? 'danger-ghost' : 'ghost'}`} onClick={() => { setStep(next); setError(''); setForm({ note: '', authorizationReference: item.authorizationReference || '', approvedAmount: next === 'APPROVED' ? String(item.requestedAmount) : '' }); }}>{label(next)}</button>)}
                </div>
              )}

              {step && (
                <form onSubmit={apply} noValidate style={{ marginTop: 16 }}>
                  <h4 style={{ margin: '0 0 8px' }}>Move to: {label(step)}</h4>
                  {error && <div className="hms-error" role="alert">{error}</div>}
                  <div className="hms-form-grid">
                    {decision && <Field label="Authorization reference *"><input value={form.authorizationReference} onChange={event => setForm({ ...form, authorizationReference: event.target.value })} placeholder="Reference given by the insurer" /></Field>}
                    {decision && <Field label="Approved amount *"><input type="number" min="0" step="0.01" value={form.approvedAmount} onChange={event => setForm({ ...form, approvedAmount: event.target.value })} /></Field>}
                    <Field label={step === 'REJECTED' ? 'Reason *' : 'Note'} wide><input value={form.note} maxLength={1000} onChange={event => setForm({ ...form, note: event.target.value })} /></Field>
                  </div>
                  <div className="hms-modal-actions">
                    <button type="button" className="hms-btn ghost" onClick={() => setStep(null)}>Back</button>
                    <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Confirm'}</button>
                  </div>
                </form>
              )}
            </>
          )}

          {tab === 'documents' && <DocumentsPanel patientId={item.patient.id} preAuthorizationId={item.id} categories={INSURANCE_CATEGORIES} defaultCategory="MEDICAL_REPORT" />}
        </>
      )}
    </Modal>
  );
}

function PreAuthsTab() {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState(null);
  const query = useDebounced(search);
  const list = useAsync(() => api('/insurance/preauths', { params: { page, limit: 12, search: query, status } }), [page, query, status]);
  const rows = list.data?.data || [];

  return (
    <Panel flush>
      <div className="hms-panel-body">
        <div className="hms-toolbar">
          <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search patient, request or authorization number" />
          <select className="hms-input" style={{ width: 'auto' }} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} aria-label="Filter by status">
            <option value="">All statuses</option>{PREAUTH_STATUSES.map(item => <option key={item} value={item}>{label(item)}</option>)}
          </select>
          {can('insurance:manage') && <button type="button" className="hms-btn primary" onClick={() => setCreating(true)}>+ New request</button>}
        </div>
        <ErrorBanner error={list.error} onRetry={list.reload} />
      </div>

      {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? <EmptyState title={query || status ? 'No requests match' : 'No pre-authorization requests'} /> : (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>Request</th><th>Patient</th><th>Provider</th><th>Treatment</th><th className="num">Requested</th><th className="num">Approved</th><th>Status</th><th /></tr></thead>
            <tbody>
              {rows.map(item => (
                <tr key={item.id}>
                  <td><button type="button" className="hms-link" onClick={() => setOpenId(item.id)}>{item.preAuthNumber}</button><br /><small className="hms-muted">{item.authorizationReference || formatDate(item.requestedAt)}</small></td>
                  <td>{fullName(item.patient)}<br /><small className="hms-muted">{item.patient.uhid}</small></td>
                  <td>{item.provider?.name}</td>
                  <td>{item.requestedTreatment}</td>
                  <td className="num">{money(item.requestedAmount)}</td>
                  <td className="num">{money(item.approvedAmount)}</td>
                  <td><StatusBadge value={item.status} /></td>
                  <td className="actions"><button type="button" className="hms-btn small ghost" onClick={() => setOpenId(item.id)}>Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination pagination={list.data?.pagination} onPage={setPage} />

      {creating && <PreAuthModal onClose={() => setCreating(false)} onSaved={item => { setCreating(false); list.reload(); setOpenId(item.id); }} />}
      {openId && <PreAuthDetail id={openId} onClose={() => { setOpenId(null); list.reload(); }} onChanged={list.reload} />}
    </Panel>
  );
}

// ---- Claims ------------------------------------------------------------------------------------------

function ClaimModal({ onClose, onSaved }) {
  const { toast } = useFeedback();
  const [patient, setPatient] = useState(null);
  const policies = useAsync(() => (patient ? api('/insurance/policies', { params: { patientId: patient.id, status: 'ACTIVE', limit: 50 } }).then(res => res.data) : Promise.resolve([])), [patient?.id]);
  const invoices = useAsync(() => (patient ? api('/billing/invoices', { params: { patientId: patient.id, limit: 50 } }).then(res => res.data).catch(() => []) : Promise.resolve([])), [patient?.id]);
  const [form, setForm] = useState({ patientInsuranceId: '', invoiceId: '', claimedAmount: '', notes: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const invoice = (invoices.data || []).find(item => item.id === form.invoiceId);

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!patient) return setError('Select a patient.');
    if (!form.patientInsuranceId) return setError('Select an active policy.');
    if (!form.invoiceId) return setError('Select the invoice to claim against.');
    if (!(Number(form.claimedAmount) > 0)) return setError('Enter the claimed amount.');
    if (invoice && Number(form.claimedAmount) > Number(invoice.total)) return setError('The claim cannot be more than the invoice total.');

    setBusy(true);

    try {
      const res = await api('/insurance/claims', { method: 'POST', body: { patientInsuranceId: form.patientInsuranceId, invoiceId: form.invoiceId, claimedAmount: Number(form.claimedAmount), notes: form.notes.trim() } });

      toast.success(res.message);
      onSaved(res.data);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const usable = (invoices.data || []).filter(item => ['ISSUED', 'PARTIALLY_PAID'].includes(item.status));

  return (
    <Modal title="New insurance claim" onClose={onClose} size="large">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <div className="hms-form-grid">
          <Field label="Patient *" wide><PatientPicker value={patient} onSelect={value => { setPatient(value); setForm(previous => ({ ...previous, patientInsuranceId: '', invoiceId: '', claimedAmount: '' })); }} /></Field>
          <Field label="Insurance policy *">
            <select value={form.patientInsuranceId} onChange={event => setForm({ ...form, patientInsuranceId: event.target.value })} disabled={!patient}>
              <option value="">{!patient ? 'Select a patient first' : policies.loading ? 'Loading…' : (policies.data || []).length ? 'Select a policy' : 'No active policy'}</option>
              {(policies.data || []).map(item => <option key={item.id} value={item.id}>{item.provider?.name} · {item.policyNumber} · {money(item.remainingCoverage)} left</option>)}
            </select>
          </Field>
          <Field label="Invoice *" hint="Issued invoices that are not fully paid">
            <select value={form.invoiceId} onChange={event => { const chosen = usable.find(item => item.id === event.target.value); setForm({ ...form, invoiceId: event.target.value, claimedAmount: chosen ? String(chosen.balance) : '' }); }} disabled={!patient}>
              <option value="">{!patient ? 'Select a patient first' : invoices.loading ? 'Loading…' : usable.length ? 'Select an invoice' : 'No open invoices'}</option>
              {usable.map(item => <option key={item.id} value={item.id}>{item.invoiceNumber} · total {money(item.total)} · balance {money(item.balance)}</option>)}
            </select>
          </Field>
          <Field label="Amount claimed *"><input type="number" min="0" step="0.01" value={form.claimedAmount} onChange={event => setForm({ ...form, claimedAmount: event.target.value })} /></Field>
          <Field label="Notes" wide><textarea value={form.notes} maxLength={1000} onChange={event => setForm({ ...form, notes: event.target.value })} /></Field>
        </div>
        <p className="hms-muted">The claim starts as a draft. This hospital system tracks the claim internally; sending it to the insurer needs an authorised insurer integration or portal.</p>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Create claim'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ClaimDetail({ id, onClose, onChanged }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const state = useAsync(() => api(`/insurance/claims/${id}`).then(res => res.data), [id]);
  const [tab, setTab] = useState('overview');
  const [step, setStep] = useState(null);
  const [form, setForm] = useState({ note: '', approvedAmount: '', rejectionReason: '' });
  const [pay, setPay] = useState({ amount: '', transactionReference: '', paymentMode: 'NEFT', details: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const claim = state.data;
  const manage = can('insurance:manage');

  const done = message => { toast.success(message); state.reload(); onChanged(); };

  async function applyStatus(event) {
    event.preventDefault();
    setError('');
    setBusy(true);

    try {
      const res = await api(`/insurance/claims/${id}/status`, { method: 'POST', body: { status: step, note: form.note.trim(), approvedAmount: asNumber(form.approvedAmount), rejectionReason: form.rejectionReason.trim() } });

      setStep(null);
      done(res.message);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function settle(event) {
    event.preventDefault();
    setError('');

    if (!(Number(pay.amount) > 0)) return setError('Enter the amount received.');
    if (Number(pay.amount) > claim.amountPending) return setError(`The amount exceeds the pending insurance payment of ${money(claim.amountPending)}.`);
    if (!pay.transactionReference.trim()) return setError('Enter the transaction reference.');

    setBusy(true);

    try {
      const res = await api(`/insurance/claims/${id}/settlements`, { method: 'POST', body: { amount: Number(pay.amount), transactionReference: pay.transactionReference.trim(), paymentMode: pay.paymentMode, details: pay.details.trim() } });

      setPay({ amount: '', transactionReference: '', paymentMode: 'NEFT', details: '' });
      done(res.message);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={claim ? `Claim ${claim.claimNumber}` : 'Claim'} onClose={onClose} size="large">
      {state.loading && !claim ? <Spinner /> : <ErrorBanner error={state.error} onRetry={state.reload} />}

      {claim && (
        <>
          <Tabs value={tab} onChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'settlement', label: `Settlement (${claim.settlements.length})` }, { value: 'documents', label: `Documents (${claim.documents.length})` }]} />

          {tab === 'overview' && (
            <>
              <dl className="hms-details">
                <div><dt>Patient</dt><dd>{fullName(claim.patient)} · {claim.patient.uhid}</dd></div>
                <div><dt>Status</dt><dd><StatusBadge value={claim.status} /></dd></div>
                <div><dt>Provider / policy</dt><dd>{claim.provider?.name} · {claim.policyNumber}</dd></div>
                <div><dt>Invoice</dt><dd>{claim.invoice.invoiceNumber}</dd></div>
                <div><dt>Admission</dt><dd>{claim.admission?.admissionNumber || '—'}</dd></div>
                <div><dt>Discharge</dt><dd>{claim.discharge ? formatDate(claim.discharge.dischargedAt) : '—'}</dd></div>
                <div><dt>Pre-authorization</dt><dd>{claim.preAuthorization?.preAuthNumber || '—'}</dd></div>
                <div><dt>Total hospital bill</dt><dd>{money(claim.totalBill)}</dd></div>
                <div><dt>Amount claimed</dt><dd>{money(claim.claimedAmount)}</dd></div>
                <div><dt>Approved amount</dt><dd>{money(claim.approvedAmount)}</dd></div>
                <div><dt>Rejected amount</dt><dd>{money(claim.rejectedAmount)}</dd></div>
                <div><dt>Patient payable{claim.patientPayableIsProvisional ? ' (provisional)' : ''}</dt><dd>{money(claim.patientPayable)}</dd></div>
                <div><dt>Submitted</dt><dd>{claim.submittedAt ? formatDateTime(claim.submittedAt) : '—'}</dd></div>
                <div><dt>Settled</dt><dd>{claim.settledAt ? formatDateTime(claim.settledAt) : '—'}</dd></div>
                {claim.rejectionReason && <div style={{ gridColumn: '1 / -1' }}><dt>Rejection reason</dt><dd>{claim.rejectionReason}</dd></div>}
                {claim.notes && <div style={{ gridColumn: '1 / -1' }}><dt>Notes</dt><dd>{claim.notes}</dd></div>}
              </dl>

              <h4 style={{ margin: '18px 0 8px' }}>Status history</h4>
              <div className="hms-table-wrap">
                <table className="hms-table">
                  <thead><tr><th>When</th><th>Status</th><th>Note</th><th>By</th></tr></thead>
                  <tbody>{claim.events.map(event => <tr key={event.id}><td>{formatDateTime(event.at)}</td><td><StatusBadge value={event.status} /></td><td>{event.note || '—'}</td><td>{event.by || '—'}</td></tr>)}</tbody>
                </table>
              </div>

              {manage && claim.nextStatuses.length > 0 && !step && (
                <div className="hms-modal-actions" style={{ flexWrap: 'wrap' }}>
                  {claim.nextStatuses.map(next => <button key={next} type="button" className={`hms-btn ${next === 'REJECTED' ? 'danger-ghost' : 'ghost'}`} onClick={() => { setStep(next); setError(''); setForm({ note: '', approvedAmount: next === 'APPROVED' ? String(claim.claimedAmount) : '', rejectionReason: '' }); }}>{label(next)}</button>)}
                </div>
              )}

              {step && (
                <form onSubmit={applyStatus} noValidate style={{ marginTop: 16 }}>
                  <h4 style={{ margin: '0 0 8px' }}>Move to: {label(step)}</h4>
                  {error && <div className="hms-error" role="alert">{error}</div>}
                  <div className="hms-form-grid">
                    {['APPROVED', 'PARTIALLY_APPROVED'].includes(step) && <Field label="Approved amount *" hint={step === 'APPROVED' ? `Full approval: ${money(claim.claimedAmount)}` : `Less than ${money(claim.claimedAmount)}`}><input type="number" min="0" step="0.01" value={form.approvedAmount} onChange={event => setForm({ ...form, approvedAmount: event.target.value })} /></Field>}
                    {step === 'REJECTED' && <Field label="Rejection reason *" wide><input value={form.rejectionReason} maxLength={500} onChange={event => setForm({ ...form, rejectionReason: event.target.value })} /></Field>}
                    <Field label="Note" wide><input value={form.note} maxLength={1000} onChange={event => setForm({ ...form, note: event.target.value })} /></Field>
                  </div>
                  <div className="hms-modal-actions">
                    <button type="button" className="hms-btn ghost" onClick={() => setStep(null)}>Back</button>
                    <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Confirm'}</button>
                  </div>
                </form>
              )}
            </>
          )}

          {tab === 'settlement' && (
            <>
              <dl className="hms-details">
                <div><dt>Approved</dt><dd>{money(claim.approvedAmount)}</dd></div>
                <div><dt>Received</dt><dd>{money(claim.amountReceived)}</dd></div>
                <div><dt>Pending from insurer</dt><dd><strong>{money(claim.amountPending)}</strong></dd></div>
                <div><dt>Invoice balance</dt><dd>{money(claim.invoice.total - claim.invoice.amountPaid)}</dd></div>
              </dl>

              {manage && ['APPROVED', 'PARTIALLY_APPROVED'].includes(claim.status) && (
                <form onSubmit={settle} noValidate style={{ marginTop: 16 }}>
                  <h4 style={{ margin: '0 0 8px' }}>Record insurance payment received</h4>
                  {error && <div className="hms-error" role="alert">{error}</div>}
                  <div className="hms-form-grid">
                    <Field label="Amount received *"><input type="number" min="0" step="0.01" value={pay.amount} onChange={event => setPay({ ...pay, amount: event.target.value })} /></Field>
                    <Field label="Transaction reference *"><input value={pay.transactionReference} onChange={event => setPay({ ...pay, transactionReference: event.target.value })} placeholder="UTR / cheque number" /></Field>
                    <Field label="Payment mode"><select value={pay.paymentMode} onChange={event => setPay({ ...pay, paymentMode: event.target.value })}>{['NEFT', 'RTGS', 'UPI', 'CHEQUE', 'OTHER'].map(item => <option key={item}>{item}</option>)}</select></Field>
                    <Field label="Payment details"><input value={pay.details} maxLength={500} onChange={event => setPay({ ...pay, details: event.target.value })} /></Field>
                  </div>
                  <p className="hms-muted">The amount is also posted to the invoice as an insurance payment.</p>
                  <div className="hms-modal-actions"><button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Record payment'}</button></div>
                </form>
              )}

              <h4 style={{ margin: '18px 0 8px' }}>Payments received</h4>
              {claim.settlements.length === 0 ? <EmptyState title="No insurance payment recorded yet" /> : (
                <div className="hms-table-wrap">
                  <table className="hms-table">
                    <thead><tr><th>Received</th><th>Reference</th><th>Mode</th><th className="num">Amount</th><th>Recorded by</th></tr></thead>
                    <tbody>{claim.settlements.map(item => <tr key={item.id}><td>{formatDateTime(item.receivedAt)}</td><td>{item.transactionReference}</td><td>{item.paymentMode || '—'}</td><td className="num">{money(item.amount)}</td><td>{item.recordedBy || '—'}</td></tr>)}</tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {tab === 'documents' && <DocumentsPanel patientId={claim.patient.id} claimId={claim.id} categories={INSURANCE_CATEGORIES} defaultCategory="INSURANCE_CLAIM" />}
        </>
      )}
    </Modal>
  );
}

function ClaimsTab() {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState(null);
  const query = useDebounced(search);
  const list = useAsync(() => api('/insurance/claims', { params: { page, limit: 12, search: query, status } }), [page, query, status]);
  const rows = list.data?.data || [];

  return (
    <Panel flush>
      <div className="hms-panel-body">
        <div className="hms-toolbar">
          <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search claim, invoice, policy or patient" />
          <select className="hms-input" style={{ width: 'auto' }} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} aria-label="Filter by status">
            <option value="">All statuses</option>{CLAIM_STATUSES.map(item => <option key={item} value={item}>{label(item)}</option>)}
          </select>
          {can('insurance:manage') && <button type="button" className="hms-btn primary" onClick={() => setCreating(true)}>+ New claim</button>}
        </div>
        <ErrorBanner error={list.error} onRetry={list.reload} />
      </div>

      {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? <EmptyState title={query || status ? 'No claims match' : 'No insurance claims yet'} /> : (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>Claim</th><th>Patient</th><th>Provider</th><th>Invoice</th><th className="num">Claimed</th><th className="num">Approved</th><th className="num">Pending</th><th>Status</th><th /></tr></thead>
            <tbody>
              {rows.map(item => (
                <tr key={item.id}>
                  <td><button type="button" className="hms-link" onClick={() => setOpenId(item.id)}>{item.claimNumber}</button></td>
                  <td>{fullName(item.patient)}<br /><small className="hms-muted">{item.patient.uhid}</small></td>
                  <td>{item.provider?.name}<br /><small className="hms-muted">{item.policyNumber}</small></td>
                  <td>{item.invoice.invoiceNumber}</td>
                  <td className="num">{money(item.claimedAmount)}</td>
                  <td className="num">{money(item.approvedAmount)}</td>
                  <td className="num">{item.amountPending ? money(item.amountPending) : '—'}</td>
                  <td><StatusBadge value={item.status} /></td>
                  <td className="actions"><button type="button" className="hms-btn small ghost" onClick={() => setOpenId(item.id)}>Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination pagination={list.data?.pagination} onPage={setPage} />

      {creating && <ClaimModal onClose={() => setCreating(false)} onSaved={claim => { setCreating(false); list.reload(); setOpenId(claim.id); }} />}
      {openId && <ClaimDetail id={openId} onClose={() => { setOpenId(null); list.reload(); }} onChanged={list.reload} />}
    </Panel>
  );
}

export default function Insurance() {
  const [tab, setTab] = useState('overview');
  const summary = useAsync(() => api('/insurance/summary').then(res => res.data), []);
  const data = summary.data;
  const loading = summary.loading && !data;

  return (
    <>
      <PageHeader title="Insurance Management" subtitle="Policies, eligibility records, pre-authorizations, claims and settlements" />

      <div className="hms-stats">
        <StatCard label="Total policies" value={data?.totalPolicies ?? 0} hint={`${data?.activePolicies ?? 0} active`} loading={loading} />
        <StatCard label="Pending pre-authorizations" value={data?.pendingPreAuthorizations ?? 0} tone={data?.pendingPreAuthorizations ? 'warning' : 'success'} loading={loading} />
        <StatCard label="Claims submitted" value={data?.claimsSubmitted ?? 0} loading={loading} />
        <StatCard label="Claims under review" value={data?.claimsUnderReview ?? 0} hint="including queries" tone={data?.claimsUnderReview ? 'warning' : ''} loading={loading} />
        <StatCard label="Approved claims" value={data?.claimsApproved ?? 0} tone="success" loading={loading} />
        <StatCard label="Rejected claims" value={data?.claimsRejected ?? 0} tone={data?.claimsRejected ? 'danger' : ''} loading={loading} />
        <StatCard label="Settled claims" value={data?.claimsSettled ?? 0} tone="success" loading={loading} />
        <StatCard label="Pending insurance payments" value={formatMoney(data?.pendingInsurancePayments)} tone={data?.pendingInsurancePayments ? 'warning' : 'success'} loading={loading} />
      </div>
      <ErrorBanner error={summary.error} onRetry={summary.reload} />

      <Tabs
        value={tab}
        onChange={value => { setTab(value); summary.reload(); }}
        tabs={[{ value: 'overview', label: 'Claims' }, { value: 'preauths', label: 'Pre-authorizations' }, { value: 'policies', label: 'Policies' }, { value: 'providers', label: 'Providers' }]}
      />

      {tab === 'overview' && <ClaimsTab />}
      {tab === 'preauths' && <PreAuthsTab />}
      {tab === 'policies' && <PoliciesTab />}
      {tab === 'providers' && <ProvidersTab />}
    </>
  );
}
