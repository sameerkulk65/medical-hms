import { useEffect, useRef, useState } from 'react';
import { api, apiBlob, apiUpload, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDateTime } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, Pagination, SearchBox, Spinner, useFeedback } from './ui';
import { imagesToPdf } from '../utils/imagesToPdf';

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_FILES = 20; // per batch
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

// Replace a document with a corrected or newer file. The old file is kept as the previous version; nothing is overwritten.
function ReplaceModal({ doc, onClose, onDone }) {
  const { toast } = useFeedback();
  const input = useRef(null);
  const [file, setFile] = useState(null);
  const [reason, setReason] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function choose(event) {
    const picked = event.target.files && event.target.files[0];

    event.target.value = '';
    setError('');

    if (!picked) return;
    if (!TYPES.includes(picked.type)) return setError('Only PDF, JPG, JPEG and PNG files can be uploaded.');
    if (picked.size === 0) return setError('That file is empty.');
    if (picked.size > MAX_BYTES) return setError(`That file is ${formatBytes(picked.size)}. The limit is ${formatBytes(MAX_BYTES)}.`);

    setFile(picked);
  }

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!file) return setError('Choose the new file.');
    if (reason.trim().length < 3) return setError('Give a reason (at least 3 characters).');

    setBusy(true);

    try {
      const res = await apiUpload(`/documents/${doc.id}/replace`, file, { reason: reason.trim(), title: title.trim() || undefined });

      toast.success(res.message);
      onDone();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Replace: ${doc.title || doc.fileName}`} onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <p className="hms-muted" style={{ marginTop: 0 }}>The current file is kept as version {doc.version} and stays readable. The new file becomes version {doc.version + 1}.</p>
        <div className="hms-inline-form">
          <button type="button" className="hms-btn ghost" onClick={() => input.current.click()}>Choose new file…</button>
          <input ref={input} type="file" accept={ACCEPT} onChange={choose} hidden />
          {file && <span>{file.name} <span className="hms-muted">({formatBytes(file.size)})</span></span>}
        </div>
        <Field label="Reason for replacing *" wide><textarea value={reason} maxLength={300} onChange={event => setReason(event.target.value)} placeholder="e.g. Scan was cut off; corrected report received" /></Field>
        <Field label="New name (optional)" wide><input value={title} maxLength={150} onChange={event => setTitle(event.target.value)} placeholder={doc.title || doc.fileName} /></Field>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy || !file}>{busy ? 'Saving…' : 'Replace'}</button>
        </div>
      </form>
    </Modal>
  );
}

// Every version of a document, oldest first. Each can be previewed or downloaded; none is ever deleted by a replacement.
function VersionsModal({ doc, onClose, onPreview, onDownload }) {
  const state = useAsync(() => api(`/documents/${doc.id}/versions`).then(res => res.data || []), [doc.id]);

  return (
    <Modal title={`Versions: ${doc.title || doc.fileName}`} onClose={onClose} size="large">
      {state.loading && !state.data ? <Spinner /> : <ErrorBanner error={state.error} onRetry={state.reload} />}
      {state.data && (
        <div className="hms-table-wrap">
          <table className="hms-table">
            <thead><tr><th>Version</th><th>File</th><th className="num">Size</th><th>Saved</th><th>Reason for the change</th><th /></tr></thead>
            <tbody>
              {state.data.map(item => (
                <tr key={item.id}>
                  <td>v{item.version}{item.current && <> <Badge value="ACTIVE" label="current" /></>}{item.status === 'REMOVED' && <> <Badge value="CANCELLED" label="removed" /></>}</td>
                  <td>{item.fileName}</td>
                  <td className="num">{formatBytes(item.sizeBytes)}</td>
                  <td>{formatDateTime(item.uploadedAt)}<br /><small className="hms-muted">{item.uploadedBy || '—'}</small></td>
                  <td>{item.version === 1 ? <span className="hms-muted">Original</span> : item.replaceReason || '—'}</td>
                  <td className="actions">
                    {item.status === 'AVAILABLE' && (
                      <>
                        <button type="button" className="hms-btn small ghost" onClick={() => onPreview(item)}>Preview</button>{' '}
                        <button type="button" className="hms-btn small ghost" onClick={() => onDownload(item)}>Download</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

// Documents of one patient, or of one admission / claim / policy / pre-authorization
// when the matching id is given. Upload, preview, download, history and removal all
// go through the API, which checks permission and patient access for every request.
// Records the system creates itself, shown beside the uploaded files of the same kind.
const GENERATED = {
  prescription: { tab: 'prescriptions', label: 'Prescriptions written here', permission: 'prescriptions:read' },
  lab: { tab: 'lab', label: 'Lab orders and results', permission: 'lab:read' },
  discharge: { tab: 'admissions', label: 'Discharge summaries', permission: 'discharge:read' },
  admission: { tab: 'admissions', label: 'Admissions', permission: 'admissions:read' }
};

// Organised by record type: registration forms, admission forms, discharge summaries,
// prescriptions, lab reports, medical reports, consent forms, billing receipts,
// insurance documents and previous records. Counts come from the server and only
// include what this user is allowed to see.
function RecordChecklist({ summary, group, onPick, onAdd, onOpenTab, canBilling, mayUpload }) {
  const { can } = useAuth();
  const types = summary.data?.types || [];

  return (
    <div style={{ marginBottom: 16 }}>
      <div className="hms-details" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10 }}>
        {types.map(type => {
          const generated = GENERATED[type.key];
          const selected = group === type.key;

          return (
            <div key={type.key} className="hms-panel" style={{ margin: 0, outline: selected ? '2px solid var(--primary)' : 'none' }}>
              <div className="hms-panel-body" style={{ padding: 12 }}>
                <button type="button" className="hms-link" style={{ fontWeight: 700, textAlign: 'left' }} aria-pressed={selected} onClick={() => onPick(selected ? '' : type.key)}>{type.label}</button>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{type.count}</div>
                <small className="hms-muted">{type.count === 1 ? 'file' : 'files'} uploaded</small>
                <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {mayUpload && type.uploadCategories.length > 0 && <button type="button" className="hms-btn small ghost" onClick={() => onAdd(type)}>Add</button>}
                  {generated && onOpenTab && can(generated.permission) && <button type="button" className="hms-btn small ghost" onClick={() => onOpenTab(generated.tab)}>{generated.label}</button>}
                </div>
              </div>
            </div>
          );
        })}

        {canBilling && onOpenTab && (
          <div className="hms-panel" style={{ margin: 0 }}>
            <div className="hms-panel-body" style={{ padding: 12 }}>
              <strong>Billing receipts</strong>
              <div><small className="hms-muted">Printed from each invoice and payment.</small></div>
              <div style={{ marginTop: 6 }}><button type="button" className="hms-btn small ghost" onClick={() => onOpenTab('billing')}>Open invoices</button></div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function DocumentsPanel({ patientId, admissionId, claimId, patientInsuranceId, preAuthorizationId, categories: onlyCategories, defaultCategory, onOpenTab }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const mayRead = READ_KEYS.some(key => can(key));
  const mayUpload = UPLOAD_KEYS.some(key => can(key));
  const mayRemove = can('patients:archive');

  const meta = useAsync(() => api('/documents/categories'), []);
  const allCategories = (meta.data?.data || []).filter(item => !onlyCategories || onlyCategories.includes(item.value));

  const [category, setCategory] = useState('');
  const [group, setGroup] = useState(''); // a record type key from the checklist
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(null);
  const [version, setVersion] = useState(0); // bump after an upload or removal
  const query = useDebounced(search);
  const uploadSection = useRef(null);

  // The checklist is for the whole patient file, not for a single admission or claim.
  const patientLevel = !admissionId && !claimId && !patientInsuranceId && !preAuthorizationId && !onlyCategories;
  const summary = useAsync(
    () => (mayRead && patientLevel ? api(`/documents/patient/${patientId}/summary`) : Promise.resolve({ data: { types: [] } })),
    [patientId, patientLevel, mayRead, version]
  );
  const groupCategories = (summary.data?.data?.types || []).find(type => type.key === group)?.categories;

  const list = useAsync(
    () => (mayRead
      ? api(`/documents/patient/${patientId}`, { params: { page, limit: 8, category, categories: groupCategories && !category ? groupCategories.join(',') : undefined, search: query, admissionId, claimId, patientInsuranceId, preAuthorizationId } })
      : Promise.resolve({ data: [], pagination: null })),
    [patientId, page, category, groupCategories?.join(','), query, admissionId, claimId, patientInsuranceId, preAuthorizationId, version]
  );

  const fileInput = useRef(null);
  const cameraInput = useRef(null);
  const [form, setForm] = useState({ category: defaultCategory || '', description: '' });
  const [queue, setQueue] = useState([]); // files waiting to upload: { key, file, title, state, message }
  const [pages, setPages] = useState([]); // camera pages waiting to be combined: { key, file, url }
  const [admissionLink, setAdmissionLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const counter = useRef(0);

  // Admissions of this patient, so a document can be filed against one (only on the whole-patient view).
  const admissions = useAsync(
    () => (patientLevel && can('admissions:read') ? api('/admissions', { params: { patientId, limit: 50 } }).then(res => res.data || []) : Promise.resolve([])),
    [patientId, patientLevel]
  );

  useEffect(() => {
    if (!form.category && allCategories.length) setForm(previous => ({ ...previous, category: defaultCategory || allCategories[0].value }));
  }, [allCategories.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => pages.forEach(page => URL.revokeObjectURL(page.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Checks one picked file; returns a message when it cannot be uploaded.
  function problemWith(picked) {
    if (/\.(heic|heif)$/i.test(picked.name) || /hei[cf]/i.test(picked.type)) return `${picked.name}: HEIC photos are not accepted. Set the phone camera to "Most compatible" (JPEG), or use Take photo.`;
    if (!TYPES.includes(picked.type)) return `${picked.name}: only PDF, JPG, JPEG and PNG files can be uploaded.`;
    if (picked.size === 0) return `${picked.name}: the file is empty.`;
    if (picked.size > MAX_BYTES) return `${picked.name} is ${formatBytes(picked.size)}. The limit is ${formatBytes(MAX_BYTES)}.`;

    return null;
  }

  function addToQueue(files) {
    const problems = [];
    const accepted = [];

    for (const picked of files) {
      const problem = problemWith(picked);

      if (problem) problems.push(problem);
      else accepted.push({ key: `f${counter.current += 1}`, file: picked, title: picked.name.replace(/\.[^.]+$/, ''), state: 'ready', message: '' });
    }

    const room = MAX_FILES - queue.length;

    if (accepted.length > room) problems.push(`Up to ${MAX_FILES} files can be uploaded at once. ${accepted.length - room} were not added.`);

    setQueue(previous => [...previous, ...accepted.slice(0, Math.max(0, room))]);
    setError(problems.join(' '));
  }

  function choose(event) {
    const picked = Array.from(event.target.files || []);

    event.target.value = '';
    setError('');

    if (picked.length) addToQueue(picked);
  }

  // One camera photo is one page; pages can be combined into a single PDF or filed as separate images.
  function takePage(event) {
    const picked = event.target.files && event.target.files[0];

    event.target.value = '';
    setError('');

    if (!picked) return;

    const problem = problemWith(picked);

    if (problem || !picked.type.startsWith('image/')) return setError(problem || 'Pages must be photos (JPG or PNG).');

    setPages(previous => [...previous, { key: `p${counter.current += 1}`, file: picked, url: URL.createObjectURL(picked) }]);
  }

  function dropPage(key) {
    setPages(previous => {
      const gone = previous.find(page => page.key === key);

      if (gone) URL.revokeObjectURL(gone.url);

      return previous.filter(page => page.key !== key);
    });
  }

  function movePage(key, direction) {
    setPages(previous => {
      const index = previous.findIndex(page => page.key === key);
      const target = index + direction;

      if (index < 0 || target < 0 || target >= previous.length) return previous;

      const next = [...previous];

      [next[index], next[target]] = [next[target], next[index]];

      return next;
    });
  }

  function clearPages() {
    pages.forEach(page => URL.revokeObjectURL(page.url));
    setPages([]);
  }

  async function combinePages() {
    setError('');
    setBusy(true);

    try {
      const pdf = await imagesToPdf(pages.map(page => page.file), `scan-${new Date().toISOString().slice(0, 10)}-${pages.length}p.pdf`);
      const problem = problemWith(pdf);

      if (problem) throw new Error(`The combined PDF is too large (${formatBytes(pdf.size)}). Remove a page or split the scan.`);

      addToQueue([pdf]);
      clearPages();
    } catch (err) {
      setError(err.message || 'The pages could not be combined.');
    } finally {
      setBusy(false);
    }
  }

  function pagesAsImages() {
    addToQueue(pages.map(page => page.file));
    clearPages();
  }

  // Uploads the queue one file at a time, so one bad file never blocks the others. Each file shows its own result.
  async function submit(event) {
    event.preventDefault();
    setError('');

    const waiting = queue.filter(item => item.state !== 'done');

    if (!waiting.length) return setError('Choose files or take photos first.');
    if (!form.category) return setError('Choose a document category.');

    setBusy(true);

    let done = 0;
    let failed = 0;
    const patch = (key, changes) => setQueue(previous => previous.map(item => (item.key === key ? { ...item, ...changes } : item)));

    for (const item of waiting) {
      patch(item.key, { state: 'uploading', message: '' });

      try {
        await apiUpload(`/documents/patient/${patientId}`, item.file, {
          category: form.category,
          title: item.title.trim(),
          description: form.description.trim(),
          admissionId: admissionId || admissionLink || undefined,
          claimId,
          patientInsuranceId,
          preAuthorizationId
        });
        patch(item.key, { state: 'done', message: 'Uploaded' });
        done += 1;
      } catch (err) {
        patch(item.key, { state: 'error', message: describeError(err) });
        failed += 1;
      }
    }

    setBusy(false);

    if (done) {
      toast.success(`${done} document${done === 1 ? '' : 's'} uploaded${failed ? `, ${failed} failed` : ''}.`);
      setQueue(previous => previous.filter(item => item.state !== 'done'));
      setForm(previous => ({ ...previous, description: '' }));
      setPage(1);
      setVersion(value => value + 1);
    }

    if (failed) setError(`${failed} file${failed === 1 ? '' : 's'} could not be uploaded. The reason is shown beside each one; fix or remove them and upload again.`);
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
        <form ref={uploadSection} onSubmit={submit} noValidate className="hms-panel" style={{ marginBottom: 16 }}>
          <div className="hms-panel-body">
            <h4 style={{ margin: '0 0 12px' }}>Upload a document</h4>
            {error && <div className="hms-error" role="alert">{error}</div>}

            <div className="hms-form-grid">
              <Field label="Category *">
                <select value={form.category} onChange={event => setForm({ ...form, category: event.target.value })}>
                  {allCategories.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
              </Field>
              {patientLevel && (admissions.data || []).length > 0 && (
                <Field label="Link to an admission (optional)">
                  <select value={admissionLink} onChange={event => setAdmissionLink(event.target.value)}>
                    <option value="">Not linked to an admission</option>
                    {(admissions.data || []).map(item => <option key={item.id} value={item.id}>{item.admissionNumber} · {formatDateTime(item.admittedAt)}{item.dischargedAt ? '' : ' · current'}</option>)}
                  </select>
                </Field>
              )}
              <Field label="Description (applies to every file)" wide><input value={form.description} maxLength={1000} onChange={event => setForm({ ...form, description: event.target.value })} /></Field>
            </div>

            <div className="hms-inline-form" style={{ marginTop: 12 }}>
              <button type="button" className="hms-btn ghost" onClick={() => fileInput.current.click()}>Choose files…</button>
              <button type="button" className="hms-btn ghost" onClick={() => cameraInput.current.click()}>Take photo of a page</button>
              <input ref={fileInput} type="file" accept={ACCEPT} multiple onChange={choose} hidden />
              <input ref={cameraInput} type="file" accept="image/jpeg,image/png" capture="environment" onChange={takePage} hidden />
            </div>

            {pages.length > 0 && (
              <div className="doc-pages" aria-label="Photographed pages">
                <p style={{ margin: '12px 0 6px' }}><strong>{pages.length} page{pages.length === 1 ? '' : 's'} photographed.</strong> Take the next page, or combine them.</p>
                <div className="doc-page-strip">
                  {pages.map((page, index) => (
                    <figure key={page.key}>
                      <img src={page.url} alt={`Page ${index + 1}`} />
                      <figcaption>
                        <span>{index + 1}</span>
                        <button type="button" className="hms-link" onClick={() => movePage(page.key, -1)} disabled={index === 0} aria-label={`Move page ${index + 1} earlier`}>◀</button>
                        <button type="button" className="hms-link" onClick={() => movePage(page.key, 1)} disabled={index === pages.length - 1} aria-label={`Move page ${index + 1} later`}>▶</button>
                        <button type="button" className="hms-link" onClick={() => dropPage(page.key)} aria-label={`Remove page ${index + 1}`}>✕</button>
                      </figcaption>
                    </figure>
                  ))}
                </div>
                <div className="hms-inline-form">
                  <button type="button" className="hms-btn small" disabled={busy} onClick={() => cameraInput.current.click()}>Add another page</button>
                  <button type="button" className="hms-btn small primary" disabled={busy} onClick={combinePages}>Combine into one PDF</button>
                  <button type="button" className="hms-btn small ghost" disabled={busy} onClick={pagesAsImages}>Keep as separate images</button>
                  <button type="button" className="hms-btn small ghost" disabled={busy} onClick={clearPages}>Discard pages</button>
                </div>
              </div>
            )}

            {queue.length > 0 && (
              <ul className="doc-queue" aria-label="Files to upload">
                {queue.map(item => (
                  <li key={item.key} className={item.state}>
                    <input
                      value={item.title}
                      maxLength={150}
                      disabled={busy || item.state === 'done'}
                      aria-label={`Name for ${item.file.name}`}
                      onChange={event => setQueue(previous => previous.map(row => (row.key === item.key ? { ...row, title: event.target.value } : row)))}
                    />
                    <span className="hms-muted">{item.file.name} · {formatBytes(item.file.size)}</span>
                    <span className="doc-state">{item.state === 'uploading' ? 'Uploading…' : item.state === 'done' ? 'Uploaded' : item.state === 'error' ? item.message : 'Ready'}</span>
                    <button type="button" className="hms-link" disabled={busy && item.state === 'uploading'} onClick={() => setQueue(previous => previous.filter(row => row.key !== item.key))} aria-label={`Remove ${item.file.name} from the list`}>✕</button>
                  </li>
                ))}
              </ul>
            )}

            <div className="hms-inline-form" style={{ marginTop: 12 }}>
              <button type="submit" className="hms-btn primary" disabled={busy || queue.length === 0}>{busy ? 'Working…' : queue.length > 1 ? `Upload ${queue.length} files` : 'Upload'}</button>
            </div>
            <p className="hms-muted" style={{ margin: '10px 0 0', fontSize: 13 }}>PDF, JPG, JPEG or PNG, up to {formatBytes(MAX_BYTES)} each and {MAX_FILES} files at a time. Files are stored privately on the hospital server.</p>
          </div>
        </form>
      )}

      {mayRead && patientLevel && summary.data?.data?.types?.length > 0 && (
        <RecordChecklist
          summary={{ data: summary.data.data }}
          group={group}
          onPick={key => { setGroup(key); setCategory(''); setPage(1); }}
          onAdd={type => {
            setForm(previous => ({ ...previous, category: type.uploadCategories[0] }));
            uploadSection.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }}
          onOpenTab={onOpenTab}
          canBilling={can('billing:read')}
          mayUpload={mayUpload}
        />
      )}
      {summary.error && patientLevel && <ErrorBanner error={summary.error} onRetry={summary.reload} />}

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
            <EmptyState title={query || category || group ? 'No documents match' : 'No documents uploaded yet'} hint={mayUpload && !query && !category && !group ? 'Use the form above to add the first one.' : undefined} />
          ) : (
            <div className="hms-table-wrap">
              <table className="hms-table">
                <thead><tr><th>Document</th><th>Category</th><th>Type</th><th className="num">Size</th><th>Uploaded</th><th /></tr></thead>
                <tbody>
                  {rows.map(doc => (
                    <tr key={doc.id}>
                      <td>
                        <button type="button" className="hms-link" onClick={() => setDialog({ kind: 'preview', doc })}>{doc.title || doc.fileName}</button>{doc.version > 1 && <> <Badge value="INFO" label={`v${doc.version}`} /></>}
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
                        {doc.version > 1 && <>{' '}<button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'versions', doc })}>Versions</button></>}
                        {mayUpload && doc.current && <>{' '}<button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'replace', doc })}>Replace</button></>}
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
      {dialog?.kind === 'replace' && <ReplaceModal doc={dialog.doc} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setVersion(value => value + 1); }} />}
      {dialog?.kind === 'versions' && <VersionsModal doc={dialog.doc} onClose={() => setDialog(null)} onPreview={item => setDialog({ kind: 'preview', doc: item })} onDownload={downloadFile} />}
      {dialog?.kind === 'remove' && <RemoveModal doc={dialog.doc} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setVersion(value => value + 1); }} />}
    </div>
  );
}
