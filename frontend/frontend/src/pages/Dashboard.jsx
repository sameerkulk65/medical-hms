import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, formatMoney, fullName } from '../hooks';
import { triggerNotificationsRefresh } from '../notifications';
import {
  Badge,
  EmptyState,
  ErrorBanner,
  Modal,
  Panel,
  Spinner,
  StatCard
} from '../components/ui';

import BedMap, { bedCounts } from '../components/BedMap';
import { CriticalList } from '../components/CriticalPanel';
import DoctorNotificationsPanel from '../components/DoctorNotificationsPanel';
import NurseDutyChart from '../components/NurseDutyChart';
import FollowUpChart from '../components/FollowUpChart';

function todayRange() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);

  const end = new Date(start);
  end.setDate(end.getDate() + 1);

  return {
    from: start.toISOString(),
    to: end.toISOString()
  };
}

// Advertisement ticker
function AdvertisementTicker() {
  const advertisement =
    'NUTRAGIFT-PLUS   |   FINE-GEL   |   Paradise Pharma';

  return (
    <div className="advertisement-ticker">
      <div className="advertisement-track">
        <div className="advertisement-group">
          <span>{advertisement}</span>
          <span>{advertisement}</span>
          <span>{advertisement}</span>
          <span>{advertisement}</span>
        </div>

        <div className="advertisement-group" aria-hidden="true">
          <span>{advertisement}</span>
          <span>{advertisement}</span>
          <span>{advertisement}</span>
          <span>{advertisement}</span>
        </div>
      </div>
    </div>
  );
}

