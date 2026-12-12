import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle, Search, X } from 'lucide-react';
import { describeError } from '../api/client';

// ---- Feedback: toasts and confirmation dialogs ---------------------------

const FeedbackContext = createContext(null);

export function FeedbackProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [dialog, setDialog] = useState(null);
  const nextId = useRef(1);

  const dismiss = useCallback(id => setToasts(list => list.filter(item => item.id !== id)), []);

  const push = useCallback((tone, message) => {
    const id = nextId.current++;

    setToasts(list => [...list.slice(-3), { id, tone, message }]);
    setTimeout(() => dismiss(id), tone === 'error' ? 7000 : 4500);
  }, [dismiss]);

  const toast = useRef({
    success: message => push('success', message),
    error: error => push('error', typeof error === 'string' ? error : describeError(error))
  });

  const confirm = useCallback(
    options => new Promise(resolve => setDialog({ ...options, resolve })),
    []
  );

  const answer = value => {
    dialog.resolve(value);
    setDialog(null);
  };

  return (
    <FeedbackContext.Provider value={{ toast: toast.current, confirm }}>
      {children}

      <div className="hms-toasts" aria-live="polite">
        {toasts.map(item => (
          <div key={item.id} className={`hms-toast ${item.tone}`} role={item.tone === 'error' ? 'alert' : 'status'}>
            <span className="hms-toast-body">
              {item.tone === 'error' ? <AlertCircle size={17} aria-hidden="true" /> : <CheckCircle2 size={17} aria-hidden="true" />}
              <span>{item.message}</span>
            </span>
            <button type="button" aria-label="Dismiss" onClick={() => dismiss(item.id)}>×</button>
          </div>
        ))}
      </div>

      {dialog && (
        <Modal title={dialog.title || 'Please confirm'} onClose={() => answer(false)} size="small" overlayClass="confirm-overlay">
          <p className="hms-confirm-text">{dialog.message}</p>
          <div className="hms-modal-actions">
            <button type="button" className="hms-btn ghost" onClick={() => answer(false)}>Cancel</button>
            <button type="button" className={`hms-btn ${dialog.danger ? 'danger' : 'primary'}`} onClick={() => answer(true)}>
              {dialog.confirmLabel || 'Confirm'}
            </button>
          </div>
        </Modal>
      )}
    </FeedbackContext.Provider>
  );
}

export function useFeedback() {
  const context = useContext(FeedbackContext);

  if (!context) throw new Error('useFeedback must be used inside FeedbackProvider');

  return context;
}

// ---- Layout pieces -------------------------------------------------------

let openModalCount = 0;

