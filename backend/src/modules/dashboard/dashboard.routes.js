const express = require('express');
const { z } = require('zod');
const router = express.Router();

const prisma = require('../../config/database');
const { authenticate } = require('../../middleware/auth.middleware');
const { preventReadOnlyWrites } = require('../../middleware/permission.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { dayRangeInTimeZone } = require('../../utils/time');
const { patientScopeFilter } = require('../../utils/scope');
const { parse } = require('../../utils/parse');
const { recordAudit } = require('../../utils/audit');
const nurseSchedule = require('../staff/nurseSchedule.service');
const followups = require('./followup.service');
const notifications = require('./notifications.service');

function scopeOf(user, key) {
    const entry = user.permissions.find(item => item.key === key);

    return entry ? entry.scope : null;
}

const DEFAULT_HOSPITAL = {
    name: 'Shri Krishna Hospital',
    legalName: 'KPME/BGK/2026/00123',
    address: 'Near Bus Stand, Main Road, Jamkhandi, Dist. Bagalkot, Karnataka - 587301',
    phone: '+91 98765 43210',
    email: 'billing@shrikrishnahospital.in'
};

// Hospital name, registration, address, phone and email for the header of printed records.
router.get('/hospital', authenticate, requirePasswordChangeCompleted, async (req, res, next) => {
    try {
        const settings = await prisma.hospitalSettings.findFirst({
            select: { name: true, legalName: true, address: true, phone: true, email: true }
        }).catch(() => null);

        res.json({ success: true, data: settings || DEFAULT_HOSPITAL });
    } catch (error) {
        next(error);
    }
});

router.get('/printed', authenticate, requirePasswordChangeCompleted, async (req, res, next) => {
    try {
        if (!req.user.permissions || req.user.permissions.length === 0) {
            return res.status(403).json({ success: false, message: 'You do not have permission to view printed records.' });
        }

        const keys = String(req.query.keys || '')
            .split(',')
            .map(item => item.trim())
            .filter(Boolean)
            .slice(0, 100);

        const rows = prisma.auditLog?.findMany
            ? await prisma.auditLog.findMany({
                where: {
                    action: 'DOCUMENT_PRINTED',
                    entityType: 'PrintedRecord',
                    ...(keys.length ? { entityId: { in: keys } } : {})
                },
                select: { entityId: true, createdAt: true },
                orderBy: { createdAt: 'desc' },
                take: 500
            }).catch(() => [])
            : [];

        const printed = {};
        for (const row of rows) {
            if (row.entityId && !printed[row.entityId]) printed[row.entityId] = row.createdAt;
        }

        res.json({ success: true, data: { printed } });
    } catch (error) {
        next(error);
    }
});

router.post('/printed', authenticate, requirePasswordChangeCompleted, preventReadOnlyWrites, async (req, res, next) => {
    try {
        if (!req.user.permissions || req.user.permissions.length === 0) {
            return res.status(403).json({ success: false, message: 'You do not have permission to record printed documents.' });
        }

        const { docKey, label } = parse(z.object({
            docKey: z.string().trim().min(1).max(120),
            label: z.string().trim().max(200).optional()
        }), req.body);

        await recordAudit({
            req,
            action: 'DOCUMENT_PRINTED',
            entityType: 'PrintedRecord',
            entityId: docKey,
            summary: label || `Printed ${docKey}`
        });

        res.json({ success: true, data: { docKey, printedAt: new Date() } });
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
            const canCountPatients = patientScope === 'ALL' || patientScope === 'ASSIGNED';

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
                canCountPatients
                    ? prisma.patient.count({
                        where: patientCountWhere
                    })
                    : Promise.resolve(null),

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

// Nurse duty chart for the dashboard (today by default, or a selected YYYY-MM-DD date).
// Accessible to staff roles with shift, nurse, or staff read permissions (never to restricted PATIENT accounts).
const dutyDate = z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
    .refine(value => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Invalid date');

router.get('/nurse-duty', authenticate, requirePasswordChangeCompleted, async (req, res, next) => {
    try {
        const allowed = ['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(req.user.role) ||
            req.user.permissions.some(item => ['hr:shifts_read', 'staff:read', 'nurses:read'].includes(item.key));

        if (!allowed) {
            return res.status(403).json({
                success: false,
                message: 'You do not have permission to view the nurse duty chart.'
            });
        }

        const query = parse(z.object({
            date: dutyDate.optional(),
            wardId: z.string().uuid().optional()
        }).strict(), req.query);

        const data = await nurseSchedule.getDashboardDutyChart({
            dateText: query.date,
            wardId: query.wardId
        });

        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
});

router.get('/followups', authenticate, requirePasswordChangeCompleted, async (req, res, next) => {
    try {
        if (!followups.hasFollowUpPermission(req.user)) {
            return res.status(403).json({
                success: false,
                message: 'You do not have permission to view patient follow-ups.'
            });
        }

        const query = parse(z.object({
            days: z.coerce.number().int().min(1).max(90).default(14),
            doctorId: z.string().uuid().optional()
        }).strict(), req.query);

        const data = await followups.getPatientFollowUps(req.user, {
            days: query.days,
            doctorId: query.doctorId
        });

        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
});

router.get('/notifications', authenticate, requirePasswordChangeCompleted, async (req, res, next) => {
    try {
        const data = await notifications.getUserNotifications(req.user);

        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
});

module.exports = router;
