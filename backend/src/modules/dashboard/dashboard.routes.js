const express = require('express');
const router = express.Router();

const prisma = require('../../config/database');
const { authenticate } = require('../../middleware/auth.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { dayRangeInTimeZone } = require('../../utils/time');
const { patientScopeFilter } = require('../../utils/scope');

function scopeOf(user, key) {
    const entry = user.permissions.find(item => item.key === key);

    return entry ? entry.scope : null;
}

// Hospital name, address and phone for the header of printed records. Not secret;
// any signed-in user may read it.
router.get('/hospital', authenticate, requirePasswordChangeCompleted, async (req, res, next) => {
    try {
        const settings = await prisma.hospitalSettings.findFirst({ select: { name: true, address: true, phone: true } }).catch(() => null);

        res.json({ success: true, data: settings || { name: 'Medicare Hospital', address: null, phone: null } });
    } catch (error) {
        next(error);
    }
});

router.get(
    '/',
    authenticate,
    requirePasswordChangeCompleted,
    async (req, res, next) => {
        try {
            // A signed-in account with no permissions at all (for example a
            // self-registered one) must not see hospital statistics.
            if (req.user.permissions.length === 0) {
                return res.json({
                    success: true,
                    data: {
                        restricted: true,
                        totalPatients: 0,
                        totalDoctors: 0,
                        totalNurses: 0,
                        todayAppointments: 0,
                        recentPatients: []
                    }
                });
            }

            // "Today" is the hospital's local day, not the server's.
            const { start, end } = dayRangeInTimeZone();

            // Patient names are only listed to roles allowed to see every patient.
            const patientScope = scopeOf(req.user, 'patients:read');
            const canListPatients = patientScope === 'ALL';

            // Under an ASSIGNED scope the patient total counts only the caller's own
            // patients (a doctor's, or the patients in a nurse's wards).
            const patientCountWhere = patientScope === 'ASSIGNED'
                ? { archivedAt: null, ...patientScopeFilter(req.user, 'ASSIGNED') }
                : { archivedAt: null };

            // Appointments counted: everything except cancelled or moved ones,
            // limited to the caller's own calendar under an ASSIGNED scope.
            const appointmentScope = scopeOf(req.user, 'appointments:read');

            const appointmentWhere = {
                scheduledStart: { gte: start, lt: end },
                status: { notIn: ['CANCELLED', 'RESCHEDULED'] }
            };

            let countAppointments = true;

            if (appointmentScope === 'ASSIGNED') {
                if (req.user.employeeId) {
                    appointmentWhere.doctorId = req.user.employeeId;
                } else {
                    countAppointments = false;
                }
            } else if (appointmentScope !== 'ALL') {
                countAppointments = false;
            }

            const [
                totalPatients,
                totalDoctors,
                totalNurses,
                todayAppointments,
                recentPatients
            ] = await Promise.all([
                prisma.patient.count({
                    where: patientCountWhere
                }),

                prisma.employee.count({
                    where: {
                        type: 'DOCTOR',
                        status: 'ACTIVE',
                        archivedAt: null
                    }
                }),

                prisma.employee.count({
                    where: {
                        type: 'NURSE',
                        status: 'ACTIVE',
                        archivedAt: null
                    }
                }),

                countAppointments
                    ? prisma.appointment.count({ where: appointmentWhere })
                    : Promise.resolve(0),

                canListPatients
                    ? prisma.patient.findMany({
                        where: { archivedAt: null },
                        orderBy: { createdAt: 'desc' },
                        take: 5,
                        select: {
                            id: true,
                            uhid: true,
                            firstName: true,
                            lastName: true,
                            status: true,
                            createdAt: true
                        }
                    })
                    : Promise.resolve([])
            ]);

            res.json({
                success: true,
                data: {
                    totalPatients,
                    totalDoctors,
                    totalNurses,
                    todayAppointments,
                    recentPatients
                }
            });
        } catch (error) {
            next(error);
        }
    }
);

module.exports = router;
