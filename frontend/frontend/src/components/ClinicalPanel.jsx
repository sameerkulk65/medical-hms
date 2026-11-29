import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, formatDate, formatDateTime, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Panel, Spinner, useFeedback } from './ui';

// Vital signs and medical history for one patient. The server decides who may read
// or write (reports:read, vitals:record, medical_history:write) and which patients
// a user may reach; entries cannot be edited or deleted, a correction is a new entry.

const HISTORY_TYPES = ['CONDITION', 'SURGERY', 'ALLERGY', 'FAMILY_HISTORY', 'MEDICATION', 'VACCINATION', 'OTHER'];
const URGENT_FLAGS = ['HYPERTENSIVE_CRISIS', 'LOW_OXYGEN'];

function FlagBadges({ flags }) {
  if (!flags || flags.length === 0) return <Badge value="NORMAL" label="no flags" />;

  return flags.map(flag => <span key={flag}><Badge value={URGENT_FLAGS.includes(flag) ? 'CRITICAL' : 'HIGH'} label={titleCase(flag)} />{' '}</span>);
}

const EMPTY_VITALS = { pulse: '', systolic: '', diastolic: '', spo2: '', temperatureC: '', respiratoryRate: '', note: '' };

function VitalsSection({ patientId }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const list = useAsync(() => api(`/emr/patients/${patientId}/vitals`, { params: { limit: 30 } }).then(res => res.data), [patientId]);
  const [form, setForm] = useState(EMPTY_VITALS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rows = list.data || [];
  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    const body = {};

    Object.entries(form).forEach(([key, value]) => {
      if (String(value).trim() !== '') body[key] = key === 'note' ? String(value).trim() : Number(value);
    });

    if (!['pulse', 'systolic', 'diastolic', 'spo2', 'temperatureC', 'respiratoryRate'].some(key => key in body)) return setError('Enter at least one measurement.');
    if (('systolic' in body) !== ('diastolic' in body)) return setError('Enter both blood pressure values.');
    if (body.systolic !== undefined && body.systolic <= body.diastolic) return setError('Systolic pressure must be higher than diastolic.');

    setBusy(true);

    try {
      const res = await api(`/emr/patients/${patientId}/vitals`, { method: 'POST', body });

      toast.success(res.message);
      setForm(EMPTY_VITALS);
      list.reload();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Vital signs" subtitle="Flags are screening prompts from fixed thresholds, not a diagnosis" flush>
      {can('vitals:record') && (
        <form onSubmit={submit} noValidate className="hms-panel-body">
          {error && <div className="hms-error" role="alert">{error}</div>}
          <div className="hms-form-grid">
            <Field label="Pulse (/min)"><input type="number" inputMode="numeric" value={form.pulse} onChange={set('pulse')} /></Field>
            <Field label="BP systolic"><input type="number" inputMode="numeric" value={form.systolic} onChange={set('systolic')} /></Field>
            <Field label="BP diastolic"><input type="number" inputMode="numeric" value={form.diastolic} onChange={set('diastolic')} /></Field>
            <Field label="SpO₂ (%)"><input type="number" inputMode="numeric" value={form.spo2} onChange={set('spo2')} /></Field>
            <Field label="Temperature (°C)"><input type="number" step="0.1" inputMode="decimal" value={form.temperatureC} onChange={set('temperatureC')} /></Field>
            <Field label="Respiratory rate (/min)"><input type="number" inputMode="numeric" value={form.respiratoryRate} onChange={set('respiratoryRate')} /></Field>
            <Field label="Note" wide><input value={form.note} maxLength={500} onChange={set('note')} /></Field>
          </div>
          <div className="hms-modal-actions"><button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Record vital signs'}</button></div>
        </form>
      )}

      <div className="hms-panel-body"><ErrorBanner error={list.error} onRetry={list.reload} /></div>

      {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
        <EmptyState title="No vital signs recorded" />
      ) : (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>Recorded</th><th>Pulse</th><th>BP</th><th>SpO₂</th><th>Temp</th><th>Resp.</th><th>Flags</th><th>By</th></tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id}>
                  <td>{formatDateTime(row.recordedAt)}{row.note && <><br /><small className="hms-muted">{row.note}</small></>}</td>
                  <td>{row.pulse ?? '—'}</td>
                  <td>{row.systolic !== null ? `${row.systolic}/${row.diastolic}` : '—'}</td>
                  <td>{row.spo2 !== null ? `${row.spo2}%` : '—'}</td>
                  <td>{row.temperatureC !== null ? `${row.temperatureC} °C` : '—'}</td>
                  <td>{row.respiratoryRate ?? '—'}</td>
                  <td><FlagBadges flags={row.flags} /></td>
                  <td>{row.recordedBy || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function HistorySection({ patientId }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const list = useAsync(() => api(`/emr/patients/${patientId}/history`).then(res => res.data), [patientId]);
  const [form, setForm] = useState({ type: 'CONDITION', title: '', description: '', onsetDate: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rows = list.data || [];
  const set = key => event => setForm(previous => ({ ...previous, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!form.title.trim()) return setError('Enter a title.');

    setBusy(true);

    try {
      const body = { type: form.type, title: form.title.trim() };

      if (form.description.trim()) body.description = form.description.trim();
      if (form.onsetDate) body.onsetDate = form.onsetDate;

      const res = await api(`/emr/patients/${patientId}/history`, { method: 'POST', body });

      toast.success(res.message);
      setForm({ type: form.type, title: '', description: '', onsetDate: '' });
      list.reload();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Medical history" subtitle="Conditions, surgeries, allergies, family history, medications and vaccinations. Entries are not edited or deleted: add a new entry to correct one." flush>
      {can('medical_history:write') && (
        <form onSubmit={submit} noValidate className="hms-panel-body">
          {error && <div className="hms-error" role="alert">{error}</div>}
          <div className="hms-form-grid">
            <Field label="Type">
              <select value={form.type} onChange={set('type')}>{HISTORY_TYPES.map(type => <option key={type} value={type}>{titleCase(type)}</option>)}</select>
            </Field>
            <Field label="Title *"><input value={form.title} maxLength={150} onChange={set('title')} /></Field>
            <Field label="Since (optional)"><input type="date" max={new Date().toISOString().slice(0, 10)} value={form.onsetDate} onChange={set('onsetDate')} /></Field>
            <Field label="Details" wide><input value={form.description} maxLength={1000} onChange={set('description')} /></Field>
          </div>
          <div className="hms-modal-actions"><button type="submit" className="hms-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Add entry'}</button></div>
        </form>
      )}

      <div className="hms-panel-body"><ErrorBanner error={list.error} onRetry={list.reload} /></div>

      {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
        <EmptyState title="No medical history recorded" />
      ) : (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>Type</th><th>Entry</th><th>Since</th><th>Recorded</th></tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id}>
                  <td><Badge value={row.type === 'ALLERGY' ? 'HIGH' : 'ROUTINE'} label={titleCase(row.type)} /></td>
                  <td><strong>{row.title}</strong>{row.description && <><br /><small className="hms-muted">{row.description}</small></>}</td>
                  <td>{row.onsetDate ? formatDate(row.onsetDate) : '—'}</td>
                  <td>{formatDateTime(row.recordedAt)}<br /><small className="hms-muted">{row.recordedBy || '—'}</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

export default function ClinicalPanel({ patientId }) {
  return (
    <>
      <HistorySection patientId={patientId} />
      <VitalsSection patientId={patientId} />
    </>
  );
}
