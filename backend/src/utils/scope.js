// Record-level access rules for permission scopes (ALL / ASSIGNED / OWN).
// The permission middleware stores the scope on req.permissionScope; these
// helpers turn it into database filters. They fail closed: a scope that cannot
// be resolved to a rule matches nothing.

const { hospitalToday } = require('./time');

const MATCH_NOTHING = { id: { in: [] } };

const OPEN_ADMISSION_STATUSES = ['ADMITTED', 'UNDER_TREATMENT'];

// A nurse's ward assignment counts today when it has started and has not ended.
// toDate is the first day the nurse is no longer assigned, so ending an
// assignment today takes effect today, and a scheduled end keeps working until
// that date. Assignments are never deleted: ended ones stay as history.
function currentWardAssignmentWhere(nurseId, today = hospitalToday()) {
    return {
        nurseId,
        fromDate: { lte: today },
        OR: [{ toDate: null }, { toDate: { gt: today } }]
    };
}

// Admissions a nurse may see: open admissions whose current bed is in a ward the
// nurse is assigned to today. A discharged patient, or one moved to another
// ward, is no longer visible to that nurse.
function nurseAdmissionWhere(user) {
    if (!user.employeeId) return MATCH_NOTHING;

    // Wrapped in AND so a caller that adds its own status filter next to this one
    // narrows the result and can never replace these conditions.
    return {
        AND: [
            { status: { in: OPEN_ADMISSION_STATUSES } },
            {
                bedAllocations: {
                    some: {
                        toAt: null,
                        bed: { ward: { nurses: { some: currentWardAssignmentWhere(user.employeeId) } } }
                    }
                }
            }
        ]
    };
}

// Prisma `where` fragment limiting which patients a user may see.
function patientScopeFilter(user, scope) {
    if (scope === 'ALL') return {};

    if (scope === 'ASSIGNED') {
        // A doctor's assigned patients, or a nurse's patients (those currently
        // admitted to a ward the nurse is assigned to). Pharmacist and
        // lab-technician rules are not built yet, so those roles see no patients
        // under ASSIGNED.
        if (user.role === 'NURSE') {
            return user.employeeId ? { admissions: { some: nurseAdmissionWhere(user) } } : MATCH_NOTHING;
        }

        if (user.role === 'DOCTOR' && user.employeeId) {
            const doctorId = user.employeeId;

            return {
                OR: [
                    { primaryDoctorId: doctorId },
                    { doctorAssignments: { some: { doctorId, toAt: null } } },
                    { appointments: { some: { doctorId } } },
                    {
                        admissions: {
                            some: {
                                admittingDoctorId: doctorId,
                                // Admitted or under treatment: both are open stays. (Matching only
                                // ADMITTED made a doctor lose a patient once treatment started.)
                                status: { in: OPEN_ADMISSION_STATUSES }
                            }
                        }
                    }
                ]
            };
        }
    }

    return MATCH_NOTHING;
}

// True when the user may act on an appointment under the given scope.
function canAccessAppointment(user, scope, appointment) {
    if (scope === 'ALL') return true;

    if (scope === 'ASSIGNED') {
        return Boolean(
            user.employeeId && appointment.doctorId === user.employeeId
        );
    }

    return false;
}

function scopeOf(user, key) {
    return user?.permissions?.find(item => item.key === key)?.scope || null;
}

module.exports = {
    MATCH_NOTHING,
    scopeOf,
    currentWardAssignmentWhere,
    nurseAdmissionWhere,
    patientScopeFilter,
    canAccessAppointment
};
