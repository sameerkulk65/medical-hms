const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');

const staffController = require('./staff.controller');
const staffDirectory = require('./staff.directory');
const accounts = require('./staff.accounts');
const wardAssignments = require('./staff.wardAssignments');
const { validateUuidParam } = require('../../middleware/validate.middleware');
const { recordAudit } = require('../../utils/audit');
const { parse, pageMeta } = require('../../utils/parse');

const { authenticate } = require('../../middleware/auth.middleware');
const { requireTrustedOrigin } = require('../../middleware/csrf.middleware');

const {
    requirePermission,
    preventReadOnlyWrites
} = require('../../middleware/permission.middleware');

const {
    requirePasswordChangeCompleted
} = require('../../middleware/password-change.middleware');

const router = express.Router();

// A malformed id is refused before it reaches the database.
router.param('id', validateUuidParam);
router.param('employeeId', validateUuidParam);
router.param('assignmentId', validateUuidParam);

// Authentication and password verification
router.use(authenticate);
router.use(requirePasswordChangeCompleted);

// Changing staff records and logins is limited to Super Admin and Hospital Admin
// by role as well as by permission. The permission rows live in the database and
// an older database may still give HR Manager some of them; HR is read-only.
function requireStaffAdministrator(req, res, next) {
    if (!accounts.MANAGER_ROLES.includes(req.user.role)) {
        recordAudit({
            req,
            action: 'PERMISSION_DENIED',
            entityType: 'Permission',
            summary: `${req.method} ${req.baseUrl}${req.path} is limited to Super Admin and Hospital Admin`
        });

        return res.status(403).json({
            success: false,
            message: 'Only a Super Admin or Hospital Admin can change staff records and accounts.'
        });
    }

    next();
}

// Doctor / nurse directory for clinical and front-desk roles (doctors:read or
// nurses:read). Contact details only for callers who also hold staff:read.
router.get('/directory', staffDirectory.list);
router.get('/directory/:id', staffDirectory.profile);

// Replace a doctor's weekly availability (previous slots are deactivated, not deleted)
router.put(
    '/directory/:id/schedule',
    requirePermission('staff:update'),
    requireStaffAdministrator,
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
    requireStaffAdministrator,
    preventReadOnlyWrites,
    staffController.createStaff
);

// ---- Staff login accounts ----------------------------------------------------
// Reading needs staff:read (HR Manager can look). Changing needs
// staff:manage_account AND a Super Admin or Hospital Admin role. The rules about
// who may change which account live in staff.accounts.js.

const accountWriteLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: req => `staff-accounts:${req.user.id}`,
    message: { success: false, message: 'Too many account changes. Please try again later.' }
});

const accountRole = z.enum(['HOSPITAL_ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST', 'PHARMACIST', 'LAB_TECHNICIAN', 'ACCOUNTANT', 'HR_MANAGER', 'HOUSEKEEPING']);

const listSchema = z.object({
    type: z.enum(['DOCTOR', 'NURSE', 'LAB_TECHNICIAN', 'PHARMACIST', 'RECEPTIONIST', 'ACCOUNTANT', 'HR_STAFF', 'ADMINISTRATOR', 'DRIVER', 'SUPPORT_STAFF']).optional(),
    employeeId: z.string().uuid().optional(),
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(500).default(100)
});

const manage = [
    requirePermission('staff:manage_account'),
    requireStaffAdministrator,
    preventReadOnlyWrites,
    requireTrustedOrigin,
    accountWriteLimiter
];

// A temporary password is in the response body only: never stored, logged or cached.
function sendWithPassword(res, status, body) {
    res.set('Cache-Control', 'no-store');
    res.status(status).json(body);
}

router.get('/accounts', requirePermission('staff:read'), async (req, res) => {
    const query = parse(listSchema, req.query);
    const { rows, total } = await accounts.listAccounts(req.user, query);

    res.json({ success: true, data: rows, pagination: pageMeta(total, query) });
});

router.post('/:employeeId/account', ...manage, async (req, res) => {
    const { role } = parse(z.object({ role: accountRole }), req.body);
    const result = await accounts.createAccount(req, req.params.employeeId, role);

    sendWithPassword(res, 201, {
        success: true,
        message: 'Login created. Give the temporary password to the staff member now: it will not be shown again.',
        data: result.account,
        temporaryPassword: result.temporaryPassword
    });
});

router.patch('/accounts/:id', ...manage, async (req, res) => {
    const body = parse(z.object({
        isActive: z.boolean().optional(),
        role: accountRole.optional(),
        unlock: z.literal(true).optional()
    }).strict(), req.body);

    res.json({ success: true, message: 'Account updated.', data: await accounts.updateAccount(req, req.params.id, body) });
});

router.post('/accounts/:id/reset-password', ...manage, async (req, res) => {
    const result = await accounts.resetPassword(req, req.params.id);

    sendWithPassword(res, 200, {
        success: true,
        message: 'Password reset. Give the temporary password to the staff member now: it will not be shown again. They must change it at next sign-in.',
        data: result.account,
        temporaryPassword: result.temporaryPassword
    });
});

router.post('/accounts/:id/revoke-sessions', ...manage, async (req, res) => {
    const count = await accounts.revokeSessions(req, req.params.id);

    res.json({ success: true, message: count === 0 ? 'There were no signed-in sessions.' : `Ended ${count} session${count === 1 ? '' : 's'}.`, count });
});

// ---- Nurse ward assignments --------------------------------------------------
// A nurse sees the patients admitted to the wards they are assigned to today, so
// these rows decide a nurse's patient access. Reading needs staff:read (HR
// Manager can look). Changing needs staff:reassign_duties and a Super Admin or
// Hospital Admin role. Ending an assignment keeps it as history.

const wardAssignmentWrite = [
    requirePermission('staff:reassign_duties'),
    requireStaffAdministrator,
    preventReadOnlyWrites,
    requireTrustedOrigin,
    accountWriteLimiter
];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD').refine(value => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), 'Invalid date');

router.get('/wards', requirePermission('staff:read'), async (req, res) => {
    res.json({ success: true, data: await wardAssignments.listWards() });
});

router.get('/nurses/:id/wards', requirePermission('staff:read'), async (req, res) => {
    res.json({ success: true, data: await wardAssignments.listForNurse(req.params.id) });
});

router.post('/nurses/:id/wards', ...wardAssignmentWrite, async (req, res) => {
    const body = parse(z.object({
        wardId: z.string().uuid(),
        fromDate: day.optional(),
        reason: z.string().trim().max(200).optional()
    }).strict(), req.body);

    res.status(201).json({ success: true, message: 'Nurse assigned to the ward.', data: await wardAssignments.assign(req, req.params.id, body) });
});

router.post('/nurses/:id/wards/:assignmentId/end', ...wardAssignmentWrite, async (req, res) => {
    res.json({ success: true, message: 'Assignment ended. It is kept as history.', data: await wardAssignments.end(req, req.params.id, req.params.assignmentId) });
});

module.exports = router;
