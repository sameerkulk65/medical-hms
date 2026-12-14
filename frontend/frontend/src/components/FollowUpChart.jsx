import { useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, formatDate, fullName } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Panel, Spinner } from './ui';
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

export default function FollowUpChart({ navigate }) {
  const { can } = useAuth();
  const canView = ['patients:read', 'appointments:read', 'doctors:read', 'prescriptions:read', 'discharge:read', 'staff:read'].some(can);
  const [chartMode, setChartMode] = useState('doctor');
  const [bucketFilter, setBucketFilter] = useState('ACTIVE');

  const state = useAsync(
    () => (canView ? api('/dashboard/followups', { params: { days: 14 } }).then(res => res.data) : Promise.resolve(null)),
    [canView]
  );

  if (!canView) return null;

  const data = state.data;
  const summary = data?.summary || { total: 0, overdue: 0, today: 0, upcoming: 0, completed: 0 };
  const byDoctor = (data?.byDoctor || []).filter(doc => doc.total > 0);
  const byDay = data?.byDay || [];
  const allItems = data?.items || [];

  const filteredItems = allItems.filter(item => {
    if (bucketFilter === 'ACTIVE') return item.bucket !== 'COMPLETED';
    return item.bucket === bucketFilter;
  });

  const maxDoctorCount = Math.max(1, ...byDoctor.map(doc => doc.total));
  const maxDayCount = Math.max(1, ...byDay.map(day => day.total));

  const subtitle = data
    ? `${summary.today} due today · ${summary.upcoming} upcoming (14d) · ${summary.overdue} overdue`
    : 'Scheduled OPD, prescription and post-discharge follow-ups';

  return (
    <Panel
      title="Patient Follow-Up Chart"
      subtitle={subtitle}
      className="followup-panel"
      actions={(
        <div className="followup-head-actions">
          <div className="followup-mode-switch" role="group" aria-label="Chart view">
            <button
              type="button"
              className={`hms-btn small ${chartMode === 'doctor' ? 'primary' : 'ghost'}`}
              onClick={() => setChartMode('doctor')}
            >
              By Doctor
            </button>
            <button
              type="button"
              className={`hms-btn small ${chartMode === 'day' ? 'primary' : 'ghost'}`}
              onClick={() => setChartMode('day')}
            >
              7-Day Trend
            </button>
          </div>
          {can('doctors:read') && (
            <button
              type="button"
              className="hms-btn small ghost"
              onClick={() => navigate('doctors/followups')}
            >
              By Doctor View →
            </button>
          )}
        </div>
      )}
    >
      <ErrorBanner error={state.error} onRetry={state.reload} />

      {state.loading && !data ? (
        <Spinner />
      ) : (
        <>
          <div className="followup-chips" role="group" aria-label="Follow-up status filter">
            <button
              type="button"
              className={`followup-chip ${bucketFilter === 'ACTIVE' ? 'active' : ''}`}
              onClick={() => setBucketFilter('ACTIVE')}
            >
              <span>Pending Total</span>
              <strong>{summary.overdue + summary.today + summary.upcoming}</strong>
            </button>
            <button
              type="button"
              className={`followup-chip danger ${bucketFilter === 'OVERDUE' ? 'active' : ''}`}
              onClick={() => setBucketFilter(bucketFilter === 'OVERDUE' ? 'ACTIVE' : 'OVERDUE')}
            >
              <span>Overdue</span>
              <strong>{summary.overdue}</strong>
            </button>
            <button
              type="button"
              className={`followup-chip warning ${bucketFilter === 'TODAY' ? 'active' : ''}`}
              onClick={() => setBucketFilter(bucketFilter === 'TODAY' ? 'ACTIVE' : 'TODAY')}
            >
              <span>Due Today</span>
              <strong>{summary.today}</strong>
            </button>
            <button
              type="button"
              className={`followup-chip info ${bucketFilter === 'UPCOMING' ? 'active' : ''}`}
              onClick={() => setBucketFilter(bucketFilter === 'UPCOMING' ? 'ACTIVE' : 'UPCOMING')}
            >
              <span>Upcoming</span>
              <strong>{summary.upcoming}</strong>
            </button>
            <button
              type="button"
              className={`followup-chip success ${bucketFilter === 'COMPLETED' ? 'active' : ''}`}
              onClick={() => setBucketFilter(bucketFilter === 'COMPLETED' ? 'ACTIVE' : 'COMPLETED')}
            >
              <span>Completed</span>
              <strong>{summary.completed}</strong>
            </button>
          </div>

          <div className="followup-split">
            <div className="followup-chart-box">
              <div className="followup-subhead">
                <strong>{chartMode === 'doctor' ? 'Follow-Ups Divided by Doctor' : 'Overdue & Next 7 Days'}</strong>
                <div className="followup-legend">
                  <span><i className="dot overdue" />Overdue</span>
                  <span><i className="dot today" />Today</span>
                  <span><i className="dot upcoming" />Upcoming</span>
                </div>
              </div>

              {chartMode === 'doctor' ? (
                byDoctor.length === 0 ? (
                  <EmptyState title="No doctor follow-ups scheduled" hint="Follow-ups from OPD appointments, prescriptions and discharge summaries appear here." />
                ) : (
                  <div className="followup-bars">
                    {byDoctor.slice(0, 7).map(doc => {
                      const overdueW = Math.round((doc.overdue / maxDoctorCount) * 100);
                      const todayW = Math.round((doc.today / maxDoctorCount) * 100);
                      const upcomingW = Math.round((doc.upcoming / maxDoctorCount) * 100);
                      const completedW = Math.round((doc.completed / maxDoctorCount) * 100);
                      return (
                        <div key={doc.doctorId} className="followup-bar-row">
                          <div className="followup-bar-label" title={doc.specialization ? `${doc.doctorName} · ${doc.specialization}` : doc.doctorName}>
                            <span>{doc.doctorName}</span>
                            {doc.department && <small>{doc.department}</small>}
                          </div>
                          <div className="followup-bar-track" aria-label={`${doc.doctorName}: ${doc.total} follow-ups`}>
                            {overdueW > 0 && <span className="seg overdue" style={{ width: `${overdueW}%` }} title={`Overdue: ${doc.overdue}`} />}
                            {todayW > 0 && <span className="seg today" style={{ width: `${todayW}%` }} title={`Today: ${doc.today}`} />}
                            {upcomingW > 0 && <span className="seg upcoming" style={{ width: `${upcomingW}%` }} title={`Upcoming: ${doc.upcoming}`} />}
                            {completedW > 0 && <span className="seg completed" style={{ width: `${completedW}%` }} title={`Completed: ${doc.completed}`} />}
                          </div>
                          <strong className="followup-bar-num">{doc.total}</strong>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : (
                <div className="followup-day-columns">
                  {byDay.map(day => {
                    const heightPct = day.total > 0 ? Math.max(12, Math.round((day.total / maxDayCount) * 100)) : 4;
                    const isOverdue = day.key === 'OVERDUE';
                    return (
                      <div key={day.key} className="followup-day-col">
                        <span className="followup-day-count">{day.total}</span>
                        <div className="followup-day-track">
                          <div
                            className={`followup-day-bar ${isOverdue ? 'overdue' : day.key === data?.todayDate ? 'today' : 'upcoming'}`}
                            style={{ height: `${heightPct}%` }}
                            title={`${day.label}: ${day.total} follow-up(s)`}
                          />
                        </div>
                        <small className="followup-day-label">{day.label}</small>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="followup-queue-box">
              <FreePeriodSetting onSaved={state.reload} />
              <div className="followup-subhead">
                <strong>Patient Follow-Up Schedule</strong>
                <small className="hms-muted">{filteredItems.length} record{filteredItems.length === 1 ? '' : 's'}</small>
              </div>
              {filteredItems.length === 0 ? (
                <EmptyState title="No follow-ups in this view" hint="Choose another filter chip above or check All Doctors." />
              ) : (
                <div className="hms-table-wrap followup-table-wrap">
                  <table className="hms-table compact">
                    <thead>
                      <tr>
                        <th>Patient</th>
                        <th>Doctor</th>
                        <th>Date</th>
                        <th>Status</th>
                        <th>Free follow-up</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredItems.slice(0, 12).map(item => (
                        <tr key={item.id}>
                          <td>
                            <button type="button" className="hms-link" onClick={() => navigate(`patients/${item.patient.id}`)}>
                              {fullName(item.patient)}
                            </button>
                            <br />
                            <small className="hms-muted">{item.sourceLabel}</small>
                          </td>
                          <td>{item.doctorName}</td>
                          <td>{formatDate(item.followUpDate)}</td>
                          <td><Badge value={BUCKET_TONE[item.bucket]} label={BUCKET_LABEL[item.bucket]} /></td>
                          <td><FreePeriod window={item.freeWindow} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </Panel>
  );
}
