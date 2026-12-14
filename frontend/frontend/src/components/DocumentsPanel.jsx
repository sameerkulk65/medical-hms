import { useEffect, useRef, useState } from 'react';
import { api, apiBlob, apiUpload, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, useDebounced, formatDateTime } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, Pagination, SearchBox, Spinner, useFeedback } from './ui';
import { imagesToPdf } from '../utils/imagesToPdf';
import { suggestCropBox, cropToCanvas } from '../utils/autoCrop';

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_FILES = 20; // per batch
const ACCEPT = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
const TYPES = ['application/pdf', 'image/jpeg', 'image/png'];

// Any of these lets a user see the panel; the server decides per category.
const READ_KEYS = ['reports:read', 'admissions:read', 'discharge:read', 'insurance:read', 'lab:read', 'prescriptions:read'];
const UPLOAD_KEYS = ['reports:upload', 'admissions:create', 'discharge:write', 'insurance:manage', 'lab:process', 'prescriptions:write'];

export const formatBytes = bytes => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PreviewModal({ doc, onClose }) {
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

const MIN_CROP = 0.06;
const HANDLES = [
  { id: 'nw', x: 0, y: 0, cursor: 'nwse-resize' }, { id: 'n', x: 0.5, y: 0, cursor: 'ns-resize' }, { id: 'ne', x: 1, y: 0, cursor: 'nesw-resize' },
  { id: 'w', x: 0, y: 0.5, cursor: 'ew-resize' }, { id: 'e', x: 1, y: 0.5, cursor: 'ew-resize' },
  { id: 'sw', x: 0, y: 1, cursor: 'nesw-resize' }, { id: 's', x: 0.5, y: 1, cursor: 'ns-resize' }, { id: 'se', x: 1, y: 1, cursor: 'nwse-resize' }
];

// The photo with a crop frame on top. The frame can be moved by dragging inside it and resized
// by its corners and edges. `box` is { x0, y0, x1, y1 } as fractions of the photo.
function CropFrame({ url, box, onChange, imgRef, disabled }) {
  const wrapRef = useRef(null);
  const drag = useRef(null);

  function begin(event, mode) {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Capture is only a convenience; dragging still works without it.
    }
    drag.current = { mode, startX: event.clientX, startY: event.clientY, start: { ...box } };
  }

  function move(event) {
    const state = drag.current;
    const wrap = wrapRef.current;
    if (!state || !wrap) return;

    const rect = wrap.getBoundingClientRect();
    const dx = (event.clientX - state.startX) / rect.width;
    const dy = (event.clientY - state.startY) / rect.height;
    const clamp = value => Math.min(1, Math.max(0, value));
    let { x0, y0, x1, y1 } = state.start;

    if (state.mode === 'move') {
      const width = x1 - x0;
      const height = y1 - y0;
      x0 = Math.min(1 - width, Math.max(0, x0 + dx));
      y0 = Math.min(1 - height, Math.max(0, y0 + dy));
      x1 = x0 + width;
      y1 = y0 + height;
    } else {
      if (state.mode.includes('w')) x0 = Math.min(x1 - MIN_CROP, clamp(x0 + dx));
      if (state.mode.includes('e')) x1 = Math.max(x0 + MIN_CROP, clamp(x1 + dx));
      if (state.mode.includes('n')) y0 = Math.min(y1 - MIN_CROP, clamp(y0 + dy));
      if (state.mode.includes('s')) y1 = Math.max(y0 + MIN_CROP, clamp(y1 + dy));
    }

    onChange({ x0, y0, x1, y1 });
  }

  function end() {
    drag.current = null;
  }

  const pct = value => `${(value * 100).toFixed(2)}%`;

  return (
    <div
      ref={wrapRef}
      style={{ position: 'relative', display: 'inline-block', lineHeight: 0, maxWidth: '100%', overflow: 'hidden', borderRadius: 6, touchAction: 'none', userSelect: 'none' }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <img ref={imgRef} src={url} alt="Captured photo preview" draggable={false} style={{ maxWidth: '100%', maxHeight: '56vh', display: 'block' }} />
      <div
        role="group"
        aria-label="Crop frame. Drag to move, drag the corners or edges to resize."
        onPointerDown={event => begin(event, 'move')}
        style={{
          position: 'absolute', left: pct(box.x0), top: pct(box.y0), width: pct(box.x1 - box.x0), height: pct(box.y1 - box.y0),
          boxShadow: '0 0 0 9999px rgba(3, 12, 20, 0.62)', outline: '2px solid #ffffff', cursor: disabled ? 'default' : 'move'
        }}
      >
        {HANDLES.map(handle => (
          <span
            key={handle.id}
            onPointerDown={event => begin(event, handle.id)}
            style={{
              position: 'absolute', left: `${handle.x * 100}%`, top: `${handle.y * 100}%`, width: 20, height: 20, marginLeft: -10, marginTop: -10,
              background: '#087e8b', border: '2px solid #fff', borderRadius: 4, cursor: handle.cursor, boxSizing: 'border-box'
            }}
          />
        ))}
      </div>
    </div>
  );
}

function CameraCaptureModal({ categoryLabel, onUploadNow, onAddPage, onFallbackFile, onClose }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [facingMode, setFacingMode] = useState('environment');
  const [starting, setStarting] = useState(true);
  const [cameraError, setCameraError] = useState('');
  const [captured, setCaptured] = useState(null);
  const photoRef = useRef(null);
  const [title, setTitle] = useState(() => `${categoryLabel || 'Patient photo'} · ${new Date().toLocaleDateString('en-IN')}`);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
  };

  const hasPhoto = Boolean(captured);

  useEffect(() => {
    if (hasPhoto) {
      stopStream();
      return undefined;
    }

    let cancelled = false;
    setStarting(true);
    setCameraError('');

    if (!navigator.mediaDevices?.getUserMedia) {
      setStarting(false);
      setCameraError('Live camera access is not available in this browser. Choose a photo file instead.');
      return undefined;
    }

    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facingMode }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false
    })
      .then(stream => {
        if (cancelled) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
        setStarting(false);
      })
      .catch(() => {
        if (cancelled) return;
        setStarting(false);
        setCameraError('Could not open the camera. Allow camera permission or choose a photo file from your device.');
      });

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [facingMode, hasPhoto]); // eslint-disable-line react-hooks/exhaustive-deps

  // Free the photo URL when the dialog closes.
  const capturedRef = useRef(null);
  capturedRef.current = captured;
  useEffect(() => () => {
    const last = capturedRef.current;
    if (last?.url) URL.revokeObjectURL(last.url);
  }, []);

  function captureFrame() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setCameraError('Camera is still getting ready. Please try again in a moment.');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    let autoBox;
    try {
      autoBox = suggestCropBox(canvas);
    } catch {
      autoBox = { x0: 0, y0: 0, x1: 1, y1: 1 };
    }

    canvas.toBlob(blob => {
      if (!blob) {
        setCameraError('Could not capture the photo. Please try again.');
        return;
      }
      const file = new File([blob], `camera-photo-${stamp}.jpg`, { type: 'image/jpeg' });
      setCaptured({ file, url: URL.createObjectURL(file), stamp, autoBox, box: autoBox });
      setUploadError('');
    }, 'image/jpeg', 0.92);
  }

  function setBox(box) {
    setCaptured(current => (current ? { ...current, box } : current));
  }

  // The file to save: the photo cut to the crop frame (or the untouched photo when the frame covers all of it).
  function buildFile() {
    const { file, box, stamp } = captured;
    const whole = box.x0 <= 0.005 && box.y0 <= 0.005 && box.x1 >= 0.995 && box.y1 >= 0.995;
    const img = photoRef.current;

    if (whole || !img || !img.naturalWidth) return Promise.resolve(file);

    return new Promise(resolve => {
      cropToCanvas(img, img.naturalWidth, img.naturalHeight, box).toBlob(blob => {
        resolve(blob ? new File([blob], `camera-photo-${stamp}-cropped.jpg`, { type: 'image/jpeg' }) : file);
      }, 'image/jpeg', 0.92);
    });
  }

  function retake() {
    if (captured?.url) URL.revokeObjectURL(captured.url);
    setCaptured(null);
    setUploadError('');
  }

  async function addToScan() {
    setUploading(true);
    try {
      onAddPage(await buildFile());
      onClose();
    } catch (err) {
      setUploadError(describeError(err));
      setUploading(false);
    }
  }

  async function uploadDirect() {
    if (!captured?.file) return;
    setUploading(true);
    setUploadError('');
    try {
      await onUploadNow(await buildFile(), title.trim());
    } catch (err) {
      setUploadError(describeError(err));
      setUploading(false);
    }
  }

  return (
    <Modal title="Take photo" onClose={onClose} size="large">
      {cameraError && (
        <div className="hms-error" role="alert">
          {cameraError}
        </div>
      )}
      {uploadError && (
        <div className="hms-error" role="alert">
          {uploadError}
        </div>
      )}

      {!captured ? (
        <>
          <div style={{ position: 'relative', background: '#07131d', borderRadius: 10, overflow: 'hidden', minHeight: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <video ref={videoRef} autoPlay playsInline muted style={{ width: '100%', maxHeight: '62vh', objectFit: 'contain', display: cameraError ? 'none' : 'block' }} />
            {starting && !cameraError && <Spinner label="Opening camera…" />}
          </div>
          <div className="hms-modal-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div className="hms-inline-form">
              <button type="button" className="hms-btn ghost" onClick={() => setFacingMode(mode => (mode === 'environment' ? 'user' : 'environment'))}>
                Switch camera
              </button>
              <button type="button" className="hms-btn ghost" onClick={() => { stopStream(); onClose(); onFallbackFile(); }}>
                Choose photo file
              </button>
            </div>
            <div className="hms-inline-form">
              <button type="button" className="hms-btn ghost" onClick={() => { stopStream(); onClose(); }}>Cancel</button>
              <button type="button" className="hms-btn primary" disabled={starting || Boolean(cameraError)} onClick={captureFrame}>
                Capture photo
              </button>
            </div>
          </div>
        </>
      ) : (
        <>
          <div style={{ background: '#07131d', borderRadius: 10, overflow: 'hidden', padding: 8, textAlign: 'center' }}>
            <CropFrame url={captured.url} box={captured.box} onChange={setBox} imgRef={photoRef} disabled={uploading} />
          </div>
          <p className="hms-muted" style={{ margin: '8px 0 0', fontSize: 13 }}>
            The frame starts on the page found automatically. Drag it to move, or drag a corner or edge to resize it.
          </p>
          <div style={{ marginTop: 12 }}>
            <Field label="Document name">
              <input value={title} maxLength={150} onChange={event => setTitle(event.target.value)} disabled={uploading} />
            </Field>
          </div>
          <div className="hms-modal-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div className="hms-inline-form">
              <button type="button" className="hms-btn ghost" disabled={uploading} onClick={retake}>Retake</button>
              <button type="button" className="hms-btn ghost" disabled={uploading} onClick={() => setBox(captured.autoBox)}>Auto-detect page</button>
              <button type="button" className="hms-btn ghost" disabled={uploading} onClick={() => setBox({ x0: 0, y0: 0, x1: 1, y1: 1 })}>Use full photo</button>
            </div>
            <div className="hms-inline-form">
              <button type="button" className="hms-btn ghost" disabled={uploading} onClick={addToScan}>
                Add to multi-page scan
              </button>
              <button type="button" className="hms-btn primary" disabled={uploading} onClick={uploadDirect}>
                {uploading ? 'Uploading…' : 'Upload photo'}
              </button>
            </div>
          </div>
        </>
      )}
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

function ManageCategoriesModal({ mayManage, onSelectCategory, onChanged, onClose }) {
  const { toast } = useFeedback();
  const state = useAsync(() => api('/documents/categories', { params: { includeInactive: 'true' } }).then(res => res.data || []), []);
  const [newLabel, setNewLabel] = useState('');
  const [editingKey, setEditingKey] = useState('');
  const [editingLabel, setEditingLabel] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [error, setError] = useState('');

  const items = state.data || [];
  const active = items.filter(item => item.isActive);
  const removed = items.filter(item => !item.isActive);

  async function addCategory(event) {
    event.preventDefault();
    const label = newLabel.trim();

    if (label.length < 2) return setError('Enter a category name (at least 2 characters).');

    setError('');
    setBusyKey('__add__');

    try {
      const res = await api('/documents/categories', { method: 'POST', body: { label } });

      toast.success(res.message || 'Category added.');
      setNewLabel('');
      if (res.data?.value) onSelectCategory?.(res.data.value);
      await state.reload();
      onChanged?.();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusyKey('');
    }
  }

  async function saveRename(key) {
    const label = editingLabel.trim();

    if (label.length < 2) return setError('Category name must be at least 2 characters.');

    setError('');
    setBusyKey(key);

    try {
      const res = await api(`/documents/categories/${encodeURIComponent(key)}`, { method: 'PATCH', body: { label } });

      toast.success(res.message || 'Category updated.');
      setEditingKey('');
      setEditingLabel('');
      await state.reload();
      onChanged?.();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusyKey('');
    }
  }

  async function removeCategory(item) {
    setError('');
    setBusyKey(item.value);

    try {
      const res = await api(`/documents/categories/${encodeURIComponent(item.value)}`, { method: 'DELETE' });

      toast.success(res.message || 'Category removed.');
      await state.reload();
      onChanged?.();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusyKey('');
    }
  }

  async function restoreCategory(item) {
    setError('');
    setBusyKey(item.value);

    try {
      const res = await api(`/documents/categories/${encodeURIComponent(item.value)}`, { method: 'PATCH', body: { isActive: true } });

      toast.success(`Restored "${item.label}".`);
      if (res.data?.value) onSelectCategory?.(res.data.value);
      await state.reload();
      onChanged?.();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusyKey('');
    }
  }

  return (
    <Modal title="Manage document categories" onClose={onClose}>
      {error && <div className="hms-error" role="alert">{error}</div>}
      {state.error && <ErrorBanner error={state.error} onRetry={state.reload} />}

      {mayManage && (
        <form onSubmit={addCategory} className="hms-inline-form" style={{ marginBottom: 14 }}>
          <input
            className="hms-input"
            style={{ flex: 1, minWidth: 200 }}
            value={newLabel}
            maxLength={80}
            onChange={event => setNewLabel(event.target.value)}
            placeholder="New category name (e.g. Vaccination card, Referral letter)"
            disabled={busyKey === '__add__'}
          />
          <button type="submit" className="hms-btn primary" disabled={busyKey === '__add__'}>
            {busyKey === '__add__' ? 'Adding…' : '+ Add category'}
          </button>
        </form>
      )}

      {state.loading && !state.data ? <Spinner label="Loading categories…" /> : (
        <>
          <p className="hms-muted" style={{ margin: '0 0 8px', fontSize: 13 }}>
            Active categories ({active.length}) — existing uploaded documents remain viewable even if you remove a category.
          </p>
          <ul className="doc-cat-manage">
            {active.map(item => (
              <li key={item.value}>
                {editingKey === item.value ? (
                  <div className="hms-inline-form" style={{ flex: 1 }}>
                    <input
                      className="hms-input"
                      style={{ flex: 1 }}
                      value={editingLabel}
                      maxLength={80}
                      onChange={event => setEditingLabel(event.target.value)}
                    />
                    <button type="button" className="hms-btn small primary" disabled={busyKey === item.value} onClick={() => saveRename(item.value)}>Save</button>
                    <button type="button" className="hms-btn small ghost" onClick={() => { setEditingKey(''); setEditingLabel(''); }}>Cancel</button>
                  </div>
                ) : (
                  <>
                    <span>{item.label} {!item.isBuiltIn && <small className="hms-muted">· custom</small>}</span>
                    {mayManage && (
                      <div className="hms-inline-form">
                        <button type="button" className="hms-btn small ghost" disabled={Boolean(busyKey)} onClick={() => { setEditingKey(item.value); setEditingLabel(item.label); }}>Rename</button>
                        <button type="button" className="hms-btn small danger-ghost" disabled={Boolean(busyKey) || active.length <= 1} onClick={() => removeCategory(item)}>Remove</button>
                      </div>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>

          {removed.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <p className="hms-muted" style={{ margin: '0 0 8px', fontSize: 13 }}>Removed categories ({removed.length})</p>
              <ul className="doc-cat-manage is-removed">
                {removed.map(item => (
                  <li key={item.value}>
                    <span className="hms-muted">{item.label}</span>
                    {mayManage && (
                      <button type="button" className="hms-btn small ghost" disabled={Boolean(busyKey)} onClick={() => restoreCategory(item)}>Restore</button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      <div className="hms-modal-actions">
        <button type="button" className="hms-btn ghost" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}

export default function DocumentsPanel({ patientId, admissionId, claimId, patientInsuranceId, preAuthorizationId, categories: onlyCategories, defaultCategory }) {
  const { can } = useAuth();
  const { toast } = useFeedback();
  const mayRead = READ_KEYS.some(key => can(key));
  const mayUpload = UPLOAD_KEYS.some(key => can(key));
  const mayManageCategories = mayUpload || can('patients:update');
  const mayRemove = can('patients:archive');

  const [version, setVersion] = useState(0); // bump after an upload, removal or category update
  const meta = useAsync(() => api('/documents/categories'), [version]);
  const allCategories = (meta.data?.data || []).filter(item => !onlyCategories || onlyCategories.includes(item.value) || onlyCategories.includes(item.baseCategory));

  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(null);
  const [dragging, setDragging] = useState(false);
  const query = useDebounced(search);

  const patientLevel = !admissionId && !claimId && !patientInsuranceId && !preAuthorizationId && !onlyCategories;
  const summary = useAsync(
    () => (mayRead && patientLevel ? api(`/documents/patient/${patientId}/summary`) : Promise.resolve({ data: { categories: [], total: 0 } })),
    [patientId, patientLevel, mayRead, version]
  );

  const list = useAsync(
    () => (mayRead
      ? api(`/documents/patient/${patientId}`, { params: { page, limit: 8, category: category || undefined, search: query, admissionId, claimId, patientInsuranceId, preAuthorizationId } })
      : Promise.resolve({ data: [], pagination: null })),
    [patientId, page, category, query, admissionId, claimId, patientInsuranceId, preAuthorizationId, version]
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
    if (!allCategories.length) return;
    if (!form.category || !allCategories.some(item => item.value === form.category)) {
      const preferred = allCategories.find(item => item.value === defaultCategory)?.value || allCategories[0].value;
      setForm(previous => ({ ...previous, category: preferred }));
    }
  }, [allCategories, defaultCategory, form.category]);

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

      if (queue.length >= MAX_FILES) {
        throw new Error(`Remove at least one file from the upload queue first (limit ${MAX_FILES}).`);
      }

      addToQueue([pdf]);
      clearPages();
    } catch (err) {
      setError(err.message || 'The pages could not be combined.');
    } finally {
      setBusy(false);
    }
  }

  function pagesAsImages() {
    const remaining = MAX_FILES - queue.length;
    if (remaining <= 0) {
      setError(`The upload queue already has ${MAX_FILES} files.`);
      return;
    }

    const toAdd = pages.slice(0, remaining);
    addToQueue(toAdd.map(page => page.file));
    if (toAdd.length === pages.length) {
      clearPages();
    } else {
      toAdd.forEach(page => URL.revokeObjectURL(page.url));
      setPages(prev => prev.slice(toAdd.length));
      toast.info(`Added ${toAdd.length} photo(s); ${pages.length - toAdd.length} kept because queue limit is ${MAX_FILES}.`);
    }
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

  async function uploadCameraPhoto(file, title) {
    if (!form.category) throw new Error('Choose a document category first.');

    await apiUpload(`/documents/patient/${patientId}`, file, {
      category: form.category,
      title: title || file.name,
      description: form.description.trim(),
      admissionId: admissionId || admissionLink || undefined,
      claimId,
      patientInsuranceId,
      preAuthorizationId
    });

    toast.success('Photo uploaded.');
    setForm(previous => ({ ...previous, description: '' }));
    setPage(1);
    setVersion(value => value + 1);
    setDialog(null);
  }

  function addCapturedPage(file) {
    setPages(previous => [...previous, {
      key: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      url: URL.createObjectURL(file),
      file
    }]);
  }

  if (!mayRead && !mayUpload) {
    return <EmptyState title="Documents are not available to your role" hint="Ask an administrator if you need access." />;
  }

  const rows = list.data?.data || [];
  const summaryCategories = summary.data?.data?.categories || [];
  const summaryTotal = summary.data?.data?.total || 0;

  function handleDrop(event) {
    event.preventDefault();
    setDragging(false);
    const dropped = Array.from(event.dataTransfer?.files || []);

    if (dropped.length) addToQueue(dropped);
  }

  return (
    <div>
      {mayUpload && (
        <form
          onSubmit={submit}
          noValidate
          className={`hms-panel doc-upload-card${dragging ? ' is-dragging' : ''}`}
          style={{ marginBottom: 16 }}
          onDragOver={event => { event.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <div className="hms-panel-body">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              <h4 style={{ margin: 0 }}>Upload document</h4>
              {mayManageCategories && !onlyCategories && (
                <button type="button" className="hms-btn small ghost" onClick={() => setDialog({ kind: 'categories' })}>
                  + Add / Remove categories
                </button>
              )}
            </div>
            {error && <div className="hms-error" role="alert">{error}</div>}

            <div className="hms-form-grid">
              <Field label="Category *">
                <select value={form.category} onChange={event => setForm({ ...form, category: event.target.value })}>
                  {allCategories.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
              </Field>
              {patientLevel && (admissions.data || []).length > 0 && (
                <Field label="Admission (optional)">
                  <select value={admissionLink} onChange={event => setAdmissionLink(event.target.value)}>
                    <option value="">Not linked to an admission</option>
                    {(admissions.data || []).map(item => <option key={item.id} value={item.id}>{item.admissionNumber} · {formatDateTime(item.admittedAt)}{item.dischargedAt ? '' : ' · current'}</option>)}
                  </select>
                </Field>
              )}
              <Field label="Notes (optional)" wide={!patientLevel || (admissions.data || []).length === 0}>
                <input value={form.description} maxLength={1000} placeholder="Optional note for this upload" onChange={event => setForm({ ...form, description: event.target.value })} />
              </Field>
            </div>

            <div className="doc-dropzone">
              <div className="hms-inline-form">
                <button type="button" className="hms-btn ghost" onClick={() => fileInput.current.click()}>Choose files…</button>
                <button type="button" className="hms-btn ghost" onClick={() => setDialog({ kind: 'camera' })}>Take photo</button>
                <span className="hms-muted" style={{ fontSize: 13 }}>or drop PDF, JPG or PNG files here (up to {formatBytes(MAX_BYTES)} each)</span>
                <input ref={fileInput} type="file" accept={ACCEPT} multiple onChange={choose} hidden />
                <input ref={cameraInput} type="file" accept="image/jpeg,image/png" capture="environment" onChange={takePage} hidden />
              </div>
              {queue.length > 0 && (
                <button type="submit" className="hms-btn primary" disabled={busy}>
                  {busy ? 'Uploading…' : queue.length > 1 ? `Upload ${queue.length} files` : 'Upload'}
                </button>
              )}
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
                  <button type="button" className="hms-btn small" disabled={busy} onClick={() => setDialog({ kind: 'camera' })}>Add another page</button>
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
          </div>
        </form>
      )}

      {mayRead && patientLevel && summaryCategories.length > 0 && (
        <div className="doc-sections-bar" role="region" aria-label="Document categories">
          <button
            type="button"
            className={`doc-section-pill${category === '' ? ' is-active' : ''}`}
            onClick={() => { setCategory(''); setPage(1); }}
          >
            <span>All documents</span>
            <b>{summaryTotal}</b>
          </button>
          {summaryCategories.map(item => {
            const active = category === item.key;

            return (
              <button
                key={item.key}
                type="button"
                className={`doc-section-pill${active ? ' is-active' : ''}`}
                onClick={() => {
                  const next = active ? '' : item.key;

                  setCategory(next);
                  if (next && item.canUpload) setForm(previous => ({ ...previous, category: next }));
                  setPage(1);
                }}
              >
                <span>{item.label}</span>
                <b>{item.count}</b>
              </button>
            );
          })}
        </div>
      )}
      {summary.error && patientLevel && <ErrorBanner error={summary.error} onRetry={summary.reload} />}

      {mayRead && (
        <>
          <div className="hms-toolbar">
            <SearchBox value={search} onChange={value => { setSearch(value); setPage(1); }} placeholder="Search name, file or description" />
            {(!patientLevel || summaryCategories.length === 0) && (
              <select className="hms-input" style={{ width: 'auto' }} value={category} onChange={event => { setCategory(event.target.value); setPage(1); }} aria-label="Filter by category">
                <option value="">All categories</option>
                {allCategories.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            )}
          </div>

          <ErrorBanner error={list.error} onRetry={list.reload} />

          {list.loading && !list.data ? <Spinner /> : rows.length === 0 && !list.error ? (
            <EmptyState title={query || category ? 'No documents match' : 'No documents uploaded yet'} hint={mayUpload && !query && !category ? 'Choose a file or take a photo above to upload.' : undefined} />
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

      {dialog?.kind === 'categories' && (
        <ManageCategoriesModal
          mayManage={mayManageCategories}
          onSelectCategory={key => setForm(previous => ({ ...previous, category: key }))}
          onChanged={() => {
            setCategory('');
            setPage(1);
            setVersion(value => value + 1);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'camera' && (
        <CameraCaptureModal
          categoryLabel={allCategories.find(item => item.value === form.category)?.label}
          onUploadNow={uploadCameraPhoto}
          onAddPage={addCapturedPage}
          onFallbackFile={() => cameraInput.current?.click()}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'preview' && <PreviewModal doc={dialog.doc} onClose={() => { setDialog(null); list.reload(); }} />}
      {dialog?.kind === 'history' && <HistoryModal doc={dialog.doc} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'replace' && <ReplaceModal doc={dialog.doc} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setVersion(value => value + 1); }} />}
      {dialog?.kind === 'versions' && <VersionsModal doc={dialog.doc} onClose={() => setDialog(null)} onPreview={item => setDialog({ kind: 'preview', doc: item })} onDownload={downloadFile} />}
      {dialog?.kind === 'remove' && <RemoveModal doc={dialog.doc} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setVersion(value => value + 1); }} />}
    </div>
  );
}
