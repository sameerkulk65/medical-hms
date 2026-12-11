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
