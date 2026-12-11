import { useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  CalendarClock,
  Check,
  CheckCheck,
  FlaskConical,
  Stethoscope
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { formatNotifAge, useNotifications } from '../notifications';
import { Panel, Spinner } from './ui';

const CATEGORY_LABEL = {
  CRITICAL: 'Critical',
  APPOINTMENT: 'OPD Queue',
  FOLLOWUP: 'Follow-Up',
  LAB: 'Lab Report'
};

function AlertIcon({ category }) {
  if (category === 'CRITICAL') return <AlertTriangle size={15} strokeWidth={2.1} aria-hidden="true" />;
  if (category === 'APPOINTMENT') return <Stethoscope size={15} strokeWidth={2.1} aria-hidden="true" />;
  if (category === 'FOLLOWUP') return <CalendarClock size={15} strokeWidth={2.1} aria-hidden="true" />;
  return <FlaskConical size={15} strokeWidth={2.1} aria-hidden="true" />;
}

export default function DoctorNotificationsPanel({ navigate }) {
  const { user } = useAuth();
  const {
    items,
    counts,
    readSet,
    unreadCount,
    loading,
    hasAccess,
    markRead,
    markAllRead
  } = useNotifications();
  const [filter, setFilter] = useState('ALL');
  const [collapsed, setCollapsed] = useState(true);

  const isDoctorUser = user?.role === 'DOCTOR' || Boolean(user?.employeeId);
  if (!hasAccess || (!isDoctorUser && counts.total === 0)) return null;

  const filtered = filter === 'ALL'
    ? items
    : items.filter(item => item.category === filter);
  const shown = filtered.slice(0, 6);

  const summaryBits = [
    counts.critical ? `${counts.critical} critical` : null,
    counts.appointments ? `${counts.appointments} OPD today` : null,
    counts.followups ? `${counts.followups} follow-up${counts.followups === 1 ? '' : 's'}` : null,
    counts.lab ? `${counts.lab} lab report${counts.lab === 1 ? '' : 's'}` : null
  ].filter(Boolean);

  return (
    <Panel
      className={`doctor-notif-panel${collapsed ? ' is-collapsed' : ''}${counts.critical > 0 ? ' has-critical-alerts' : ''}`}
      flush={collapsed}
      title={(
        <span className="doctor-notif-title">
          <BellRing size={16} strokeWidth={2.1} aria-hidden="true" />
          <span>{user?.role === 'DOCTOR' ? 'Doctor Alerts & Notifications' : 'Clinical & Doctor Notifications'}</span>
          {unreadCount > 0 && (
            <span className={`hms-badge ${counts.critical > 0 ? 'danger' : 'info'}`}>
              {unreadCount} unread
            </span>
          )}
        </span>
      )}
      subtitle={summaryBits.length ? summaryBits.join(' · ') : 'Real-time alerts for critical flags, waiting OPD patients, due follow-ups & lab reports'}
      actions={(
        <div className="doctor-notif-actions">
          {!collapsed && unreadCount > 0 && (
            <button type="button" className="hms-btn small ghost" onClick={markAllRead}>
              <CheckCheck size={14} aria-hidden="true" />
              <span>Mark all read</span>
            </button>
          )}
          <button
            type="button"
            className="hms-btn small ghost"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(current => !current)}
          >
            {collapsed ? 'Show' : 'Hide'}
          </button>
        </div>
      )}
    >
      {collapsed ? null : loading && items.length === 0 ? (
        <Spinner />
      ) : items.length === 0 ? (
        <p className="hms-muted" style={{ margin: 0 }}>
          All clear — no critical alerts, waiting OPD patients, due follow-ups, or new lab reports right now.
        </p>
      ) : (
        <>
          <div className="doctor-notif-chips" role="tablist" aria-label="Doctor alert categories">
            <button type="button" role="tab" aria-selected={filter === 'ALL'} className={filter === 'ALL' ? 'active' : ''} onClick={() => setFilter('ALL')}>
              All <b>{counts.total}</b>
            </button>
            {counts.critical > 0 && (
              <button type="button" role="tab" aria-selected={filter === 'CRITICAL'} className={`danger${filter === 'CRITICAL' ? ' active' : ''}`} onClick={() => setFilter('CRITICAL')}>
                Critical <b>{counts.critical}</b>
              </button>
            )}
            {counts.appointments > 0 && (
              <button type="button" role="tab" aria-selected={filter === 'APPOINTMENT'} className={filter === 'APPOINTMENT' ? 'active' : ''} onClick={() => setFilter('APPOINTMENT')}>
                OPD Queue <b>{counts.appointments}</b>
              </button>
            )}
            {counts.followups > 0 && (
              <button type="button" role="tab" aria-selected={filter === 'FOLLOWUP'} className={filter === 'FOLLOWUP' ? 'active' : ''} onClick={() => setFilter('FOLLOWUP')}>
                Follow-Ups <b>{counts.followups}</b>
              </button>
            )}
            {counts.lab > 0 && (
              <button type="button" role="tab" aria-selected={filter === 'LAB'} className={filter === 'LAB' ? 'active' : ''} onClick={() => setFilter('LAB')}>
                Lab Reports <b>{counts.lab}</b>
              </button>
            )}
          </div>

          <div className="doctor-notif-grid">
            {shown.map(item => {
              const unread = !readSet.has(item.id);
              return (
                <div
                  key={item.id}
                  className={`doctor-notif-card sev-${item.severity.toLowerCase()}${unread ? ' is-unread' : ''}`}
                >
                  <div className={`doctor-notif-icon cat-${item.category.toLowerCase()}`}>
                    <AlertIcon category={item.category} />
                  </div>
                  <div className="doctor-notif-copy">
                    <div className="doctor-notif-row">
                      <span className="doctor-notif-tag">{CATEGORY_LABEL[item.category] || 'Alert'}</span>
                      <small className="hms-muted">{formatNotifAge(item.timestamp)}</small>
                    </div>
                    <strong>{item.title}</strong>
                    {item.subtitle && <p>{item.subtitle}</p>}
                  </div>
                  <div className="doctor-notif-cta">
                    {unread && (
                      <button
                        type="button"
                        className="hms-btn small ghost"
                        title="Mark as read"
                        aria-label={`Mark ${item.title} as read`}
                        onClick={() => markRead(item.id)}
                      >
                        <Check size={14} aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="hms-btn small primary"
                      onClick={() => {
                        markRead(item.id);
                        if (item.route && navigate) navigate(item.route);
                      }}
                    >
                      {item.actionLabel || 'Open'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Panel>
  );
}
