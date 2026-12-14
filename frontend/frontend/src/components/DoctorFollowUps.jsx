import { useState } from 'react';
import { api } from '../api/client';
import { useAsync, formatDate, fullName } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Panel, SearchBox, Spinner, StatCard } from './ui';
import { FreePeriod, FreePeriodSetting } from './FreeFollowUp';

const BUCKET_TONE = {
  OVERDUE: 'CRITICAL',
  TODAY: 'WARNING',
  UPCOMING: 'INFO',
  COMPLETED: 'ACTIVE'
};

const BUCKET_LABEL = {
  OVERDUE: 'Overdue',
  TODAY: 'Due Today',
  UPCOMING: 'Upcoming',
  COMPLETED: 'Completed'
};

export default function DoctorFollowUps({ navigate }) {
  const [search, setSearch] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [bucket, setBucket] = useState('');
  const [days, setDays] = useState('30');

  const state = useAsync(
    () => api('/staff/doctor-followups', { params: { days: Number(days), ...(doctorId ? { doctorId } : {}) } }).then(res => res.data),
    [days, doctorId]
  );

  const data = state.data;
  const allDoctors = data?.byDoctor || [];
  const summary = data?.summary || { total: 0, overdue: 0, today: 0, upcoming: 0, completed: 0 };
  const q = search.trim().toLowerCase();

  const doctorGroups = allDoctors
    .map(group => {
      const items = group.items.filter(item => {
        if (bucket && item.bucket !== bucket) return false;
        if (!q) return true;
        const patientName = fullName(item.patient).toLowerCase();
        const hay = `${patientName} ${item.patient.uhid || ''} ${item.patient.phone || ''} ${item.note || ''} ${item.reference || ''}`.toLowerCase();
        return hay.includes(q);
      });
      return { ...group, visibleItems: items };
    })
    .filter(group => (doctorId ? group.doctorId === doctorId : group.visibleItems.length > 0));

  const emptyDoctorsCount = doctorId ? 0 : allDoctors.length - doctorGroups.length;

  return (
    <>
      <div className="hms-stats">
        <StatCard label="Total follow-ups" value={summary.total} loading={state.loading && !data} />
        <StatCard label="Overdue" value={summary.overdue} tone={summary.overdue ? 'danger' : 'success'} loading={state.loading && !data} />
        <StatCard label="Due today" value={summary.today} tone={summary.today ? 'warning' : 'success'} loading={state.loading && !data} />
        <StatCard label="Upcoming" value={summary.upcoming} hint={`Next ${days} days`} tone="info" loading={state.loading && !data} />
      </div>

      <Panel>
        <FreePeriodSetting onSaved={state.reload} />
        <div className="hms-toolbar">
          <SearchBox value={search} onChange={setSearch} placeholder="Search patient name, UHID, phone or note" />
          <select className="hms-input" style={{ width: 'auto' }} value={doctorId} onChange={event => setDoctorId(event.target.value)} aria-label="Filter by doctor">
            <option value="">All doctors ({allDoctors.length})</option>
            {allDoctors.map(doc => (
              <option key={doc.doctorId} value={doc.doctorId}>
                {doc.doctorName} ({doc.total})
              </option>
            ))}
          </select>
          <select className="hms-input" style={{ width: 'auto' }} value={bucket} onChange={event => setBucket(event.target.value)} aria-label="Filter by status">
            <option value="">All statuses</option>
            <option value="OVERDUE">Overdue</option>
            <option value="TODAY">Due today</option>
            <option value="UPCOMING">Upcoming</option>
            <option value="COMPLETED">Completed</option>
          </select>
          <select className="hms-input" style={{ width: 'auto' }} value={days} onChange={event => setDays(event.target.value)} aria-label="Date window">
            <option value="14">Next 14 days</option>
            <option value="30">Next 30 days</option>
            <option value="60">Next 60 days</option>
          </select>
          {(search || doctorId || bucket) && (
            <button type="button" className="hms-btn ghost" onClick={() => { setSearch(''); setDoctorId(''); setBucket(''); }}>
              Clear
            </button>
          )}
        </div>
        <ErrorBanner error={state.error} onRetry={state.reload} />
      </Panel>

      {state.loading && !data ? (
        <Spinner />
      ) : doctorGroups.length === 0 && !state.error ? (
        <EmptyState
          title="No patient follow-ups match"
          hint="Follow-ups come from Follow-Up appointments, Prescription follow-up dates, and Discharge Summary follow-up plans."
        />
      ) : (
        doctorGroups.map(group => (
          <Panel
            key={group.doctorId}
            title={group.doctorName}
            subtitle={[group.specialization, group.department, group.opdRoom ? `Room ${group.opdRoom}` : null].filter(Boolean).join(' · ') || 'Medical Staff'}
            actions={(
              <div className="doctor-followup-badges">
                {group.overdue > 0 && <Badge value="CRITICAL" label={`${group.overdue} overdue`} />}
                {group.today > 0 && <Badge value="WARNING" label={`${group.today} today`} />}
                {group.upcoming > 0 && <Badge value="INFO" label={`${group.upcoming} upcoming`} />}
                <Badge value="NEUTRAL" label={`${group.visibleItems.length} shown`} />
              </div>
            )}
            flush
          >
            {group.visibleItems.length === 0 ? (
              <div className="hms-panel-body">
                <p className="hms-muted" style={{ margin: 0 }}>No pending or matching follow-ups for this doctor.</p>
              </div>
            ) : (
              <div className="hms-table-wrap">
                <table className="hms-table">
                  <thead>
                    <tr>
                      <th>Patient</th>
                      <th>Follow-up date</th>
                      <th>Source</th>
                      <th>Status</th>
                      <th>Free follow-up</th>
                      <th>Clinical note / Reason</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {group.visibleItems.map(item => (
                      <tr key={item.id}>
                        <td>
                          {navigate ? (
                            <button type="button" className="hms-link" onClick={() => navigate(`patients/${item.patient.id}`)}>
                              {fullName(item.patient)}
                            </button>
                          ) : (
                            <strong>{fullName(item.patient)}</strong>
                          )}
                          <br />
                          <small className="hms-muted">
                            {item.patient.uhid}{item.patient.phone ? ` · ${item.patient.phone}` : ''}
                          </small>
                        </td>
                        <td>{formatDate(item.followUpDate)}</td>
                        <td>
                          {item.sourceLabel}
                          {item.reference && <><br /><small className="hms-muted">{item.reference}</small></>}
                        </td>
                        <td><Badge value={BUCKET_TONE[item.bucket]} label={BUCKET_LABEL[item.bucket]} /></td>
                        <td><FreePeriod window={item.freeWindow} /></td>
                        <td>{item.note || <span className="hms-muted">—</span>}</td>
                        <td className="actions">
                          {navigate && (
                            <button type="button" className="hms-btn small ghost" onClick={() => navigate(`patients/${item.patient.id}`)}>
                              Patient profile
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        ))
      )}

      {emptyDoctorsCount > 0 && (
        <p className="hms-count">
          {emptyDoctorsCount} other active doctor{emptyDoctorsCount === 1 ? '' : 's'} with no matching follow-ups in this filter.
        </p>
      )}
    </>
  );
}