export function Modal({ title, onClose, children, size, overlayClass }) {
  const ref = useRef(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const onKey = event => event.key === 'Escape' && onCloseRef.current();

    openModalCount += 1;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    ref.current?.querySelector('input, select, textarea, button')?.focus();

    return () => {
      document.removeEventListener('keydown', onKey);
      openModalCount = Math.max(0, openModalCount - 1);
      if (openModalCount === 0) document.body.style.overflow = '';
    };
  }, []);

  return (
    <div className={`hms-overlay ${overlayClass || ''}`} onMouseDown={event => event.target === event.currentTarget && onClose()}>
      <div className={`hms-modal ${size || ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="hms-modal-head">
          <h3>{title}</h3>
          <button type="button" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className="hms-modal-body">{children}</div>
      </div>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="hms-page-head">
      <div>
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="hms-page-actions">{actions}</div>}
    </div>
  );
}

export function Panel({ title, subtitle, actions, children, flush, className = '' }) {
  return (
    <section className={`hms-panel ${className}`.trim()}>
      {(title || actions) && (
        <div className="hms-panel-head">
          <div>
            {title && <h3>{title}</h3>}
            {subtitle && <p>{subtitle}</p>}
          </div>
          {actions && <div className="hms-page-actions">{actions}</div>}
        </div>
      )}
      {children != null && children !== false && (
        <div className={flush ? '' : 'hms-panel-body'}>{children}</div>
      )}
    </section>
  );
}

export function StatCard({ label, value, hint, tone, loading }) {
  return (
    <div className={`hms-stat ${tone || ''}`}>
      <p>{label}</p>
      <strong>{loading ? '…' : value}</strong>
      {hint && <small>{hint}</small>}
    </div>
  );
}

export function Spinner({ label = 'Loading…' }) {
  return (
    <div className="hms-loading" role="status">
      <span className="hms-spinner" aria-hidden="true" />
      {label}
    </div>
  );
}

export function EmptyState({ title, hint, action }) {
  return (
    <div className="hms-empty">
      <strong>{title}</strong>
      {hint && <p>{hint}</p>}
      {action}
    </div>
  );
}

export function ErrorBanner({ error, onRetry }) {
  if (!error) return null;

  return (
    <div className="hms-error" role="alert">
      <span>{describeError(error)}</span>
      {onRetry && <button type="button" className="hms-btn small ghost" onClick={onRetry}>Retry</button>}
    </div>
  );
}

const TONES = {
  success: ['PAID', 'COMPLETED', 'ACTIVE', 'DISPENSED', 'AVAILABLE', 'OK', 'NORMAL', 'VERIFIED', 'DISCHARGED'],
  warning: ['PARTIALLY_PAID', 'PARTIALLY_DISPENSED', 'SAMPLE_COLLECTED', 'IN_PROCESSING', 'LOW', 'URGENT', 'ON_LEAVE', 'ISSUED_RX', 'HIGH', 'CHECKED_IN', 'IN_CONSULTATION', 'ADMITTED', 'NEAR_EXPIRY'],
  danger: ['CANCELLED', 'NO_SHOW', 'OUT', 'CRITICAL', 'STAT', 'INACTIVE', 'EMERGENCY', 'DECEASED', 'SUSPENDED'],
  info: ['SCHEDULED', 'ORDERED', 'ISSUED', 'ROUTINE', 'OUTPATIENT', 'DRAFT', 'RESCHEDULED']
};

export function Badge({ value, label }) {
  const tone = Object.keys(TONES).find(key => TONES[key].includes(value)) || 'neutral';

  return <span className={`hms-badge ${tone}`}>{label || String(value || '—').replace(/_/g, ' ').toLowerCase()}</span>;
}

export function Pagination({ pagination, onPage }) {
  if (!pagination) return null;

  const pages = pagination.pages || pagination.totalPages || 1;

  if (pages <= 1 && pagination.total <= (pagination.limit || 0)) {
    return <p className="hms-count">{pagination.total} record{pagination.total === 1 ? '' : 's'}</p>;
  }

  return (
    <div className="hms-pagination">
      <span>{pagination.total} records · page {pagination.page} of {pages}</span>
      <div>
        <button type="button" className="hms-btn small ghost" disabled={pagination.page <= 1} onClick={() => onPage(pagination.page - 1)}>Previous</button>
        <button type="button" className="hms-btn small ghost" disabled={pagination.page >= pages} onClick={() => onPage(pagination.page + 1)}>Next</button>
      </div>
    </div>
  );
}

export function Field({ label, error, hint, children, wide }) {
  return (
    <label className={`hms-field ${wide ? 'wide' : ''} ${error ? 'has-error' : ''}`}>
      <span>{label}</span>
      {children}
      {hint && !error && <small>{hint}</small>}
      {error && <small className="err">{error}</small>}
    </label>
  );
}

export function SearchBox({ value, onChange, placeholder }) {
  return (
    <div className="hms-search-wrap">
      <Search size={15} className="hms-search-icon" aria-hidden="true" />
      <input
        type="search"
        className="hms-input hms-search"
        value={value}
        placeholder={placeholder || 'Search…'}
        onChange={event => onChange(event.target.value)}
        aria-label={placeholder || 'Search'}
      />
      {value && (
        <button
          type="button"
          className="hms-search-clear"
          aria-label="Clear search"
          onClick={() => onChange('')}
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="hms-tabs" role="tablist">
      {tabs.map(tab => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          aria-selected={value === tab.value}
          className={value === tab.value ? 'active' : ''}
          onClick={() => onChange(tab.value)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
