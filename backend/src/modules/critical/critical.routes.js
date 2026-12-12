const express = require('express');
const { z } = require('zod');

const service = require('./critical.service');
const { authenticate } = require('../../middleware/auth.middleware');
const { preventReadOnlyWrites } = require('../../middleware/permission.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { validateUuidParam } = require('../../middleware/validate.middleware');
const { recordAudit } = require('../../utils/audit');
const { parse, paging, pageMeta } = require('../../utils/parse');

const router = express.Router();

router.param('id', validateUuidParam);
router.use(authenticate);
router.use(requirePasswordChangeCompleted);

const ADMIN_ROLES = ['SUPER_ADMIN', 'HOSPITAL_ADMIN'];

// Like requirePermission, with one addition: an administrator is always allowed. That keeps the administrators able to
// use this feature on a database whose permission list has not been upgraded yet; everyone else needs the permission.
function need(key) {
    return (req, res, next) => {
        const held = req.user.permissions.find(item => item.key === key);

        if (held) {
            req.permissionScope = held.scope;
            return next();
        }

        if (ADMIN_ROLES.includes(req.user.role)) {
            req.permissionScope = 'ALL';
            return next();
        }

        recordAudit({ req, action: 'PERMISSION_DENIED', entityType: 'Permission', summary: `${req.method} ${req.baseUrl}${req.path} needs ${key}` });

        return res.status(403).json({ success: false, message: 'You do not have permission to perform this action.' });
    };
}

const text = (max, label) => z.string().trim().min(1, `${label} is required`).max(max);

router.get('/', need('critical:read'), async (req, res) => {
    const query = parse(paging.extend({
        status: z.enum(['open', 'resolved', 'all']).default('open'),
        patientId: z.string().uuid().optional(),
        admissionId: z.string().uuid().optional()
    }), req.query);
    const { data, total } = await service.listFlags(req.user, req.permissionScope, query);

    recordAudit({ req, action: 'CRITICAL_LIST', entityType: 'PatientCriticalFlag', summary: `Critical flags listed (${query.status})` });
    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

router.post('/', need('critical:mark'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({
        admissionId: z.string().uuid(),
        condition: text(200, 'Condition'),
        severity: z.enum(['WARNING', 'CRITICAL']).optional(),
        doctorId: z.string().uuid().optional()
    }).strict(), req.body);

    const { flag, uhid, admissionNumber } = await service.markCritical(req.user, req.permissionScope, body);

    // The summary carries the UHID and admission number only: no name and no condition.
    recordAudit({ req, action: 'CRITICAL_MARKED', entityType: 'PatientCriticalFlag', entityId: flag.id, summary: `Patient ${uhid} marked ${flag.severity} (admission ${admissionNumber})` });

    // The WhatsApp alert is queued by the WhatsApp module when it is switched on (see whatsapp.service).
    req.criticalFlag = flag;
    const queued = await require('../whatsapp/whatsapp.service').queueAlert(flag.id, req).catch(error => {
        console.error('[whatsapp] could not queue the alert:', error.message);

        return null;
    });

    const fresh = queued ? await service.flagById(flag.id) : flag;

    res.status(201).json({
        success: true,
        message: flag.severity === 'CRITICAL' ? 'Patient marked critical.' : 'Patient flagged with a warning alert.',
        data: fresh
    });
});

router.patch('/:id', need('critical:mark'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({ condition: text(200, 'Condition').optional(), severity: z.enum(['WARNING', 'CRITICAL']).optional() }).strict(), req.body);
    const flag = await service.updateOpenFlag(req.user, req.permissionScope, req.params.id, body);

    recordAudit({ req, action: 'CRITICAL_UPDATED', entityType: 'PatientCriticalFlag', entityId: flag.id, summary: `Critical flag updated (${Object.keys(body).join(', ')})` });
    res.json({ success: true, message: 'Critical flag updated.', data: flag });
});

router.post('/:id/resolve', need('critical:resolve'), preventReadOnlyWrites, async (req, res) => {
    const { note } = parse(z.object({ note: z.string().trim().max(300).optional() }).strict(), req.body || {});
    const flag = await service.resolveFlag(req.user, req.permissionScope, req.params.id, note);

    recordAudit({ req, action: 'CRITICAL_RESOLVED', entityType: 'PatientCriticalFlag', entityId: flag.id, summary: 'Critical flag resolved' });
    res.json({ success: true, message: 'Critical flag resolved.', data: flag });
});

// An administrator sends another WhatsApp alert for a flag that is still open (after a failure, or once a wrong number is fixed).
router.post('/:id/resend-whatsapp', need('whatsapp:retry'), preventReadOnlyWrites, async (req, res) => {
    await service.loadFlag(req.user, req.permissionScope, req.params.id); // 404 for a flag the caller may not see

    const row = await require('../whatsapp/whatsapp.service').resend(req.user, req.params.id, req);

    res.status(202).json({ success: true, message: row.status === 'PENDING' ? 'WhatsApp alert queued.' : `WhatsApp alert recorded as ${row.status.replace(/_/g, ' ').toLowerCase()}.`, data: { id: row.id, status: row.status } });
});

module.exports = router;
