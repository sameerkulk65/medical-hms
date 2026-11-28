const express = require('express');

const staffController = require('./staff.controller');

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