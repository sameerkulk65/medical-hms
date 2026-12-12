import { useState } from 'react';
import { api, apiBlob, ApiError, refreshSession } from '../api/client';
import { useAsync, useDebounced, formatDateTime, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, PageHeader, Pagination, Panel, SearchBox, Spinner, useFeedback } from '../components/ui';

// Read-only view of the audit trail. The server refuses anyone without
// audit:read; hiding the menu item is only a convenience.

const LIMIT = 25;

// Failures and denials stand out, sensitive changes are flagged, the rest is neutral.
function toneFor(action) {
  if (/DENIED|FAILED|LOCKED|BLOCKED/.test(action)) return 'CRITICAL';
  if (/EXPORT|DELETE|REMOVE|REVOKE|RESET|CANCEL/.test(action)) return 'HIGH';

  return 'ROUTINE';
}

function ActionBadge({ action }) {
  return <Badge value={toneFor(action)} label={titleCase(action)} />;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function DetailModal({ id, onClose }) {
  const entry = useAsync(() => api(`/audit/${id}`).then(res => res.data), [id]);
  const item = entry.data;

  return (
    <Modal title="Audit entry" onClose={onClose} size="large">
      <ErrorBanner error={entry.error} onRetry={entry.reload} />
      {entry.loading && !item ? <Spinner /> : item && (
        <>
          <dl className="hms-details">
            <div><dt>When</dt><dd>{formatDateTime(item.createdAt)}</dd></div>
            <div><dt>Action</dt><dd><ActionBadge action={item.action} /></dd></div>
            <div><dt>Actor</dt><dd>{item.actorName || 'System / not signed in'}{item.actorRole ? ` · ${titleCase(item.actorRole)}` : ''}</dd></div>
            <div><dt>Entity</dt><dd>{item.entityType}{item.entityId ? ` · ${item.entityId}` : ''}</dd></div>
            <div><dt>IP address</dt><dd>{item.ipAddress || '—'}</dd></div>
            <div><dt>Entry ID</dt><dd>{item.id}</dd></div>
          </dl>

          {item.summary && <p style={{ margin: '14px 0 0' }}>{item.summary}</p>}

          {['before', 'after'].map(key => (
            item[key] ? (
              <div key={key} style={{ marginTop: 14 }}>
                <h4 style={{ margin: '0 0 6px' }}>{key === 'before' ? 'Before' : 'After'}</h4>
                <pre className="hms-code" style={{ maxHeight: 220, overflow: 'auto', margin: 0, whiteSpace: 'pre-wrap' }}>{JSON.stringify(item[key], null, 2)}</pre>
              </div>
            ) : null
          ))}
          <p className="hms-muted" style={{ marginTop: 12 }}>Values stored under keys that look like passwords, hashes, or tokens are hidden.</p>
        </>
      )}
      <div className="hms-modal-actions"><button type="button" className="hms-btn ghost" onClick={onClose}>Close</button></div>
    </Modal>
  );
}

export default function AuditLog() {
  const { toast } = useFeedback();
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState(null);
  const [exporting, setExporting] = useState(false);
  const q = useDebounced(search);

  const badRange = Boolean(from && to && from > to);
  const facets = useAsync(() => api('/audit/filters').then(res => res.data), []);
  const params = { q, from, to, action, entityType };
  const list = useAsync(
    () => (badRange ? Promise.resolve({ data: [], pagination: null }) : api('/audit', { params: { ...params, page, limit: LIMIT } })),
    [q, from, to, action, entityType, page, badRange]
  );
  const rows = list.data?.data || [];

  // Any filter change goes back to the first page.
  const filter = setter => value => { setter(value); setPage(1); };

  function clear() {
    setSearch(''); setFrom(''); setTo(''); setAction(''); setEntityType(''); setPage(1);
  }

  async function exportCsv() {
    setExporting(true);

    try {
      let blob;

      try {
        blob = await apiBlob('/audit/export', params);
      } catch (error) {
        // The access token may have just expired: renew it once and retry.
        if (!(error instanceof ApiError) || error.status !== 401) throw error;

        await refreshSession();
        blob = await apiBlob('/audit/export', params);
      }

      download(blob, `audit-log-${new Date().toISOString().slice(0, 10)}.csv`);
      toast.success('Audit log exported. The export has been recorded in the audit log.');
    } catch (error) {
      toast.error(error);
    } finally {
      setExporting(false);
    }
  }

  const filtered = Boolean(q || from || to || action || entityType);

  return (
    <>
      <PageHeader
        title="Audit Log"
        subtitle="Who did what, and when. Read-only: entries cannot be edited or deleted."
        actions={<button type="button" className="hms-btn ghost" onClick={exportCsv} disabled={exporting || badRange}>{exporting ? 'Exporting…' : 'Export CSV'}</button>}
      />

      <Panel flush>
        <div className="hms-panel-body">
          <div className="audit-filters">
            <Field label="From"><input type="date" value={from} max={to || undefined} onChange={event => filter(setFrom)(event.target.value)} /></Field>
            <Field label="To" error={badRange ? 'Must not be before the start date' : undefined}><input type="date" value={to} min={from || undefined} onChange={event => filter(setTo)(event.target.value)} /></Field>
            <Field label="Action">
              <select value={action} onChange={event => filter(setAction)(event.target.value)}>
                <option value="">All actions</option>
                {(facets.data?.actions || []).map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
              </select>
            </Field>
            <Field label="Record type">
              <select value={entityType} onChange={event => filter(setEntityType)(event.target.value)}>
                <option value="">All record types</option>
                {(facets.data?.entityTypes || []).map(item => <option key={item} value={item}>{item}</option>)}
              </select>
            </Field>
          </div>

          <div className="hms-toolbar" style={{ marginTop: 12 }}>
            <SearchBox value={search} onChange={filter(setSearch)} placeholder="Search actor, summary or record id" />
            {filtered && <button type="button" className="hms-btn ghost" onClick={clear}>Clear filters</button>}
          </div>

          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState title={filtered ? 'No entries match these filters' : 'No audit entries yet'} hint={filtered ? 'Widen the dates or clear a filter.' : undefined} />
        ) : (
          <div className="hms-table-wrap">
            <table className="hms-table">
              <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Record</th><th>Summary</th><th /></tr></thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.id}>
                    <td>{formatDateTime(row.createdAt)}</td>
                    <td>{row.actorName || <span className="hms-muted">System</span>}{row.actorRole && <><br /><small className="hms-muted">{titleCase(row.actorRole)}</small></>}</td>
                    <td><ActionBadge action={row.action} /></td>
                    <td>{row.entityType}</td>
                    <td>{row.summary || '—'}</td>
                    <td><button type="button" className="hms-btn small ghost" onClick={() => setOpenId(row.id)}>Details</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination pagination={list.data?.pagination} onPage={setPage} />
      </Panel>

      {openId && <DetailModal id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}
