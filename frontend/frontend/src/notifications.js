import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api/client';
import { useAuth } from './auth/AuthContext';
import { useFeedback } from './components/ui';

const POLL_INTERVAL_MS = 45000;
const REFRESH_EVENT = 'medicare:notifications-refresh';
const READ_SYNC_EVENT = 'medicare:notifications-read';

function readStoredIds(userId) {
  if (!userId) return [];
  try {
    const raw = localStorage.getItem(`medicare-read-notifs:${userId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStoredIds(userId, ids) {
  if (!userId) return;
  try {
    localStorage.setItem(`medicare-read-notifs:${userId}`, JSON.stringify(ids.slice(-150)));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
  if (typeof window !== 'undefined') {
    window.setTimeout(() => window.dispatchEvent(new Event(READ_SYNC_EVENT)), 0);
  }
}

export function triggerNotificationsRefresh() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(REFRESH_EVENT));
  }
}

export function formatNotifAge(isoString) {
  if (!isoString) return '';
  const diffMs = Date.now() - new Date(isoString).getTime();
  if (!Number.isFinite(diffMs)) return '';
  if (diffMs < 0) return 'Upcoming';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(isoString).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

export function useNotifications({ announceCritical = false } = {}) {
  const { user } = useAuth();
  const { toast } = useFeedback();
  const userId = user?.id || '';
  const hasAccess = Boolean(user && Array.isArray(user.permissions) && user.permissions.length > 0);

  const [state, setState] = useState({
    items: [],
    counts: { total: 0, critical: 0, appointments: 0, followups: 0, lab: 0 },
    loading: Boolean(hasAccess),
    error: null
  });
  const [readIds, setReadIds] = useState(() => readStoredIds(userId));
  const seenCriticalRef = useRef(new Set());
  const initializedRef = useRef(false);
  const lastUserRef = useRef(userId);

  const load = useCallback(() => {
    if (!hasAccess) return Promise.resolve();

    return api('/dashboard/notifications', { skipRefresh: false })
      .then(res => {
        const data = res?.data || {};
        const items = Array.isArray(data.items) ? data.items : [];
        const counts = data.counts || { total: items.length, critical: 0, appointments: 0, followups: 0, lab: 0 };

        if (lastUserRef.current !== userId) {
          lastUserRef.current = userId;
          setReadIds(readStoredIds(userId));
          seenCriticalRef.current = new Set();
          initializedRef.current = false;
        }

        const storedRead = new Set(readStoredIds(userId));
        if (announceCritical && initializedRef.current) {
          for (const item of items) {
            if (item.category === 'CRITICAL' && !seenCriticalRef.current.has(item.id) && !storedRead.has(item.id)) {
              toast?.error(`${item.title} — ${item.subtitle}`);
            }
          }
        }

        seenCriticalRef.current = new Set(items.map(item => item.id));
        initializedRef.current = true;
        setState({ items, counts, loading: false, error: null });
      })
      .catch(error => {
        setState(previous => ({ ...previous, loading: false, error }));
      });
  }, [hasAccess, userId, announceCritical, toast]);

  useEffect(() => {
    if (!hasAccess) {
      setState({
        items: [],
        counts: { total: 0, critical: 0, appointments: 0, followups: 0, lab: 0 },
        loading: false,
        error: null
      });
      seenCriticalRef.current = new Set();
      initializedRef.current = false;
      return undefined;
    }

    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') load();
    }, POLL_INTERVAL_MS);

    const onRefresh = () => { load(); };
    const onReadSync = () => { setReadIds(readStoredIds(userId)); };
    window.addEventListener(REFRESH_EVENT, onRefresh);
    window.addEventListener(READ_SYNC_EVENT, onReadSync);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      window.removeEventListener(READ_SYNC_EVENT, onReadSync);
    };
  }, [hasAccess, load, userId]);

  const readSet = useMemo(() => new Set(readIds), [readIds]);

  const markRead = useCallback(id => {
    if (!userId || !id) return;
    setReadIds(previous => {
      if (previous.includes(id)) return previous;
      const next = [...previous, id];
      writeStoredIds(userId, next);
      return next;
    });
  }, [userId]);

  const markAllRead = useCallback(() => {
    if (!userId) return;
    const allIds = Array.from(new Set([...readIds, ...state.items.map(item => item.id)]));
    setReadIds(allIds);
    writeStoredIds(userId, allIds);
  }, [userId, readIds, state.items]);

  const unreadItems = useMemo(
    () => state.items.filter(item => !readSet.has(item.id)),
    [state.items, readSet]
  );

  const urgentUnreadCount = useMemo(
    () => unreadItems.filter(item => item.severity === 'CRITICAL' || item.severity === 'WARNING').length,
    [unreadItems]
  );

  return {
    items: state.items,
    counts: state.counts,
    loading: state.loading,
    error: state.error,
    hasAccess,
    readSet,
    unreadItems,
    unreadCount: unreadItems.length,
    urgentUnreadCount,
    refresh: load,
    markRead,
    markAllRead
  };
}