export default function Dashboard({ navigate }) {
  const { user, can } = useAuth();
  const [showMap, setShowMap] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const overview = useAsync(
    () => api('/dashboard').then(res => res.data),
    []
  );

  const today = useAsync(
    () =>
      can('appointments:read')
        ? api('/appointments', {
            params: { ...todayRange(), limit: 6 }
          })
        : Promise.resolve(null),
    []
  );

  const pharmacy = useAsync(
    () =>
      can('pharmacy:read')
        ? api('/pharmacy/summary').then(res => res.data)
        : Promise.resolve(null),
    []
  );

  const billing = useAsync(
    () =>
      can('billing:read')
        ? api('/billing/summary').then(res => res.data)
        : Promise.resolve(null),
    []
  );

  const admissions = useAsync(
    () =>
      can('admissions:read')
        ? api('/admissions/summary').then(res => res.data)
        : Promise.resolve(null),
    []
  );

  const wards = useAsync(
    () =>
      can('wards:read')
        ? api('/admissions/wards').then(res => res.data || [])
        : Promise.resolve(null),
    []
  );

  const stats = overview.data || {};

  if (stats.restricted) {
    return (
      <>
        <section className="welcome">
          <h1>Welcome, {user.displayName}!</h1>
          <p>Your account has been created.</p>
        </section>

        <Panel title="Waiting for access">
          <p>
            Your account does not have access to any hospital modules yet.
            A hospital administrator assigns access once your identity has
            been confirmed. Please contact the hospital if you need it sooner.
          </p>
        </Panel>
      </>
    );
  }

  const appointments = today.data?.data || [];
  const counts = bedCounts(wards.data);

  const refreshAll = async () => {
    setRefreshing(true);
    try {
      const jobs = [overview.reload()];
      if (can('appointments:read')) jobs.push(today.reload());
      if (can('pharmacy:read')) jobs.push(pharmacy.reload());
      if (can('billing:read')) jobs.push(billing.reload());
      if (can('admissions:read')) jobs.push(admissions.reload());
      if (can('wards:read')) jobs.push(wards.reload());
      triggerNotificationsRefresh();
      await Promise.allSettled(jobs);
    } finally {
      window.setTimeout(() => setRefreshing(false), 320);
    }
  };

  const alertTotal = pharmacy.data
    ? pharmacy.data.lowStock +
      pharmacy.data.outOfStock +
      pharmacy.data.nearExpiryMedicines
    : 0;

  return (
    <>
      <ErrorBanner
        error={overview.error}
        onRetry={overview.reload}
      />

      {/* Advertisement */}
      <AdvertisementTicker />

      {/* Dashboard statistics */}
      <div className="dash-kpis">
        {can('patients:read') && (
          <StatCard
            label="Patients on Record"
            value={stats.totalPatients ?? 0}
            loading={overview.loading && !overview.data}
          />
        )}

        {admissions.data && (
          <StatCard
            label="Admitted Today"
            value={admissions.data.admittedToday ?? 0}
            hint={`${admissions.data.currentlyAdmitted} in hospital now`}
          />
        )}

        {admissions.data && (
          <StatCard
            label="Available Beds"
            value={admissions.data.availableBeds}
            tone={
              admissions.data.availableBeds === 0
                ? 'danger'
                : 'success'
            }
            hint={`of ${admissions.data.totalBeds} beds`}
          />
        )}

        {billing.data?.collectedToday != null && (
          <StatCard
            label="Collected Today"
            value={formatMoney(billing.data.collectedToday)}
            tone="success"
          />
        )}
      </div>

      {/* Quick Actions */}
      <div className="dash-quick-bar" aria-label="Quick actions">
        {can('patients:read') && (
          <button type="button" className="dash-quick-btn" onClick={() => navigate('patients')}>
            Patients &amp; Appointments
          </button>
        )}
        {can('wards:read') && (
          <button type="button" className="dash-quick-btn" onClick={() => setShowMap(true)}>
            Open Bed Map
          </button>
        )}
        {can('lab:read') && (
          <button type="button" className="dash-quick-btn" onClick={() => navigate('laboratory')}>
            Laboratory
          </button>
        )}
        {can('pharmacy:read') && (
          <button type="button" className="dash-quick-btn" onClick={() => navigate('pharmacy')}>
            Pharmacy
          </button>
        )}
        {can('billing:read') && (
          <button type="button" className="dash-quick-btn" onClick={() => navigate('billing')}>
            Finance &amp; Billing
          </button>
        )}
        <button type="button" className="dash-quick-btn dash-quick-refresh" onClick={refreshAll} disabled={refreshing}>
          <RefreshCw size={14} className={refreshing ? 'is-spinning' : ''} aria-hidden="true" />
          <span>{refreshing ? 'Refreshing…' : 'Refresh data'}</span>
        </button>
      </div>

      {/* Live Clinical & Doctor Notifications */}
      <DoctorNotificationsPanel navigate={navigate} />

      {/* Dashboard modules: Top 3-column overview row */}
      <div className="dash-grid">

        {/* Bed Occupancy by Ward */}
        {wards.data && (
          <Panel
            title="Bed Occupancy by Ward"
            subtitle={`${counts.occupied} of ${counts.total} beds occupied · ${counts.percent}%`}
            actions={
              <button
                type="button"
                className="hms-btn small primary"
                onClick={() => setShowMap(true)}
              >
                Bed Map
              </button>
            }
          >
            {wards.data.length === 0 ? (
              <EmptyState
                title="No wards set up"
                hint="Add wards and beds from Wards & Beds."
              />
            ) : (
              <div className="occ-list">
                {wards.data.map(ward => {
                  const total = ward.beds.length;

                  const occupied = ward.beds.filter(
                    bed => bed.status === 'OCCUPIED'
                  ).length;

                  const percent = total
                    ? Math.round((occupied / total) * 100)
                    : 0;

                  return (
                    <div key={ward.id} className="occ-row">
                      <span className="occ-name">{ward.name}</span>

                      <div
                        className="occ-bar"
                        role="img"
                        aria-label={`${ward.name}: ${occupied} of ${total} beds occupied`}
                      >
                        <i
                          className={percent >= 90 ? 'full' : ''}
                          style={{ width: `${percent}%` }}
                        />
                      </div>

                      <span className="occ-num">
                        {occupied}/{total}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>
        )}

        {/* Today's Appointments */}
        {can('appointments:read') && (
          <Panel
            title="Today's Appointments"
            actions={
              <button
                type="button"
                className="hms-btn small ghost"
                onClick={() => navigate(can('patients:read') ? 'patients/appointments' : 'appointments')}
              >
                View All
              </button>
            }
            flush
          >
            {today.loading && !today.data ? (
              <Spinner />
            ) : today.error ? (
              <div className="hms-panel-body">
                <ErrorBanner
                  error={today.error}
                  onRetry={today.reload}
                />
              </div>
            ) : appointments.length === 0 ? (
              <EmptyState
                title="No appointments today"
                hint="Booked appointments for today will appear here."
              />
            ) : (
              <div className="hms-table-wrap">
                <table className="hms-table compact">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Patient</th>
                      <th>Doctor</th>
                      <th>Status</th>
                    </tr>
                  </thead>

                  <tbody>
                    {appointments.map(item => (
                      <tr key={item.id}>
                        <td>
                          {new Date(item.scheduledStart).toLocaleTimeString(
                            'en-IN',
                            {
                              hour: '2-digit',
                              minute: '2-digit'
                            }
                          )}
                        </td>

                        <td>{fullName(item.patient)}</td>

                        <td>
                          Dr. {fullName(item.doctor?.employee)}
                        </td>

                        <td>
                          <Badge value={item.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}

        {/* Pharmacy Alerts */}
        {pharmacy.data && (
          <Panel
            title="Pharmacy Alerts"
            actions={
              <button
                type="button"
                className="hms-btn small ghost"
                onClick={() => navigate('pharmacy')}
              >
                Open Pharmacy
              </button>
            }
          >
            {alertTotal === 0 && pharmacy.data.expiredUnits === 0 ? (
              <p className="hms-muted">
                No stock alerts. All medicines are above their minimum level
                and not near expiry.
              </p>
            ) : (
              <ul className="alert-list">
                <li className={pharmacy.data.outOfStock ? 'bad' : ''}>
                  <span>Out of stock</span>
                  <strong>{pharmacy.data.outOfStock}</strong>
                </li>

                <li className={pharmacy.data.lowStock ? 'warn' : ''}>
                  <span>Low stock</span>
                  <strong>{pharmacy.data.lowStock}</strong>
                </li>

                <li className={pharmacy.data.nearExpiryMedicines ? 'warn' : ''}>
                  <span>Expiring within 60 days</span>
                  <strong>{pharmacy.data.nearExpiryMedicines}</strong>
                </li>

                <li className={pharmacy.data.expiredUnits ? 'bad' : ''}>
                  <span>Expired units</span>
                  <strong>{pharmacy.data.expiredUnits}</strong>
                </li>
              </ul>
            )}
          </Panel>
        )}

      </div>

      {/* Bottom 2-column row: Critical Patients beside Nurse Duty Chart */}
      <div className="dash-bottom-grid">
        <CriticalList onOpenPatient={id => navigate(`patients/${id}`)} />
        <NurseDutyChart navigate={navigate} />
      </div>

      {/* Patient Follow-Up Chart Card */}
      <FollowUpChart navigate={navigate} />

      {!can('patients:read') &&
        !can('appointments:read') &&
        !can('wards:read') && (
          <Panel title="Your workspace">
            <p className="hms-muted">
              Use the menu on the left to open the modules available to your role.
            </p>
          </Panel>
        )}

      {/* Bed Map Modal */}
      {showMap && (
        <Modal
          title="Bed Map"
          size="large"
          onClose={() => setShowMap(false)}
        >
          <BedMap
            wards={wards.data || []}
            onChanged={() => {
              wards.reload();
              admissions.reload();
            }}
            onOpenAdmission={
              can('admissions:read')
                ? () => {
                    setShowMap(false);
                    navigate('admissions');
                  }
                : undefined
            }
          />
        </Modal>
      )}
    </>
  );
}