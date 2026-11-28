// Record-level access rules for permission scopes (ALL / ASSIGNED / OWN).
// The permission middleware stores the scope on req.permissionScope; these
// helpers turn it into database filters. They fail closed: a scope that cannot
// be resolved to a rule matches nothing.

const MATCH_NOTHING = { id: { in: [] } };

// Prisma `where` fragment limiting which patients a user may see.
function patientScopeFilter(user, scope) {
    if (scope === 'ALL') return {};

    if (scope === 'ASSIGNED') {
        // A doctor's assigned patients (docs/PERMISSIONS.md). Nurse, pharmacist
        // and lab-technician rules depend on modules that are not built yet,
        // so those roles see no patients under ASSIGNED until they exist.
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
                                status: 'ADMITTED'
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

module.exports = {
    MATCH_NOTHING,
    patientScopeFilter,
    canAccessAppointment
};
