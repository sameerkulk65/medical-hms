import { useState } from 'react';
import { api, apiBlob } from '../api/client';
import { useAsync, useDebounced, formatDateTime } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, PageHeader, Pagination, Panel, SearchBox, Spinner, useFeedback } from '../components/ui';
import { PreviewModal, download, formatBytes } from '../components/DocumentsPanel';

// Every patient's documents in one place. The server returns only what the signed-in user may read;
// opening a file goes through the same checked, logged route as the patient's own Documents tab.

const LIMIT = 20;

export default function Documents({ navigate }) {
  const { toast } = useFeedback();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState(null);
  const q = useDebounced(search);

  const categories = useAsync(() => api('/documents/categories').then(res => res.data || []), []);
  const list = useAsync(
    () => api('/documents/library', { params: { search: q, category, page, limit: LIMIT } }),
    [q, category, page]
  );
  const rows = list.data?.data || [];
  const filtered = Boolean(q || category);

  async function downloadFile(doc) {
    try {
      download(await apiBlob(`/documents/${doc.id}/file`, { disposition: 'attachment' }), doc.fileName);
    } catch (error) {
      toast.error(error);
    }
  }

  return (
    <>
      <PageHeader
        title="Document Library"
        subtitle="Every patient document you are allowed to see, in one list. Files are kept on the hospital server and open only here, after a permission check."
      />

      <Panel flush>
        <div className="hms-panel-body">
          <div className="hms-toolbar">
            <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search patient name, patient ID, title or file name" />
            <Field label="Type">
              <select value={category} onChange={event => { setCategory(event.target.value); setPage(1); }}>
                <option value="">All document types</option>
                {(categories.data || []).map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </Field>
            {filtered && <button type="button" className="hms-btn ghost" onClick={() => { setSearch(''); setCategory(''); setPage(1); }}>Clear filters</button>}
          </div>
          <ErrorBanner error={list.error} onRetry={list.reload} />
        </div>

        {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
          <EmptyState
            title={filtered ? 'No documents match these filters' : 'No documents yet'}
            hint={filtered ? 'Check the spelling or clear a filter.' : 'Upload documents from a patient\'s Documents tab and they appear here.'}
          />
        ) : (
          <div className="hms-table-wrap">
            <table className="hms-table">
              <thead><tr><th>Uploaded</th><th>Patient</th><th>Document</th><th>Type</th><th>Size</th><th /></tr></thead>
              <tbody>
                {rows.map(doc => (
                  <tr key={doc.id}>
                    <td>{formatDateTime(doc.uploadedAt)}{doc.uploadedBy && <><br /><small className="hms-muted">{doc.uploadedBy}</small></>}</td>
                    <td>
                      <button type="button" className="hms-link" onClick={() => navigate(`patients/${doc.patientId}`)}>{doc.patientName}</button>
                      <br /><small className="hms-muted">{doc.patientUhid}</small>
                    </td>
                    <td>
                      <button type="button" className="hms-link" onClick={() => setPreview(doc)}>{doc.title || doc.fileName}</button>
                      {doc.version > 1 && <> <Badge value="INFO" label={`v${doc.version}`} /></>}
                      <br /><small className="hms-muted">{doc.fileName}</small>
                    </td>
                    <td>{doc.categoryLabel}</td>
                    <td>{formatBytes(doc.sizeBytes)}</td>
                    <td className="actions">
                      <button type="button" className="hms-btn small ghost" onClick={() => setPreview(doc)}>View</button>{' '}
                      <button type="button" className="hms-btn small ghost" onClick={() => downloadFile(doc)}>Download</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination pagination={list.data?.pagination} onPage={setPage} />
      </Panel>

      {preview && <PreviewModal doc={preview} onClose={() => setPreview(null)} />}
    </>
  );
}
