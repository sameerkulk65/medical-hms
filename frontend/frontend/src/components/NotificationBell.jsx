import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarClock,
  CheckCheck,
  FlaskConical,
  RefreshCw,
  Stethoscope
} from 'lucide-react';
import { formatNotifAge, useNotifications } from '../notifications';

const FILTERS = [
  { key: 'ALL', label: 'All' },
  { key: 'CRITICAL', label: 'Critical' },
  { key: 'APPOINTMENT', label: 'OPD' },
  { key: 'FOLLOWUP', label: 'Follow-Up' },
  { key: 'LAB', label: 'Lab' }
];

function CategoryIcon({ category }) {
  if (category === 'CRITICAL') return <AlertTriangle size={15} strokeWidth={2.1} aria-hidden="true" />;
  if (category === 'APPOINTMENT') return <Stethoscope size={15} strokeWidth={2.1} aria-hidden="true" />;
  if (category === 'FOLLOWUP') return <CalendarClock size={15} strokeWidth={2.1} aria-hidden="true" />;
  return <FlaskConical size={15} strokeWidth={2.1} aria-hidden="true" />;
}

export default function NotificationBell({ navigate }) {
  const {
    items,
    counts,
    readSet,
    unreadCount,
    urgentUnreadCount,
    loading,
    hasAccess,
    refresh,
    markRead,
    markAllRead
  } = useNotifications({ announceCritical: true });

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('ALL');
  const [spinning, setSpinning] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    const closeOnNav = () => setOpen(false);
    window.addEventListener('hashchange', closeOnNav);
    return () => window.removeEventListener('hashchange', closeOnNav);
  }, []);

  useEffect(() => {
    if (!open) return undefined;

    const onMouseDown = event => {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!hasAccess) return null;

  const visibleItems = filter === 'ALL'
    ? items
    : items.filter(item => item.category === filter);

  const countFor = key => {
    if (key === 'ALL') return counts.total;
    if (key === 'CRITICAL') return counts.critical;
    if (key === 'APPOINTMENT') return counts.appointments;
    if (key === 'FOLLOWUP') return counts.followups;
    return counts.lab;
  };

  async function handleRefresh() {
    setSpinning(true);
    await refresh();
    window.setTimeout(() => setSpinning(false), 350);
  }

  function handleSelect(item) {
    markRead(item.id);
    setOpen(false);
    if (item.route && navigate) navigate(item.route);
  }

  const badgeCount = counts.total || items.length;
  const hasCriticalAlert = urgentUnreadCount > 0 || counts.critical > 0;

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`notif-bell-btn${hasCriticalAlert ? ' has-urgent' : ''}${open ? ' is-open' : ''}`}
        aria-label={`Clinical notifications${badgeCount ? `, ${badgeCount} active` : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Clinical notifications"
        onClick={() => setOpen(current => !current)}
      >
        <Bell size={17} strokeWidth={2} aria-hidden="true" />
        {badgeCount > 0 && (
          <span className={`notif-count${hasCriticalAlert ? ' is-urgent' : ''}`}>
            {badgeCount > 99 ? '+99' : `+${badgeCount}`}
          </span>
        )}
      </button>

      {open && (
        <div className="notif-popover" role="dialog" aria-label="Doctor and clinical notifications">
          <div className="notif-pop-head">
            <div>
              <strong>Notifications</strong>
              <small>{unreadCount ? `${unreadCount} unread alert${unreadCount === 1 ? '' : 's'}` : 'All caught up'}</small>
            </div>
            <div className="notif-pop-actions">
              <button
                type="button"
                className="notif-icon-btn"
                title="Refresh notifications"
                aria-label="Refresh notifications"
                onClick={handleRefresh}
              >
                <RefreshCw size={14} className={spinning || loading ? 'is-spinning' : ''} aria-hidden="true" />
              </button>
              {unreadCount > 0 && (
                <button
                  type="button"
                  className="notif-mark-all"
                  onClick={markAllRead}
                >
                  <CheckCheck size={14} aria-hidden="true" />
                  <span>Mark read</span>
                </button>
              )}
            </div>
          </div>

          <div className="notif-filters" role="tablist" aria-label="Filter notifications">
            {FILTERS.map(tab => {
              const total = countFor(tab.key);
              if (tab.key !== 'ALL' && total === 0) return null;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={filter === tab.key}
                  className={filter === tab.key ? 'active' : ''}
                  onClick={() => setFilter(tab.key)}
                >
                  {tab.label} <span>{total}</span>
                </button>
              );
            })}
          </div>

          <div className="notif-list">
            {visibleItems.length === 0 ? (
              <div className="notif-empty">
                <p>No active notifications right now.</p>
                <small>Critical flags, waiting OPD patients, due follow-ups, and verified lab reports appear here.</small>
              </div>
            ) : visibleItems.map(item => {
              const unread = !readSet.has(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`notif-item sev-${item.severity.toLowerCase()}${unread ? ' is-unread' : ''}`}
                  onClick={() => handleSelect(item)}
                >
                  <span className={`notif-item-icon cat-${item.category.toLowerCase()}`}>
                    <CategoryIcon category={item.category} />
                  </span>
                  <span className="notif-item-body">
                    <span className="notif-item-top">
                      <strong>{item.title}</strong>
                      <small>{formatNotifAge(item.timestamp)}</small>
                    </span>
                    {item.subtitle && <span className="notif-item-sub">{item.subtitle}</span>}
                  </span>
                  {unread && <span className="notif-unread-dot" aria-label="Unread" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
