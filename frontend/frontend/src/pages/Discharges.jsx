import { useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDate, formatDateTime, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, PageHeader, Pagination, Panel, SearchBox, Spinner, StatCard, Tabs } from '../components/ui';
import { usePrintedDocs } from '../utils/printedDocs';
import { AdmissionBadge, AdmissionDetail, DischargeModal, DischargeSummaryModal } from './Admissions';

const bedText = bed => (bed ? `${bed.wardName} · ${bed.roomNumber ? `Room ${bed.roomNumber} · ` : ''}Bed ${bed.bedNumber}` : '—');

function ReadyTab({ onChanged }) {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState(null);
  const [detailId, setDetailId] = useState(null);
  const query = useDebounced(search);

  const list = useAsync(() => api('/admissions', { params: { page, limit: 10, status: 'ACTIVE', search: query } }), [page, query]);
  const rows = list.data?.data || [];

  return (
    <Panel flush>
      <div className="hms-panel-body">
        <div className="hms-toolbar"><SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search admitted patients" /></div>
        <ErrorBanner error={list.error} onRetry={list.reload} />
      </div>

      {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
        <EmptyState title={query ? 'No admitted patient matches' : 'No admitted patients'} hint="Patients appear here while they are admitted." />
      ) : (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>Admission</th><th>Patient</th><th>Doctor</th><th>Ward / bed</th><th>Admitted</th><th>Status</th><th /></tr></thead>
            <tbody>
              {rows.map(item => (
                <tr key={item.id}>
                  <td>{item.admissionNumber}</td>
                  <td>{fullName(item.patient)}<br /><small className="hms-muted">{item.patient.uhid}</small></td>
                  <td>{item.doctor.name}</td>
                  <td>{bedText(item.bed)}</td>
                  <td>{formatDateTime(item.admittedAt)}</td>
                  <td><AdmissionBadge status={item.status} /></td>
                  <td className="actions">
                    <button type="button" className="hms-btn small ghost" onClick={() => setDetailId(item.id)}>Open</button>{' '}
                    {can('discharge:write') && <button type="button" className="hms-btn small primary" onClick={() => setTarget(item)}>Discharge</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination pagination={list.data?.pagination} onPage={setPage} />

      {target && <DischargeModal admission={target} onClose={() => setTarget(null)} onSaved={() => { const id = target.id; setTarget(null); list.reload(); onChanged(); setDetailId(`summary:${id}`); }} />}
      {detailId && String(detailId).startsWith('summary:') && <DischargeSummaryModal admissionId={detailId.slice(8)} autoDownload onClose={() => setDetailId(null)} />}
      {detailId && !String(detailId).startsWith('summary:') && <AdmissionDetail admissionId={detailId} onClose={() => { setDetailId(null); list.reload(); onChanged(); }} onChanged={() => { list.reload(); onChanged(); }} />}
    </Panel>
  );
}

function RecordsTab() {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [summaryId, setSummaryId] = useState(null);
  const [detail, setDetail] = useState(null);
  const query = useDebounced(search);

  const list = useAsync(() => api('/admissions/discharges', { params: { page, limit: 10, search: query } }), [page, query]);
  const rows = list.data?.data || [];
  const { isPrinted } = usePrintedDocs(rows.map(item => `discharge:${item.admissionId}`));

  return (
    <Panel flush>
      <div className="hms-panel-body">
        <div className="hms-toolbar"><SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search patient, UHID or admission number" /></div>
        <ErrorBanner error={list.error} onRetry={list.reload} />
      </div>

      {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
        <EmptyState title={query ? 'No discharge records match' : 'No discharge records yet'} hint="A record is created each time a patient is discharged." />
      ) : (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>Admission</th><th>Patient</th><th>Diagnosis</th><th>Condition</th><th>Stay</th><th>Follow-up</th><th /></tr></thead>
            <tbody>
              {rows.map(item => (
                <tr key={item.id}>
                  <td>{item.admissionNumber}</td>
                  <td>{fullName(item.patient)}<br /><small className="hms-muted">{item.patient.uhid}</small></td>
                  <td>{item.finalDiagnosis}<br /><small className="hms-muted">{item.doctorName}</small></td>
                  <td><Badge value={item.condition === 'RECOVERED' || item.condition === 'IMPROVED' ? 'COMPLETED' : 'IN_PROCESSING'} label={titleCase(item.condition)} /></td>
                  <td>{formatDate(item.admittedAt)} – {formatDate(item.dischargedAt)}</td>
                  <td>{item.followUpDate ? formatDate(item.followUpDate) : '—'}</td>
                  <td className="actions">
                    <button type="button" className="hms-btn small ghost" onClick={() => setSummaryId(item.admissionId)}>
                      {isPrinted(`discharge:${item.admissionId}`) ? 'Summary / Print (Printed)' : 'Summary / Print'}
                    </button>
                    {can('admissions:read') && (
                      <>
                        {' '}
                        <button type="button" className="hms-btn small ghost" onClick={() => setDetail(item.admissionId)}>Documents</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination pagination={list.data?.pagination} onPage={setPage} />

      {summaryId && <DischargeSummaryModal admissionId={summaryId} onClose={() => setSummaryId(null)} />}
      {detail && <AdmissionDetail admissionId={detail} initialTab="documents" onClose={() => setDetail(null)} onChanged={list.reload} />}
    </Panel>
  );
}

export default function Discharges() {
  const { can } = useAuth();
  const [tab, setTab] = useState(can('admissions:read') ? 'ready' : 'records');
  const summary = useAsync(() => (can('admissions:read') ? api('/admissions/summary').then(res => res.data) : Promise.resolve(null)), []);

  return (
    <>
      <PageHeader title="Discharge Management" subtitle="Discharge admitted patients, print summaries, and review discharge history" />

      {summary.data && (
        <div className="hms-stats">
          <StatCard label="Awaiting discharge" value={summary.data.currentlyAdmitted} hint="Admitted or under treatment" tone={summary.data.currentlyAdmitted ? 'warning' : 'success'} />
          <StatCard label="Discharged today" value={summary.data.dischargedToday} tone="success" />
        </div>
      )}

      <Tabs value={tab} onChange={setTab} tabs={[...(can('admissions:read') ? [{ value: 'ready', label: 'Admitted patients' }] : []), { value: 'records', label: 'Discharge records' }]} />
      {tab === 'ready' && can('admissions:read') ? <ReadyTab onChanged={summary.reload} /> : <RecordsTab />}
    </>
  );
}
