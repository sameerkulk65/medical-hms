import { useState } from 'react';
import { api, describeError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useAsync, formatDate, fullName, titleCase } from '../hooks';
import { Badge, EmptyState, ErrorBanner, Field, Modal, Panel, Spinner, useFeedback } from './ui';

const SHIFTS = [
  { key: 'MORNING', label: 'Morning', hours: '06:00 – 14:00' },
  { key: 'EVENING', label: 'Evening', hours: '14:00 – 22:00' },
  { key: 'NIGHT', label: 'Night', hours: '22:00 – 06:00' }
];

function shiftDate(dateText, deltaDays) {
  if (!dateText) return '';
  const dt = new Date(`${dateText}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function AssignShiftModal({ date, wards, nurses, initial, onClose, onSaved }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({
    employeeId: nurses[0]?.id || '',
    shiftType: initial?.shiftType || 'MORNING',
    wardId: initial?.wardId !== undefined ? initial.wardId : (wards[0]?.id || ''),
    note: ''
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!form.employeeId) return setError('Choose a nurse.');

    setBusy(true);

    try {
      const body = {
        employeeId: form.employeeId,
        date,
        shiftType: form.shiftType
      };

      if (form.wardId) body.wardId = form.wardId;
      if (form.note.trim()) body.note = form.note.trim();

      const res = await api('/staff/nurse-schedule', { method: 'POST', body });
      toast.success(res.message);
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Assign nurse duty (${formatDate(date)})`} onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        {nurses.length === 0 ? (
          <p className="hms-muted">No active nurses are available to schedule.</p>
        ) : (
          <div className="hms-form-grid">
            <Field label="Nurse *" wide>
              <select value={form.employeeId} onChange={e => setForm({ ...form, employeeId: e.target.value })}>
                {nurses.map(nurse => (
                  <option key={nurse.id} value={nurse.id}>
                    {fullName(nurse)} ({nurse.employeeCode})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Shift *">
              <select value={form.shiftType} onChange={e => setForm({ ...form, shiftType: e.target.value })}>
                {SHIFTS.map(shift => (
                  <option key={shift.key} value={shift.key}>
                    {shift.label} ({shift.hours})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Ward">
              <select value={form.wardId} onChange={e => setForm({ ...form, wardId: e.target.value })}>
                <option value="">Float / Unassigned</option>
                {wards.map(ward => (
                  <option key={ward.id} value={ward.id}>{ward.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Note (optional)" wide>
              <input value={form.note} maxLength={200} onChange={e => setForm({ ...form, note: e.target.value })} placeholder="e.g. ICU coverage" />
            </Field>
          </div>
        )}
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          {nurses.length > 0 && (
            <button type="submit" className="hms-btn primary" disabled={busy}>
              {busy ? 'Assigning…' : 'Assign duty'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

function GenerateRosterModal({ defaultDate, wards, onClose, onDone }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({
    from: defaultDate,
    to: shiftDate(defaultDate, 6),
    nursesPerShift: '2',
    wardId: ''
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');

    if (!form.from || !form.to || form.from > form.to) {
      return setError('End date must be on or after the start date.');
    }

    const nursesCount = Number(form.nursesPerShift);
    if (!Number.isInteger(nursesCount) || nursesCount < 1 || nursesCount > 30) {
      return setError('Nurses per shift must be a whole number between 1 and 30.');
    }

    setBusy(true);

    try {
      const body = {
        from: form.from,
        to: form.to,
        nursesPerShift: Number(form.nursesPerShift || 1)
      };

      if (form.wardId) body.wardId = form.wardId;

      const res = await api('/staff/nurse-schedule/generate', { method: 'POST', body });
      const created = res.data?.created ?? 0;

      if (created === 0) {
        setError('No new shifts were created. Check that active nurses have shift preferences, ward assignments, and no overlapping shifts or leave.');
        return;
      }

      toast.success(res.message);
      onDone();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Generate nurse duty roster" onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <p className="hms-muted" style={{ marginTop: 0 }}>
          Auto-assigns active nurses based on their ward assignments, available shifts, and approved leave.
        </p>
        <div className="hms-form-grid">
          <Field label="From date *">
            <input type="date" value={form.from} onChange={e => setForm({ ...form, from: e.target.value })} />
          </Field>
          <Field label="To date *">
            <input type="date" value={form.to} onChange={e => setForm({ ...form, to: e.target.value })} />
          </Field>
          <Field label="Nurses per shift *">
            <input type="number" min="1" max="30" value={form.nursesPerShift} onChange={e => setForm({ ...form, nursesPerShift: e.target.value })} />
          </Field>
          <Field label="Ward (optional)">
            <select value={form.wardId} onChange={e => setForm({ ...form, wardId: e.target.value })}>
              <option value="">All wards</option>
              {wards.map(ward => (
                <option key={ward.id} value={ward.id}>{ward.name}</option>
              ))}
            </select>
          </Field>
        </div>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>
            {busy ? 'Generating…' : 'Generate roster'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function EditShiftModal({ assignment, wards, onClose, onSaved }) {
  const { toast } = useFeedback();
  const [form, setForm] = useState({
    status: assignment.status,
    wardId: assignment.ward?.id || '',
    note: assignment.note || ''
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');

    try {
      const res = await api(`/staff/nurse-schedule/${assignment.id}`, {
        method: 'PATCH',
        body: {
          status: form.status,
          wardId: form.wardId || null,
          note: form.note.trim() || null
        }
      });

      toast.success(res.message);
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`${fullName(assignment.employee)} · ${titleCase(assignment.shiftType)} Shift`} onClose={onClose} size="small">
      <form onSubmit={submit} noValidate>
        {error && <div className="hms-error" role="alert">{error}</div>}
        <p className="hms-muted" style={{ marginTop: 0 }}>
          {formatDate(assignment.date)} · {assignment.employee.employeeCode}
        </p>
        <div className="hms-form-grid">
          <Field label="Duty status">
            <select value={form.status} onChange={e => setForm({ ...form, status: e.target.value })}>
              <option value="SCHEDULED">Scheduled</option>
              <option value="COMPLETED">Completed</option>
              <option value="MISSED">Missed</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </Field>
          <Field label="Ward">
            <select value={form.wardId} onChange={e => setForm({ ...form, wardId: e.target.value })}>
              <option value="">Float / Unassigned</option>
              {wards.map(ward => (
                <option key={ward.id} value={ward.id}>{ward.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Note" wide>
            <input value={form.note} maxLength={200} onChange={e => setForm({ ...form, note: e.target.value })} placeholder="Handover or coverage note" />
          </Field>
        </div>
        <div className="hms-modal-actions">
          <button type="button" className="hms-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="hms-btn primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const SHIFT_STATUS_TONE = {
  SCHEDULED: 'info',
  COMPLETED: 'success',
  MISSED: 'danger',
  CANCELLED: 'neutral'
};

export default function NurseDutyChart({ navigate }) {
  const { user, can } = useAuth();
  const canView = ['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(user.role) ||
    can('hr:shifts_read') || can('staff:read') || can('nurses:read');
  const canManage = ['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(user.role) && can('staff:reassign_duties');

  const [selectedDate, setSelectedDate] = useState('');
  const [wardFilter, setWardFilter] = useState('');
  const [assignModal, setAssignModal] = useState(null);
  const [showGenerate, setShowGenerate] = useState(false);
  const [editingShift, setEditingShift] = useState(null);

  const duty = useAsync(
    () => {
      if (!canView) return Promise.resolve(null);
      const params = {};
      if (selectedDate) params.date = selectedDate;
      if (wardFilter) params.wardId = wardFilter;
      return api('/dashboard/nurse-duty', { params }).then(res => res.data);
    },
    [canView, selectedDate, wardFilter]
  );

  if (!canView) return null;

  const data = duty.data;
  const activeDate = data?.date || selectedDate;
  const wards = data?.wards || [];
  const assignments = data?.assignments || [];
  const wardAssignments = data?.wardAssignments || [];
  const nurses = data?.nurses || [];
  const shifts = data?.shifts || SHIFTS;
  const isToday = Boolean(data?.isToday);
  const currentShift = data?.currentShift;

  // Group assignments by wardId (or '__float__' for unassigned ward) -> shiftType
  const byWardAndShift = new Map();
  const floatAssignments = { MORNING: [], EVENING: [], NIGHT: [] };

  for (const row of assignments) {
    if (!row.ward) {
      if (floatAssignments[row.shiftType]) floatAssignments[row.shiftType].push(row);
      continue;
    }
    if (!byWardAndShift.has(row.ward.id)) {
      byWardAndShift.set(row.ward.id, { MORNING: [], EVENING: [], NIGHT: [] });
    }
    const bucket = byWardAndShift.get(row.ward.id);
    if (bucket[row.shiftType]) bucket[row.shiftType].push(row);
  }

  const hasFloat = Object.values(floatAssignments).some(list => list.length > 0);
  const wardNursesMap = new Map();

  for (const item of wardAssignments) {
    if (!wardNursesMap.has(item.wardId)) wardNursesMap.set(item.wardId, []);
    wardNursesMap.get(item.wardId).push(item.nurse);
  }

  const currentShiftInfo = shifts.find(s => s.key === currentShift);
  const subtitleParts = [
    activeDate ? formatDate(activeDate) : 'Loading…',
    isToday && currentShiftInfo ? `Current shift: ${currentShiftInfo.label} (${currentShiftInfo.hours})` : null,
    data ? `${assignments.length} shift${assignments.length === 1 ? '' : 's'} scheduled` : null
  ].filter(Boolean);

  // Shift coverage counts for the visual chart bars
  const shiftStats = shifts.map(shift => {
    const items = assignments.filter(row => row.shiftType === shift.key);
    const completed = items.filter(row => row.status === 'COMPLETED').length;
    const missed = items.filter(row => row.status === 'MISSED').length;
    const scheduled = items.filter(row => row.status === 'SCHEDULED').length;
    return { ...shift, total: items.length, completed, missed, scheduled };
  });
  const maxShiftCount = Math.max(1, ...shiftStats.map(s => s.total));

  function renderCell(wardId, shiftType, list) {
    return (
      <td className={`duty-cell ${isToday && currentShift === shiftType ? 'is-current' : ''}`}>
        <div className="duty-cell-inner">
          {list.length === 0 ? (
            <span className="hms-muted duty-empty">—</span>
          ) : (
            <div className="duty-chips">
              {list.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className={`duty-chip ${canManage ? 'editable' : ''} status-${item.status.toLowerCase()}`}
                  onClick={() => canManage && setEditingShift(item)}
                  title={
                    canManage
                      ? `${fullName(item.employee)} · ${titleCase(item.status)}${item.note ? ` · ${item.note}` : ''} (click to update)`
                      : `${fullName(item.employee)} · ${titleCase(item.status)}`
                  }
                >
                  <span className="duty-chip-name">{fullName(item.employee)}</span>
                  <span className="duty-chip-meta">
                    <small>{item.employee.employeeCode}</small>
                    <Badge value={SHIFT_STATUS_TONE[item.status] || 'neutral'} label={item.status.toLowerCase()} />
                    {item.employee.status === 'ON_LEAVE' && <Badge value="ON_LEAVE" label="on leave" />}
                  </span>
                </button>
              ))}
            </div>
          )}
          {canManage && (
            <button
              type="button"
              className="duty-add-btn"
              title={`Assign nurse to ${titleCase(shiftType)} shift`}
              onClick={() => setAssignModal({ wardId: wardId || '', shiftType })}
            >
              +
            </button>
          )}
        </div>
      </td>
    );
  }

  return (
    <section className="dash-duty-section" aria-label="Nurse duty chart">
      <Panel
        title="Nurse Duty Chart"
        subtitle={subtitleParts.join(' · ')}
        actions={
          <div className="duty-toolbar">
            <div className="duty-date-nav">
              <button
                type="button"
                className="hms-btn small ghost"
                aria-label="Previous day"
                disabled={!activeDate}
                onClick={() => setSelectedDate(shiftDate(activeDate, -1))}
              >
                ‹
              </button>
              <input
                type="date"
                className="hms-input duty-date-input"
                aria-label="Duty chart date"
                value={activeDate || ''}
                onChange={e => setSelectedDate(e.target.value)}
              />
              <button
                type="button"
                className="hms-btn small ghost"
                aria-label="Next day"
                disabled={!activeDate}
                onClick={() => setSelectedDate(shiftDate(activeDate, 1))}
              >
                ›
              </button>
              {!isToday && data?.today && (
                <button
                  type="button"
                  className="hms-btn small ghost"
                  onClick={() => setSelectedDate('')}
                >
                  Today
                </button>
              )}
            </div>

            {wards.length > 0 && (
              <select
                className="hms-input duty-ward-filter"
                aria-label="Filter by ward"
                value={wardFilter}
                onChange={e => setWardFilter(e.target.value)}
              >
                <option value="">All wards</option>
                {wards.map(ward => (
                  <option key={ward.id} value={ward.id}>{ward.name}</option>
                ))}
              </select>
            )}

            {can('nurses:read') && navigate && (
              <button type="button" className="hms-btn small ghost" onClick={() => navigate('nurses')}>
                Nurses
              </button>
            )}

            {canManage && activeDate && (
              <>
                <button type="button" className="hms-btn small ghost" onClick={() => setAssignModal({ wardId: wardFilter || '', shiftType: currentShift || 'MORNING' })}>
                  + Assign shift
                </button>
                <button type="button" className="hms-btn small primary" onClick={() => setShowGenerate(true)}>
                  Generate roster
                </button>
              </>
            )}
          </div>
        }
        flush
      >
        <ErrorBanner error={duty.error} onRetry={duty.reload} />

        {duty.loading && !data ? (
          <Spinner />
        ) : wards.length === 0 && !hasFloat ? (
          <EmptyState
            title="No wards set up"
            hint="Add wards in Admissions & Beds to organize nurse duty shifts by ward."
          />
        ) : (
          <>
            <div className="duty-chart-summary" aria-label="Shift coverage chart">
              {shiftStats.map(shift => {
                const widthPct = shift.total ? Math.round((shift.total / maxShiftCount) * 100) : 0;
                const active = isToday && currentShift === shift.key;
                return (
                  <div key={shift.key} className={`duty-stat-bar ${active ? 'is-current' : ''}`}>
                    <div className="duty-stat-top">
                      <span>
                        <strong>{shift.label}</strong>
                        <small className="hms-muted"> {shift.hours}</small>
                        {active && (
                          <span className="hms-badge success shift-active-badge" style={{ marginLeft: 6 }}>
                            <span className="shift-live-dot" aria-hidden="true" />
                            Active
                          </span>
                        )}
                      </span>
                      <strong>{shift.total} nurse{shift.total === 1 ? '' : 's'}</strong>
                    </div>
                    <div className="occ-bar" role="img" aria-label={`${shift.label}: ${shift.total} nurses`}>
                      <i style={{ width: `${widthPct}%` }} />
                    </div>
                    <div className="duty-stat-sub hms-muted">
                      {shift.total === 0
                        ? 'No nurses scheduled'
                        : [
                            shift.scheduled ? `${shift.scheduled} scheduled` : null,
                            shift.completed ? `${shift.completed} completed` : null,
                            shift.missed ? `${shift.missed} missed` : null
                          ].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="hms-table-wrap">
              <table className="hms-table compact duty-matrix">
              <thead>
                <tr>
                  <th>Ward</th>
                  {shifts.map(shift => (
                    <th key={shift.key} className={isToday && currentShift === shift.key ? 'duty-col-current' : ''}>
                      <div className="duty-shift-head">
                        <span>{shift.label}</span>
                        {isToday && currentShift === shift.key && (
                          <span className="hms-badge success shift-active-badge">
                            <span className="shift-live-dot" aria-hidden="true" />
                            Active
                          </span>
                        )}
                      </div>
                      <small className="hms-muted">{shift.hours}</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {wards.map(ward => {
                  const wardMap = byWardAndShift.get(ward.id) || { MORNING: [], EVENING: [], NIGHT: [] };
                  const assignedRoster = wardNursesMap.get(ward.id) || [];

                  return (
                    <tr key={ward.id}>
                      <td className="duty-ward-cell">
                        <strong>{ward.name}</strong>
                        <div className="hms-muted" style={{ fontSize: 12 }}>
                          {[titleCase(ward.type), ward.floor ? `Floor ${ward.floor}` : null].filter(Boolean).join(' · ')}
                        </div>
                        {assignedRoster.length > 0 && (
                          <div className="duty-ward-nurses" title="Nurses assigned to this ward">
                            <small className="hms-muted">
                              Assigned: {assignedRoster.map(n => fullName(n)).join(', ')}
                            </small>
                          </div>
                        )}
                      </td>
                      {shifts.map(shift => renderCell(ward.id, shift.key, wardMap[shift.key] || []))}
                    </tr>
                  );
                })}

                {hasFloat && (
                  <tr>
                    <td className="duty-ward-cell">
                      <strong>Float / Unassigned</strong>
                      <div className="hms-muted" style={{ fontSize: 12 }}>General coverage</div>
                    </td>
                    {shifts.map(shift => renderCell('', shift.key, floatAssignments[shift.key] || []))}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          </>
        )}
      </Panel>

      {assignModal && activeDate && (
        <AssignShiftModal
          date={activeDate}
          wards={wards}
          nurses={nurses}
          initial={assignModal}
          onClose={() => setAssignModal(null)}
          onSaved={() => {
            setAssignModal(null);
            duty.reload();
          }}
        />
      )}

      {showGenerate && activeDate && (
        <GenerateRosterModal
          defaultDate={activeDate}
          wards={wards}
          onClose={() => setShowGenerate(false)}
          onDone={() => {
            setShowGenerate(false);
            duty.reload();
          }}
        />
      )}

      {editingShift && (
        <EditShiftModal
          assignment={editingShift}
          wards={wards}
          onClose={() => setEditingShift(null)}
          onSaved={() => {
            setEditingShift(null);
            duty.reload();
          }}
        />
      )}
    </section>
  );
}
