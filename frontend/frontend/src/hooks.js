import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// Hash router: #/patients, #/patients/<id>. Also supports direct path URLs like /reset-password?token=...
function parseHash(hash, pathname = '') {
  const cleaned = String(hash || '').replace(/^[#/]+/, '').split('?')[0].split('/').filter(Boolean);

  if (cleaned.length > 0) return cleaned;

  return String(pathname || '').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
}

// Query part of the hash or search: #/reset-password?token=abc or /reset-password?token=abc.
export function getHashParams() {
  const hashQuery = window.location.hash.split('?')[1] || '';

  if (hashQuery) return new URLSearchParams(hashQuery);

  return new URLSearchParams(window.location.search.replace(/^\?/, ''));
}

export function useHashRoute() {
  // Track both hash and pathname so email reset links resolve cleanly even without #.
  const [locationKey, setLocationKey] = useState(() => `${window.location.pathname}${window.location.search}${window.location.hash}`);
  const segments = useMemo(() => parseHash(window.location.hash, window.location.pathname), [locationKey]);

  useEffect(() => {
    const onChange = () => setLocationKey(`${window.location.pathname}${window.location.search}${window.location.hash}`);

    window.addEventListener('hashchange', onChange);
    window.addEventListener('popstate', onChange);

    return () => {
      window.removeEventListener('hashchange', onChange);
      window.removeEventListener('popstate', onChange);
    };
  }, []);

  const navigate = useCallback(path => {
    const target = `/${path.replace(/^\/+/, '')}`;
    if (window.location.pathname !== '/' && window.history?.replaceState) {
      window.history.replaceState(null, '', `/${window.location.search}#${target}`);
    }
    window.location.hash = target;
    setLocationKey(`${window.location.pathname}${window.location.search}${window.location.hash}`);
  }, []);

  return { segments, navigate };
}

// Runs an async loader and tracks loading / error / data. Stale responses are
// ignored, so fast typing in a search box cannot show out-of-date results.
export function useAsync(loader, deps) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const counter = useRef(0);
  const loaderRef = useRef(loader);

  loaderRef.current = loader;

  const run = useCallback(() => {
    const id = ++counter.current;

    setState(previous => ({ ...previous, loading: true, error: null }));

    return loaderRef.current()
      .then(data => {
        if (id === counter.current) setState({ data, loading: false, error: null });
      })
      .catch(error => {
        if (id === counter.current) setState(previous => ({ data: previous.data, loading: false, error }));
      });
  }, []);

  useEffect(() => {
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { ...state, reload: run };
}

export function useDebounced(value, delay = 350) {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);

    return () => clearTimeout(timer);
  }, [value, delay]);

  return debounced;
}

export const formatDate = value =>
  value ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

export const formatDateTime = value =>
  value
    ? new Date(value).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—';

const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

export const formatMoney = value => currency.format(Number(value || 0));

export const titleCase = value =>
  String(value || '')
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase());

export const fullName = person => (person ? `${person.firstName || ''} ${person.lastName || ''}`.trim() : '');

// <input type="datetime-local"> value <-> ISO string
export function toLocalInput(date) {
  const value = new Date(date);
  const offset = value.getTimezoneOffset() * 60000;

  return new Date(value.getTime() - offset).toISOString().slice(0, 16);
}
