const express = require('express');

const staffController = require('./staff.controller');
const staffDirectory = require('./staff.directory');
const { validateUuidParam } = require('../../middleware/validate.middleware');

const { authenticate } = require('../../middleware/auth.middleware');

const {
    requirePermission,
    preventReadOnlyWrites
} = require('../../middleware/permission.middleware');

const {
    requirePasswordChangeCompleted
} = require('../../middleware/password-change.middleware');

const router = express.Router();

// Authentication and password verification
router.use(authenticate);
router.use(requirePasswordChangeCompleted);

// Doctor / nurse directory for clinical and front-desk roles (doctors:read or
// nurses:read). Contact details only for callers who also hold staff:read.
router.get('/directory', staffDirectory.list);
router.get('/directory/:id', validateUuidParam, staffDirectory.profile);

// Replace a doctor's weekly availability (previous slots are deactivated, not deleted)
router.put(
    '/directory/:id/schedule',
    validateUuidParam,
    requirePermission('staff:update'),
    preventReadOnlyWrites,
    staffDirectory.setSchedule
);

// View all doctors and nurses
router.get(
    '/',
    requirePermission('staff:read'),
    staffController.listStaff
);

// View active departments
router.get(
    '/departments',
    requirePermission('staff:read'),
    staffController.listDepartments
);

// Register a doctor or nurse
router.post(
    '/',
    requirePermission('staff:create'),
    preventReadOnlyWrites,
    staffController.createStaff
);

module.exports = router;