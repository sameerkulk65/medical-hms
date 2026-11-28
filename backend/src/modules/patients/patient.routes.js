const express = require('express');

const patientController = require('./patient.controller');

const { authenticate } = require('../../middleware/auth.middleware');
const { requirePermission, preventReadOnlyWrites } =
    require('../../middleware/permission.middleware');

const { requirePasswordChangeCompleted } =
    require('../../middleware/password-change.middleware');

const { validateUuidParam, validateQuery } =
    require('../../middleware/validate.middleware');

const { patientListQuerySchema } =
    require('../../validators/patient.validator');

const router = express.Router();

router.param('id', validateUuidParam);

// All patient routes require authentication
router.use(authenticate);
router.use(requirePasswordChangeCompleted);

// View all patients
router.get(
    '/',
    requirePermission('patients:read'),
    validateQuery(patientListQuerySchema),
    patientController.listPatients
);

// Register a patient
router.post(
    '/',
    requirePermission('patients:create'),
    preventReadOnlyWrites,
    patientController.createPatient
);

// View one patient
router.get(
    '/:id',
    requirePermission('patients:read'),
    patientController.getPatient
);

// Update patient details
router.patch(
    '/:id',
    requirePermission('patients:update'),
    preventReadOnlyWrites,
    patientController.updatePatient
);

// Archive a patient
router.patch(
    '/:id/archive',
    requirePermission('patients:archive'),
    preventReadOnlyWrites,
    patientController.archivePatient
);

module.exports = router;
