import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, formatDateTime, fullName } from '../hooks';
import { triggerNotificationsRefresh } from '../notifications';
import { ErrorBanner, Field, Modal, Spinner, useFeedback } from './ui';

// What the signed-in user may do with critical flags. The server checks the same rules on every request.
export function useCriticalRights() {
  const { user, can } = useAuth();
  const admin = user.role === 'SUPER_ADMIN' || user.role === 'HOSPITAL_ADMIN';

  return {
    read: admin || can('critical:read'),
    mark: admin || can('critical:mark'),
    resolve: admin || can('critical:resolve'),
    resend: admin || can('whatsapp:retry')
  };
}

const WHATSAPP = {
  PENDING: { label: 'WhatsApp queued', tone: 'info' },
  SENT: { label: 'WhatsApp sent', tone: 'warning' },
  DELIVERED: { label: 'WhatsApp delivered', tone: 'success' },
  FAILED: { label: 'WhatsApp failed', tone: 'danger' },
  NOT_CONFIGURED: { label: 'WhatsApp not set up', tone: 'neutral' },
  NO_MOBILE: { label: 'Doctor has no mobile', tone: 'danger' }
};

// The state of the WhatsApp alert to the doctor, in words. `whatsapp` is null when no alert was ever queued.
export function WhatsAppBadge({ whatsapp }) {
  if (!whatsapp) return <span className="hms-badge neutral">No WhatsApp</span>;

  const item = WHATSAPP[whatsapp.status] || { label: whatsapp.status, tone: 'neutral' };
  const detail = [whatsapp.attempts ? `${whatsapp.attempts} attempt${whatsapp.attempts === 1 ? '' : 's'}` : null, whatsapp.status === 'PENDING' && whatsapp.nextRetryAt ? `next try ${formatDateTime(whatsapp.nextRetryAt)}` : null, whatsapp.error].filter(Boolean).join(' · ');

  return <span className={`hms-badge ${item.tone}`} title={detail || undefined}>{item.label}</span>;
}

export function SeverityBadge({ severity }) {
  return <span className={`hms-badge ${severity === 'CRITICAL' ? 'danger' : 'warning'}`}>{severity === 'CRITICAL' ? 'Critical' : 'Warning'}</span>;
}

