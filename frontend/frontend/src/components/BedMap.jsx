import { useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { formatDateTime, fullName, titleCase } from '../hooks';
import { Modal, useFeedback } from './ui';

// Bed status mapping
const STATE = {
  OCCUPIED: 'occupied',
  AVAILABLE: 'available',
  CLEANING: 'cleaning',
  MAINTENANCE: 'other',
  RESERVED: 'other'
};

// Bed statistics
export function bedCounts(wards) {
  const beds = (wards || []).flatMap(ward => ward.beds || []);

  const count = status =>
    beds.filter(bed => bed.status === status).length;

  const occupied = count('OCCUPIED');

  return {
    total: beds.length,
    occupied,
    available: count('AVAILABLE'),
    cleaning: count('CLEANING'),
    percent: beds.length
      ? Math.round((occupied / beds.length) * 100)
      : 0
  };
}

// Permissions
function useBedRights() {
  const { user, can } = useAuth();

  const admin =
    user.role === 'SUPER_ADMIN' ||
    user.role === 'HOSPITAL_ADMIN';

  return {
    markClean: admin || can('beds:mark_clean'),
    requestCleaning: admin || can('beds:request_cleaning')
  };
}

// Patient age
function age(dateOfBirth) {
  if (!dateOfBirth) return null;

  return Math.max(
    0,
    Math.floor(
      (Date.now() - new Date(dateOfBirth).getTime()) / 31557600000
    )
  );
}

// Bed details dialog
function BedDialog({
  ward,
  bed,
  onClose,
  onChanged,
  onOpenAdmission
}) {
  const rights = useBedRights();
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);

  const occupant = bed.occupant;

  async function act(path) {
    setBusy(true);

    try {
      const res = await api(
        `/admissions/beds/${bed.id}/${path}`,
        { method: 'POST' }
      );

      toast.success(res.message);
      onChanged();
      onClose();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`${ward.name} · Bed ${bed.bedNumber}`}
      onClose={onClose}
      overlayClass="confirm-overlay"
    >
      <p>
        <span className={`bed-chip ${STATE[bed.status]}`}>
          {titleCase(bed.status)}
        </span>
        {bed.roomNumber ? ` · Room ${bed.roomNumber}` : ''}
      </p>

      {occupant ? (
        <dl className="bed-details">
          <dt>Patient</dt>
          <dd>{fullName(occupant.patient)}</dd>

          <dt>UHID</dt>
          <dd>{occupant.patient.uhid}</dd>

          <dt>Age / sex</dt>
          <dd>
            {[
              age(occupant.patient.dateOfBirth) !== null &&
                `${age(occupant.patient.dateOfBirth)} yrs`,
              occupant.patient.gender &&
                titleCase(occupant.patient.gender)
            ].filter(Boolean).join(' / ') || '—'}
          </dd>

          <dt>Admission</dt>
          <dd>{occupant.admissionNumber}</dd>

          <dt>Admitted</dt>
          <dd>{formatDateTime(occupant.admittedAt)}</dd>

          <dt>Doctor</dt>
          <dd>{occupant.doctor || '—'}</dd>
        </dl>
      ) : bed.status === 'CLEANING' ? (
        <p className="hms-muted">
          This bed is being cleaned. It cannot be given to a patient
          until housekeeping marks it clean.
        </p>
      ) : bed.status === 'AVAILABLE' ? (
        <p className="hms-muted">
          This bed is free and can be given to a patient from Admissions.
        </p>
      ) : (
        <p className="hms-muted">
          This bed is {titleCase(bed.status).toLowerCase()}
          {' '}and is not available to patients.
        </p>
      )}

      <div className="hms-modal-actions">
        {occupant && onOpenAdmission && (
          <button
            type="button"
            className="hms-btn primary"
            onClick={() => {
              onClose();
              onOpenAdmission(occupant.admissionId);
            }}
          >
            Open admission
          </button>
        )}

        {!occupant &&
          bed.status === 'CLEANING' &&
          rights.markClean && (
            <button
              type="button"
              className="hms-btn primary"
              disabled={busy}
              onClick={() => act('mark-clean')}
            >
              {busy ? 'Saving…' : 'Mark clean'}
            </button>
          )}

        {!occupant &&
          bed.status === 'AVAILABLE' &&
          rights.requestCleaning && (
            <button
              type="button"
              className="hms-btn"
              disabled={busy}
              onClick={() => act('request-cleaning')}
            >
              {busy ? 'Saving…' : 'Request cleaning'}
            </button>
          )}

        <button
          type="button"
          className="hms-btn ghost"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </Modal>
  );
}

