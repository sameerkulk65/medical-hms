import { useState } from 'react';
import { api } from '../api/client';
import { useAsync, formatDateTime } from '../hooks';
import { Badge, EmptyState, ErrorBanner, PageHeader, Panel, Spinner, useFeedback } from '../components/ui';

// The signed-in user's own sessions. The server only ever returns and changes
// sessions that belong to the caller; no token or raw device header is sent here.

export default function Sessions() {
  const { toast, confirm } = useFeedback();
  const list = useAsync(() => api('/auth/sessions'), []);
  const [busyId, setBusyId] = useState(null);
  const [busyAll, setBusyAll] = useState(false);

  const sessions = list.data?.data || [];
  const others = sessions.filter(item => !item.current);
  const currentKnown = list.data?.currentKnown !== false;

  async function revoke(session) {
    const ok = await confirm({
      title: 'Sign out this device',
      message: `End the session on ${session.label}? That device will have to sign in again.`,
      confirmLabel: 'Sign out device',
      danger: true
    });

    if (!ok) return;

    setBusyId(session.id);

    try {
      const res = await api(`/auth/sessions/${session.id}`, { method: 'DELETE' });

      toast.success(res.message);
    } catch (error) {
      toast.error(error);
    } finally {
      setBusyId(null);
      list.reload();
    }
  }

  async function revokeOthers() {
    const ok = await confirm({
      title: 'Sign out from all other devices',
      message: `End ${others.length} other session${others.length === 1 ? '' : 's'}? You stay signed in on this device.`,
      confirmLabel: 'Sign out other devices',
      danger: true
    });

    if (!ok) return;

    setBusyAll(true);

    try {
      const res = await api('/auth/sessions/revoke-others', { method: 'POST' });

      toast.success(res.message);
    } catch (error) {
      toast.error(error);
    } finally {
      setBusyAll(false);
      list.reload();
    }
  }

  return (
    <>
      <PageHeader
        title="My Sessions"
        subtitle="Devices where your account is signed in. If you do not recognise one, sign it out and change your password."
        actions={(
          <button type="button" className="hms-btn danger-ghost" onClick={revokeOthers} disabled={busyAll || others.length === 0 || !currentKnown}>
            {busyAll ? 'Signing out…' : 'Sign out from all other devices'}
          </button>
        )}
      />

      <Panel flush>
        <div className="hms-panel-body">
          <ErrorBanner error={list.error} onRetry={list.reload} />
          {!currentKnown && !list.error && (
            <div className="hms-error" role="status">This browser session could not be identified, so sessions cannot be ended from here. Sign out and sign in again.</div>
          )}
        </div>

        {list.loading && !list.data ? <Spinner /> : sessions.length === 0 && !list.error ? (
          <EmptyState title="No active sessions" />
        ) : (
          <div className="hms-table-wrap">
            <table className="hms-table">
              <thead><tr><th>Device</th><th>Approximate address</th><th>Last active</th><th>Signs out automatically</th><th /></tr></thead>
              <tbody>
                {sessions.map(item => (
                  <tr key={item.id}>
                    <td><strong>{item.label}</strong> {item.current && <Badge value="ACTIVE" label="this device" />}</td>
                    <td>{item.ipAddress || '—'}</td>
                    <td>{formatDateTime(item.lastActiveAt)}</td>
                    <td>{formatDateTime(item.expiresAt)}</td>
                    <td>
                      {item.current ? <span className="hms-muted">Use Sign Out</span> : (
                        <button type="button" className="hms-btn small ghost" disabled={busyId === item.id || busyAll || !currentKnown} onClick={() => revoke(item)}>
                          {busyId === item.id ? 'Ending…' : 'Sign out'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="hms-count">{sessions.length} active session{sessions.length === 1 ? '' : 's'}</p>
      </Panel>

      <p className="hms-muted" style={{ marginTop: 12 }}>
        "Last active" is when a device last renewed its sign-in, which happens about every 15 minutes of use. A device that you sign out can keep working for up to 15 minutes, until its current access pass expires, but it can no longer renew it.
      </p>
    </>
  );
}