export function MarkCriticalModal({ admission, flag, onClose, onDone }) {
  const { toast } = useFeedback();
  const editing = Boolean(flag);
  const [form, setForm] = useState({ condition: flag ? flag.condition : '', severity: flag ? flag.severity : 'CRITICAL' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (form.condition.trim().length < 3) return setError('Describe the critical condition.');

    setBusy(true);

    try {
      const res = editing
        ? await api(`/critical/${flag.id}`, { method: 'PATCH', body: { condition: form.condition.trim(), severity: form.severity } })
        : await api('/critical', { method: 'POST', body: { admissionId: admission.id, condition: form.condition.trim(), severity: form.severity } });

      toast.success(res.message);
      triggerNotificationsRefresh();
      onDone(res.data);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={editing ? 'Update critical flag' : `Mark ${fullName(admission.patient)} critical`} onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <Field label="Critical condition *" wide><input value={form.condition} maxLength={200} onChange={event => setForm({ ...form, condition: event.target.value })} placeholder="e.g. Acute chest pain, unstable" /></Field>
        <Field label="Severity">
          <select value={form.severity} onChange={event => setForm({ ...form, severity: event.target.value })}>
            <option value="CRITICAL">Critical</option>
            <option value="WARNING">Warning (needs close watch)</option>
          </select>
        </Field>
        {!editing && <p className="hms-muted" style={{ fontSize: 13 }}>The assigned doctor is alerted on WhatsApp. The message carries only the patient's UHID and bed, never the name or this condition.</p>}
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn danger" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save' : 'Mark critical'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function ResolveCriticalModal({ flag, onClose, onDone }) {
  const { toast } = useFeedback();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');

    try {
      const res = await api(`/critical/${flag.id}/resolve`, { method: 'POST', body: note.trim() ? { note: note.trim() } : {} });

      toast.success(res.message);
      triggerNotificationsRefresh();
      onDone(res.data);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Resolve critical flag for ${fullName(flag.patient)}`} onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <p className="hms-muted">The flag moves to the history. It is kept and cannot be edited afterwards.</p>
        <Field label="Note (optional)" wide><input value={note} maxLength={300} onChange={event => setNote(event.target.value)} placeholder="e.g. Stable for 24 hours" /></Field>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Resolve'}</button>
        </div>
      </form>
    </Modal>
  );
}

export async function resendAlert(flag, toast) {
  try {
    const res = await api(`/critical/${flag.id}/resend-whatsapp`, { method: 'POST' });

    toast.success(res.message);
    triggerNotificationsRefresh();
    return true;
  } catch (err) {
    toast.error(err);
    return false;
  }
}

// The critical status of one admission, with the actions. Shown inside the admission window.
export function CriticalSection({ admission, open, onChanged }) {
  const rights = useCriticalRights();
  const { toast } = useFeedback();
  const [dialog, setDialog] = useState(null);
  const flags = useAsync(() => (rights.read ? api('/critical', { params: { admissionId: admission.id, status: 'all', limit: 20 } }).then(res => res.data || []) : Promise.resolve([])), [admission.id, rights.read]);

  if (!rights.read && !rights.mark) return null;

  const list = flags.data || [];
  const current = list.find(item => !item.resolved);
  const history = list.filter(item => item.resolved);
  const refresh = () => { setDialog(null); flags.reload(); if (onChanged) onChanged(); };

  return (
    <section className={`critical-section ${current ? 'is-critical' : ''}`} aria-label="Critical status">
      <h4 style={{ margin: '20px 0 8px' }}>Critical status</h4>
      <ErrorBanner error={flags.error} onRetry={flags.reload} />
      {flags.loading && !flags.data ? <Spinner /> : current ? (
        <div className="critical-card">
          <div><SeverityBadge severity={current.severity} /> <strong>{current.condition}</strong></div>
          <small className="hms-muted">Marked {formatDateTime(current.markedAt)} by {current.markedBy} · alerting {current.doctor.name}</small>
          <div style={{ marginTop: 6 }}><WhatsAppBadge whatsapp={current.whatsapp} /></div>
          <div className="hms-inline-form" style={{ marginTop: 8 }}>
            {rights.mark && <button type="button" className="hms-btn small ghost" onClick={() => setDialog('edit')}>Update</button>}
            {rights.resolve && <button type="button" className="hms-btn small primary" onClick={() => setDialog('resolve')}>Resolve</button>}
            {rights.resend && current.whatsapp && ['FAILED', 'NOT_CONFIGURED', 'NO_MOBILE'].includes(current.whatsapp.status) && <button type="button" className="hms-btn small ghost" onClick={async () => { if (await resendAlert(current, toast)) refresh(); }}>Resend WhatsApp</button>}
          </div>
        </div>
      ) : (
        <p className="hms-muted" style={{ margin: 0 }}>Not marked critical.{open && rights.mark && <> <button type="button" className="hms-btn small danger" onClick={() => setDialog('mark')}>Mark critical</button></>}</p>
      )}

      {history.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary>History ({history.length})</summary>
          <ul className="critical-history">
            {history.map(item => <li key={item.id}><SeverityBadge severity={item.severity} /> {item.condition}<br /><small className="hms-muted">{formatDateTime(item.markedAt)} → resolved {formatDateTime(item.resolvedAt)} by {item.resolvedBy}{item.resolutionNote ? ` · ${item.resolutionNote}` : ''}</small></li>)}
          </ul>
        </details>
      )}

      {dialog === 'mark' && <MarkCriticalModal admission={admission} onClose={() => setDialog(null)} onDone={refresh} />}
      {dialog === 'edit' && current && <MarkCriticalModal admission={admission} flag={current} onClose={() => setDialog(null)} onDone={refresh} />}
      {dialog === 'resolve' && current && <ResolveCriticalModal flag={current} onClose={() => setDialog(null)} onDone={refresh} />}
    </section>
  );
}

// The red Critical Patients list for the dashboard.
export function CriticalList({ onOpenPatient }) {
  const rights = useCriticalRights();
  const { toast } = useFeedback();
  const [resolving, setResolving] = useState(null);
  const [collapsed, setCollapsed] = useState(true);
  const flags = useAsync(() => (rights.read ? api('/critical', { params: { status: 'open', limit: 10 } }) : Promise.resolve(null)), [rights.read]);

  if (!rights.read) return null;

  const rows = flags.data?.data || [];

  return (
    <section className={`critical-panel ${rows.length ? 'has-critical' : ''} ${collapsed ? 'is-collapsed' : ''}`.trim()} aria-label="Critical patients">
      <header className="critical-panel-head">
        <h3>Critical Patients {rows.length > 0 && <span className="critical-count">{flags.data.pagination?.total ?? rows.length}</span>}</h3>
        <button
          type="button"
          className="hms-btn small ghost"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(current => !current)}
        >
          {collapsed ? 'Show' : 'Hide'}
        </button>
      </header>
      {!collapsed && (
        <>
          <ErrorBanner error={flags.error} onRetry={flags.reload} />
          {flags.loading && !flags.data ? <Spinner /> : rows.length === 0 ? (
            <p className="hms-muted" style={{ margin: 0 }}>No patients are marked critical.</p>
          ) : (
            <div className="hms-table-wrap">
              <table className="hms-table compact">
                <thead><tr><th>Patient</th><th>Condition</th><th>Severity</th><th>Doctor / Ward</th><th>WhatsApp</th><th /></tr></thead>
                <tbody>
                  {rows.map(item => (
                    <tr key={item.id}>
                      <td>
                        {onOpenPatient ? <button type="button" className="hms-link" onClick={() => onOpenPatient(item.patient.id)}>{fullName(item.patient)}</button> : fullName(item.patient)}
                        <br /><small className="hms-muted">{item.patient.uhid}</small>
                      </td>
                      <td>{item.condition}<br /><small className="hms-muted">since {formatDateTime(item.markedAt)}</small></td>
                      <td><SeverityBadge severity={item.severity} /></td>
                      <td>
                        {item.doctor.name}
                        <br /><small className="hms-muted">{[item.ward, item.bed].filter(Boolean).join(' · ') || '—'}</small>
                      </td>
                      <td><WhatsAppBadge whatsapp={item.whatsapp} /></td>
                      <td className="actions">
                        {rights.resend && item.whatsapp && ['FAILED', 'NOT_CONFIGURED', 'NO_MOBILE'].includes(item.whatsapp.status) && <button type="button" className="hms-btn small ghost" onClick={async () => { if (await resendAlert(item, toast)) flags.reload(); }}>Resend WhatsApp</button>}{' '}
                        {rights.resolve && <button type="button" className="hms-btn small ghost" onClick={() => setResolving(item)}>Resolve</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {resolving && <ResolveCriticalModal flag={resolving} onClose={() => setResolving(null)} onDone={() => { setResolving(null); flags.reload(); }} />}
    </section>
  );
}