// Main Bed Map
export default function BedMap({
  wards,
  onChanged,
  onOpenAdmission
}) {
  const [picked, setPicked] = useState(null);

  const counts = bedCounts(wards);

  return (
    <div className="bedmap">

      {/* Overall Bed Statistics */}
      <div className="bedmap-counts">
        <span>
          <strong>{counts.total}</strong> Total
        </span>

        <span className="occupied">
          <strong>{counts.occupied}</strong> Occupied
        </span>

        <span className="available">
          <strong>{counts.available}</strong> Available
        </span>

        <span className="cleaning">
          <strong>{counts.cleaning}</strong> Cleaning
        </span>

        <span>
          <strong>{counts.percent}%</strong> Occupancy
        </span>
      </div>

      {/* Bed Status Legend */}
      <div className="bedmap-legend" aria-label="Color key">
        <span>
          <i className="occupied" />
          Occupied
        </span>

        <span>
          <i className="available" />
          Available
        </span>

        <span>
          <i className="cleaning" />
          Cleaning
        </span>

        <span>
          <i className="other" />
          Maintenance / Reserved
        </span>
      </div>

      {/* Every ward is now an individual horizontal card */}
      {!wards?.length ? (
        <p className="hms-muted">
          No wards or beds have been set up yet.
        </p>
      ) : (
        <div className="bedmap-wards-grid">

          {(wards || []).map(ward => {
            const beds = ward.beds || [];
            const available = beds.filter(bed => bed.status === 'AVAILABLE').length;
            const occupied = beds.filter(bed => bed.status === 'OCCUPIED').length;

            return (
              <section
                key={ward.id}
                className="bedmap-ward"
              >

                {/* Ward Header */}
                <div className="bedmap-ward-header">
                  <div>
                    <h5>{ward.name}</h5>
                    <small>
                      {occupied} occupied · {available} of {beds.length} available
                    </small>
                  </div>

                  <span className="bedmap-ward-total">
                    {beds.length} Beds
                  </span>
                </div>

                {/* Square Bed Tiles */}
                <div className="bedmap-beds">
                  {beds.map(bed => {
                    const shortLabel = {
                      AVAILABLE: 'Free',
                      OCCUPIED: 'Occ',
                      CLEANING: 'Clean',
                      MAINTENANCE: 'Maint',
                      RESERVED: 'Rsvd'
                    }[bed.status] || '';
                    const occupantName = bed.occupant ? fullName(bed.occupant.patient) : '';
                    const hint = bed.occupant
                      ? `${bed.bedNumber} · ${occupantName} (${bed.occupant.patient.uhid})`
                      : `${bed.bedNumber} · ${titleCase(bed.status)}`;

                    return (
                      <button
                        key={bed.id}
                        type="button"
                        className={`bed-tile ${STATE[bed.status] || 'other'}`}
                        onClick={() => setPicked({ ward, bed })}
                        aria-label={`${ward.name} bed ${bed.bedNumber}, ${bed.occupant ? `Occupied by ${occupantName}` : titleCase(bed.status)}`}
                        title={hint}
                      >
                        <strong>{bed.bedNumber}</strong>
                        <small>{shortLabel}</small>
                        <span className="bed-hover-tip" role="tooltip">
                          {bed.occupant ? (
                            <>
                              <b>{occupantName}</b>
                              <span>{bed.occupant.patient.uhid}{bed.occupant.doctor ? ` · ${bed.occupant.doctor}` : ''}</span>
                            </>
                          ) : (
                            <>
                              <b>{bed.bedNumber} · {titleCase(bed.status)}</b>
                              {bed.roomNumber && <span>Room {bed.roomNumber}</span>}
                            </>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>

              </section>
            );
          })}

        </div>
      )}

      {/* Bed Details */}
      {picked && (
        <BedDialog
          ward={picked.ward}
          bed={picked.bed}
          onClose={() => setPicked(null)}
          onChanged={onChanged}
          onOpenAdmission={onOpenAdmission}
        />
      )}

    </div>
  );
}