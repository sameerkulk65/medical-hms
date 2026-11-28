import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// Hash router: #/patients, #/patients/<id>. No dependency, survives reloads.
function parseHash(hash) {
  return hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);
}

// Query part of the hash: #/reset-password?token=abc gives { token: 'abc' }.
// It lives after the # so browsers never send it to any server.
export function getHashParams() {
  const query = window.location.hash.split('?')[1] || '';

  return new URLSearchParams(query);
}

export function useHashRoute() {
  // The whole hash is tracked (not only the path), so a change of the query part,
  // for example a different ?token=, re-renders the page too.
  const [hash, setHash] = useState(() => window.location.hash);
  const segments = useMemo(() => parseHash(hash), [hash]);

  useEffect(() => {
    const onChange = () => setHash(window.location.hash);

    window.addEventListener('hashchange', onChange);

    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  const navigate = useCallback(path => {
    window.location.hash = `/${path.replace(/^\/+/, '')}`;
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
