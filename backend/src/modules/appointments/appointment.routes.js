const express = require('express');

const appointmentController = require('./appointment.controller');

const { authenticate } = require('../../middleware/auth.middleware');

const {
    requirePermission,
    preventReadOnlyWrites
} = require('../../middleware/permission.middleware');

const {
    requirePasswordChangeCompleted
} = require('../../middleware/password-change.middleware');

const {
    validateUuidParam,
    validateQuery
} = require('../../middleware/validate.middleware');

const {
    listAppointmentsQuerySchema
} = require('../../validators/appointment.validator');

const { z } = require('zod');
const prisma = require('../../config/database');
const followUpWindow = require('./followup-window');
const { canSeeRevenue } = require('../../utils/revenue-access');
const { recordAudit } = require('../../utils/audit');
const { parse } = require('../../utils/parse');
const { patientScopeFilter } = require('../../utils/scope');

const router = express.Router();

router.param('id', validateUuidParam);

router.use(authenticate);
router.use(requirePasswordChangeCompleted);

// List appointments
router.get(
    '/',
    requirePermission('appointments:read'),
    validateQuery(listAppointmentsQuerySchema),
    appointmentController.getAppointments
);

// Available doctors
router.get(
    '/doctors',
    requirePermission('doctors:read'),
    appointmentController.getAvailableDoctors
);

// Create appointment
router.post(
    '/',
    requirePermission('appointments:book'),
    preventReadOnlyWrites,
    appointmentController.createAppointment
);

// ---- Free follow-up period ----------------------------------------------
// GET shows the current setting to anyone who can see appointments; only the hospital head may change it.
router.get('/followup-policy', requirePermission('appointments:read'), async (req, res) => {
    res.json({ success: true, data: { freeDays: await followUpWindow.getFreeDays(), min: followUpWindow.MIN_FREE_DAYS, max: followUpWindow.MAX_FREE_DAYS, canChange: canSeeRevenue(req.user) } });
});

router.patch('/followup-policy', requirePermission('appointments:read'), preventReadOnlyWrites, async (req, res) => {
    if (!canSeeRevenue(req.user)) {
        recordAudit({ req, action: 'PERMISSION_DENIED', entityType: 'HospitalSettings', summary: 'Free follow-up period change refused: not the hospital head' });
        return res.status(403).json({ success: false, message: 'Only the hospital head can change the free follow-up period.' });
    }

    const { freeDays } = parse(z.object({
        freeDays: z.coerce.number({ message: 'Enter the number of days' }).int('Use a whole number of days').min(followUpWindow.MIN_FREE_DAYS, `At least ${followUpWindow.MIN_FREE_DAYS} day`).max(followUpWindow.MAX_FREE_DAYS, `At most ${followUpWindow.MAX_FREE_DAYS} days`)
    }), req.body || {});

    await prisma.hospitalSettings.upsert({ where: { id: 'singleton' }, update: { followUpFreeDays: freeDays }, create: { id: 'singleton', followUpFreeDays: freeDays } });
    recordAudit({ req, action: 'FOLLOWUP_POLICY_UPDATE', entityType: 'HospitalSettings', entityId: 'singleton', summary: `Free follow-up period set to ${freeDays} days` });
    res.json({ success: true, message: `Free follow-up period is now ${freeDays} days.`, data: { freeDays } });
});

// Where a patient stands with a doctor today: free days left, or "fee applies".
router.get('/followup-window', requirePermission('appointments:read'), async (req, res) => {
    const { patientId, doctorId } = parse(z.object({ patientId: z.string().uuid(), doctorId: z.string().uuid() }), req.query);
    const allowed = await prisma.patient.findFirst({ where: { id: patientId, ...patientScopeFilter(req.user, req.permissionScope) }, select: { id: true } });

    if (!allowed) return res.status(404).json({ success: false, message: 'Patient not found.' });

    const today = followUpWindow.dayOf(new Date());
    const windows = await followUpWindow.windowsForPairs([{ patientId, doctorId }], today);

    res.json({ success: true, data: windows.get(`${patientId}|${doctorId}`) });
});

// View appointment
router.get(
    '/:id',
    requirePermission('appointments:read'),
    appointmentController.getAppointmentById
);

// Appointment prescription print payload
router.get(
    '/:id/prescription-sheet',
    requirePermission('appointments:read'),
    appointmentController.getPrescriptionSheet
);

// Update appointment
router.patch(
    '/:id',
    requirePermission('appointments:change'),
    preventReadOnlyWrites,
    appointmentController.updateAppointment
);

// Cancel appointment
router.patch(
    '/:id/cancel',
    requirePermission('appointments:change'),
    preventReadOnlyWrites,
    appointmentController.cancelAppointment
);

// Reschedule appointment
router.patch(
    '/:id/reschedule',
    requirePermission('appointments:change'),
    preventReadOnlyWrites,
    appointmentController.rescheduleAppointment
);

// Update appointment status
router.patch(
    '/:id/status',
    requirePermission('appointments:update_status'),
    preventReadOnlyWrites,
    appointmentController.updateAppointmentStatus
);

module.exports = router;
