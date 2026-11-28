import { useEffect, useRef, useState } from 'react';
import { api, apiBlob, apiUpload, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDateTime } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, Pagination, SearchBox, Spinner, useFeedback } from './ui';

const MAX_BYTES = 15 * 1024 * 1024;
const ACCEPT = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
const TYPES = ['application/pdf', 'image/jpeg', 'image/png'];

// Any of these lets a user see the panel; the server decides per category.
const READ_KEYS = ['reports:read', 'admissions:read', 'discharge:read', 'insurance:read', 'lab:read', 'prescriptions:read'];
const UPLOAD_KEYS = ['reports:upload', 'admissions:create', 'discharge:write', 'insurance:manage', 'lab:process', 'prescriptions:write'];

export const formatBytes = bytes => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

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

function PreviewModal({ doc, onClose }) {
  const [state, setState] = useState({ url: null, error: null });

  useEffect(() => {
    let cancelled = false;
    let objectUrl = null;

    apiBlob(`/documents/${doc.id}/file`, { disposition: 'inline' })
      .then(blob => {
        objectUrl = URL.createObjectURL(blob);

        if (!cancelled) setState({ url: objectUrl, error: null });
      })
      .catch(error => {
        if (!cancelled) setState({ url: null, error });
      });

    return () => {
      cancelled = true;

      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [doc.id]);

  return (
    <Modal title={doc.title || doc.fileName} onClose={onClose} size="large">
      {state.error ? <ErrorBanner error={state.error} /> : !state.url ? <Spinner label="Loading document…" /> : doc.mimeType === 'application/pdf' ? (
        <iframe title={doc.fileName} src={state.url} style={{ width: '100%', height: '70vh', border: '1px solid var(--border)', borderRadius: 8 }} />
      ) : (
        <img src={state.url} alt={doc.title || doc.fileName} style={{ maxWidth: '100%', maxHeight: '70vh', display: 'block', margin: '0 auto', borderRadius: 8 }} />
      )}
      <p className="hms-muted" style={{ marginBottom: 0 }}>{doc.categoryLabel} · {doc.fileName} · {formatBytes(doc.sizeBytes)}</p>
    </Modal>
  );
}

function HistoryModal({ doc, onClose }) {
  const detail = useAsync(() => api(`/documents/${doc.id}`).then(res => res.data), [doc.id]);
  const history = detail.data?.history || [];

  return (
    <Modal title={`History: ${doc.title || doc.fileName}`} onClose={onClose}>
      {detail.loading && !detail.data ? <Spinner /> : <ErrorBanner error={detail.error} onRetry={detail.reload} />}
      {detail.data && (history.length === 0 ? <EmptyState title="No activity recorded" /> : (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>When</th><th>Action</th><th>By</th></tr></thead>
            <tbody>
              {history.map(item => (
                <tr key={item.id}>
                  <td>{formatDateTime(item.at)}</td>
                  <td><Badge value={item.action === 'DENIED' ? 'CANCELLED' : 'INFO'} label={item.action.toLowerCase()} /></td>
                  <td>{item.by}{item.role ? <small className="hms-muted"> · {item.role.replace(/_/g, ' ').toLowerCase()}</small> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Modal>
  );
}

function RemoveModal({ doc, onClose, onDone }) {
  const { toast } = useFeedback();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();

    if (reason.trim().length < 3) return setError('Give a reason (at least 3 characters).');

    setBusy(true);

    try {
      const res = await api(`/documents/${doc.id}`, { method: 'DELETE', body: { reason: reason.trim() } });

      toast.success(res.message);
      onDone();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Remove document" onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <p className="hms-muted">{doc.title || doc.fileName} will stop appearing for staff. The record and the file are kept for the audit trail.</p>
        <Field label="Reason *"><textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={300} /></Field>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Keep document</button>
          <button type="submit" className="hms-btn danger" disabled={busy}>{busy ? 'Removing…' : 'Remove'}</button>
        </div>
      </form>
    </Modal>
  );
}

// Documents of one patient, or of one admission / claim / policy / pre-authorization
// when the matching id is given. Upload, preview, download, history and removal all
// go through the API, which checks permission and patient access for every request.
export default function DocumentsPanel({ patientId, admissionId, claimId, patientInsuranceId, preAuthorizationId, categories: onlyCategories, defaultCategory }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const mayRead = READ_KEYS.some(key => can(key));
  const mayUpload = UPLOAD_KEYS.some(key => can(key));
  const mayRemove = can('patients:archive');

  const meta = useAsync(() => api('/documents/categories'), []);
  const allCategories = (meta.data?.data || []).filter(item => !onlyCategories || onlyCategories.includes(item.value));

  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(null);
  const query = useDebounced(search);

  const list = useAsync(
    () => (mayRead
      ? api(`/documents/patient/${patientId}`, { params: { page, limit: 8, category, search: query, admissionId, claimId, patientInsuranceId, preAuthorizationId } })
      : Promise.resolve({ data: [], pagination: null })),
    [patientId, page, category, query, admissionId, claimId, patientInsuranceId, preAuthorizationId]
  );

  const fileInput = useRef(null);
  const cameraInput = useRef(null);
  const [form, setForm] = useState({ category: defaultCategory || '', title: '', description: '' });
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!form.category && allCategories.length) setForm(previous => ({ ...previous, category: defaultCategory || allCategories[0].value }));
  }, [allCategories.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!file || !file.type.startsWith('image/')) {
      setPreviewUrl(null);
      return undefined;
    }

    const url = URL.createObjectURL(file);

    setPreviewUrl(url);

    return () => URL.revokeObjectURL(url);
  }, [file]);

  function choose(event) {
    const picked = event.target.files && event.target.files[0];

    event.target.value = '';
    setError('');

    if (!picked) return;
    if (!TYPES.includes(picked.type)) return setError('Only PDF, JPG, JPEG and PNG files can be uploaded.');
    if (picked.size === 0) return setError('That file is empty.');
    if (picked.size > MAX_BYTES) return setError(`That file is ${formatBytes(picked.size)}. The limit is ${formatBytes(MAX_BYTES)}.`);

    setFile(picked);
    setForm(previous => ({ ...previous, title: previous.title || picked.name.replace(/\.[^.]+$/, '') }));
  }

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!file) return setError('Choose a file or take a photo first.');
    if (!form.category) return setError('Choose a document category.');

    setBusy(true);

    try {
      const res = await apiUpload(`/documents/patient/${patientId}`, file, {
        category: form.category, title: form.title.trim(), description: form.description.trim(), admissionId, claimId, patientInsuranceId, preAuthorizationId
      });

      toast.success(res.message);
      setFile(null);
      setForm(previous => ({ ...previous, title: '', description: '' }));
      setPage(1);
      list.reload();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function downloadFile(doc) {
    try {
      download(await apiBlob(`/documents/${doc.id}/file`, { disposition: 'attachment' }), doc.fileName);
    } catch (err) {
      toast.error(err);
    }
  }

  if (!mayRead && !mayUpload) {
    return <EmptyState title="Documents are not available to your role" hint="Ask an administrator if you need access." />;
  }

  const rows = list.data?.data || [];

  return (
    <div>
      {mayUpload && (
        <form onSubmit={submit} noValidate className="hms-panel" style={{ marginBottom: 16 }}>
          <div className="hms-panel-body">
            <h4 style={{ margin: '0 0 12px' }}>Upload a document</h4>
            {error && <div className="hms-error" role="alert">{error}</div>}

            <div className="hms-form-grid">
              <Field label="Category *">
                <select value={form.category} onChange={event => setForm({ ...form, category: event.target.value })}>
                  {allCategories.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
              </Field>
              <Field label="Document name"><input value={form.title} maxLength={150} onChange={event => setForm({ ...form, title: event.target.value })} placeholder="Defaults to the file name" /></Field>
              <Field label="Description" wide><input value={form.description} maxLength={1000} onChange={event => setForm({ ...form, description: event.target.value })} /></Field>
            </div>

            <div className="hms-inline-form" style={{ marginTop: 12 }}>
              <button type="button" className="hms-btn ghost" onClick={() => fileInput.current.click()}>Choose file…</button>
              <button type="button" className="hms-btn ghost" onClick={() => cameraInput.current.click()}>Take photo</button>
              <input ref={fileInput} type="file" accept={ACCEPT} onChange={choose} hidden />
              <input ref={cameraInput} type="file" accept="image/jpeg,image/png" capture="environment" onChange={choose} hidden />
              {file && <span>{file.name} <span className="hms-muted">({formatBytes(file.size)})</span></span>}
              {previewUrl && <img src={previewUrl} alt="Selected" style={{ height: 48, borderRadius: 6 }} />}
              <button type="submit" className="hms-btn primary" disabled={busy || !file}>{busy ? 'Uploading…' : 'Upload'}</button>
            </div>
            <p className="hms-muted" style={{ margin: '10px 0 0', fontSize: 13 }}>PDF, JPG, JPEG or PNG, up to {formatBytes(MAX_BYTES)}. Files are stored privately on the hospital server.</p>
          </div>
        </form>
      )}

      {mayRead && (
        <>
          <div className="hms-toolbar">
            <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search name, file or description" />
            <select className="hms-input" style={{ width: 'auto' }} value={category} onChange={event => { setCategory(event.target.value); setPage(1); }} aria-label="Filter by category">
              <option value="">All categories</option>
              {allCategories.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </div>

          <ErrorBanner error={list.error} onRetry={list.reload} />

          {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
            <EmptyState title={query || category ? 'No documents match' : 'No documents uploaded yet'} hint={mayUpload && !query && !category ? 'Use the form above to add the first one.' : undefined} />
          ) : (
            <div className="hms-table-wrap">
              <table className="hms-table">
                <thead><tr><th>Document</th><th>Category</th><th>Type</th><th className="num">Size</th><th>Uploaded</th><th /></tr></thead>
                <tbody>
                  {rows.map(doc => (
                    <tr key={doc.id}>
                      <td>
                        <button type="button" className="hms-link" onClick={() => setDialog({ kind: 'preview', doc })}>{doc.title || doc.fileName}</button>
                        {doc.description && <><br /><small className="hms-muted">{doc.description}</small></>}
                      </td>
                      <td>{doc.categoryLabel}</td>
                      <td>{doc.mimeType === 'application/pdf' ? 'PDF' : doc.mimeType.replace('image/', '').toUpperCase()}</td>
                      <td className="num">{formatBytes(doc.sizeBytes)}</td>
                      <td>{formatDateTime(doc.uploadedAt)}<br /><small className="hms-muted">{doc.uploadedBy || '—'}</small></td>
                      <td className="actions">
                        <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'preview', doc })}>Preview</button>{' '}
                        <button type="button" className="hms-btn small ghost" onClick={() => downloadFile(doc)}>Download</button>{' '}
                        <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'history', doc })}>History</button>
                        {mayRemove && <>{' '}<button type="button" className="hms-btn small danger-ghost" onClick={() => setDialog({ kind: 'remove', doc })}>Remove</button></>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <Pagination pagination={list.data?.pagination} onPage={setPage} />
        </>
      )}

      {dialog?.kind === 'preview' && <PreviewModal doc={dialog.doc} onClose={() => { setDialog(null); list.reload(); }} />}
      {dialog?.kind === 'history' && <HistoryModal doc={dialog.doc} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'remove' && <RemoveModal doc={dialog.doc} onClose={() => setDialog(null)} onDone={() => { setDialog(null); list.reload(); }} />}
    </div>
  );
}
