import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, formatDate, formatDateTime, formatMoney, fullName } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Panel, Spinner, StatCard } from '../components/ui';

function todayRange() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);

  const end = new Date(start);
  end.setDate(end.getDate() + 1);

  return { from: start.toISOString(), to: end.toISOString() };
}

// Every number on this page comes from the API. A widget is only requested when
// the signed-in role may read that module, so nobody sees a wall of 403 errors.
export default function Dashboard({ navigate }) {
  const { user, can } = useAuth();

  const overview = useAsync(() => api('/dashboard').then(res => res.data), []);
  const today = useAsync(
    () => (can('appointments:read') ? api('/appointments', { params: { ...todayRange(), limit: 8 } }) : Promise.resolve(null)),
    []
  );
  const pharmacy = useAsync(() => (can('pharmacy:read') ? api('/pharmacy/summary').then(res => res.data) : Promise.resolve(null)), []);
  const lab = useAsync(() => (can('lab:read') ? api('/lab/summary').then(res => res.data) : Promise.resolve(null)), []);
  const billing = useAsync(() => (can('billing:read') ? api('/billing/summary').then(res => res.data) : Promise.resolve(null)), []);
  const admissions = useAsync(() => (can('admissions:read') ? api('/admissions/summary').then(res => res.data) : Promise.resolve(null)), []);
  const insurance = useAsync(() => (can('insurance:read') ? api('/insurance/summary').then(res => res.data) : Promise.resolve(null)), []);

  const stats = overview.data || {};

  // An account without any hospital permissions (for example one created through
  // self-registration) sees no statistics, only this explanation.
  if (stats.restricted) {
    return (
      <>
        <section className="welcome">
          <h1>Welcome, {user.displayName}!</h1>
          <p>Your account has been created.</p>
        </section>
        <Panel title="Waiting for access">
          <p>Your account does not have access to any hospital modules yet. A hospital administrator assigns access once your identity has been confirmed. Please contact the hospital if you need it sooner.</p>
        </Panel>
      </>
    );
  }
  const recent = stats.recentPatients || [];
  const appointments = today.data?.data || [];

  return (
    <>
      <section className="welcome">
        <h1>Welcome, {user.displayName}!</h1>
        <p>Here is what is happening at the hospital today.</p>
      </section>

      <ErrorBanner error={overview.error} onRetry={overview.reload} />

      <div className="hms-stats">
        <StatCard label="Total Patients" value={stats.totalPatients ?? 0} loading={overview.loading && !overview.data} />
        <StatCard label="Today's Appointments" value={stats.todayAppointments ?? 0} loading={overview.loading && !overview.data} />
        <StatCard label="Active Doctors" value={stats.totalDoctors ?? 0} loading={overview.loading && !overview.data} />
        <StatCard label="Active Nurses" value={stats.totalNurses ?? 0} loading={overview.loading && !overview.data} />
      </div>

      {(admissions.data || insurance.data) && (
        <div className="hms-stats">
          {admissions.data && (
            <>
              <StatCard label="Patients in hospital" value={admissions.data.currentlyAdmitted} hint={`${admissions.data.dischargedToday} discharged today`} />
              <StatCard label="Bed occupancy" value={`${admissions.data.occupancyPercent}%`} tone={admissions.data.occupancyPercent >= 90 ? 'warning' : 'success'} hint={`${admissions.data.availableBeds} of ${admissions.data.totalBeds} beds available`} />
            </>
          )}
          {insurance.data && (
            <>
              <StatCard label="Pre-authorizations pending" value={insurance.data.pendingPreAuthorizations} tone={insurance.data.pendingPreAuthorizations ? 'warning' : 'success'} />
              <StatCard label="Claims in progress" value={insurance.data.claimsSubmitted + insurance.data.claimsUnderReview} hint={`${insurance.data.claimsApproved} approved · ${insurance.data.claimsRejected} rejected`} />
            </>
          )}
        </div>
      )}

      {(pharmacy.data || lab.data || billing.data) && (
        <div className="hms-stats">
          {pharmacy.data && (
            <>
              <StatCard label="Low-stock medicines" value={pharmacy.data.lowStock + pharmacy.data.outOfStock} tone={pharmacy.data.lowStock + pharmacy.data.outOfStock ? 'warning' : 'success'} hint={`${pharmacy.data.outOfStock} out of stock`} />
              <StatCard label="Expiring within 60 days" value={pharmacy.data.nearExpiryMedicines} tone={pharmacy.data.nearExpiryMedicines ? 'warning' : 'success'} hint={`${pharmacy.data.nearExpiryUnits} units · ${pharmacy.data.expiredUnits} already expired`} />
            </>
          )}
          {lab.data && (
            <StatCard label="Pending lab orders" value={lab.data.pendingOrders} tone={lab.data.pendingOrders ? 'warning' : 'success'} hint={`${lab.data.completed} completed · ${lab.data.verifiedReports} verified`} />
          )}
          {billing.data && (
            <>
              <StatCard label="Collected today" value={formatMoney(billing.data.collectedToday)} tone="success" />
              <StatCard label="Outstanding balance" value={formatMoney(billing.data.outstanding)} tone={billing.data.outstanding > 0 ? 'warning' : 'success'} />
              <StatCard label="Total revenue" value={formatMoney(billing.data.totalRevenue)} tone="success" hint={`${billing.data.paidInvoices} of ${billing.data.totalInvoices} invoices paid`} />
            </>
          )}
        </div>
      )}

      <div className="hms-split">
        {can('appointments:read') && (
          <Panel
            title="Today's appointments"
            subtitle="Scheduled for today in hospital time"
            actions={<button type="button" className="hms-btn small ghost" onClick={() => navigate('appointments')}>View all</button>}
            flush
          >
            {today.loading && !today.data ? <Spinner /> : today.error ? (
              <div className="hms-panel-body"><ErrorBanner error={today.error} onRetry={today.reload} /></div>
            ) : appointments.length === 0 ? (
              <EmptyState title="No appointments today" hint="Booked appointments for today will appear here." />
            ) : (
              <div className="hms-table-wrap">
                <table className="hms-table">
                  <thead><tr><th>Time</th><th>Patient</th><th>Doctor</th><th>Status</th></tr></thead>
                  <tbody>
                    {appointments.map(item => (
                      <tr key={item.id}>
                        <td>{new Date(item.scheduledStart).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</td>
                        <td>{fullName(item.patient)}</td>
                        <td>Dr. {fullName(item.doctor?.employee)}</td>
                        <td><Badge value={item.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}

        {can('patients:read') && (
          <Panel
            title="Recent patient registrations"
            subtitle="Latest five patient records"
            actions={<button type="button" className="hms-btn small ghost" onClick={() => navigate('patients')}>View all</button>}
            flush
          >
            {overview.loading && !overview.data ? <Spinner /> : recent.length === 0 ? (
              <EmptyState title="No patients registered yet" hint="Register the first patient from the Patients page." />
            ) : (
              <div className="hms-table-wrap">
                <table className="hms-table">
                  <thead><tr><th>UHID</th><th>Patient</th><th>Status</th><th>Registered</th></tr></thead>
                  <tbody>
                    {recent.map(patient => (
                      <tr key={patient.id}>
                        <td>{patient.uhid}</td>
                        <td><button type="button" className="hms-link" onClick={() => navigate(`patients/${patient.id}`)}>{fullName(patient)}</button></td>
                        <td><Badge value={patient.status} /></td>
                        <td>{formatDate(patient.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        )}
      </div>

      {!can('patients:read') && !can('appointments:read') && (
        <Panel title="Your workspace">
          <p className="hms-muted">Use the menu on the left to open the modules available to your role. Last updated {formatDateTime(new Date())}.</p>
        </Panel>
      )}
    </>
  );
}
