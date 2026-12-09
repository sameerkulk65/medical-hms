const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');

const service = require('./sms.service');
const { readConfig, configProblem } = require('./sms.config');
const { authenticate } = require('../../middleware/auth.middleware');
const { preventReadOnlyWrites } = require('../../middleware/permission.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { validateUuidParam } = require('../../middleware/validate.middleware');
const { recordAudit } = require('../../utils/audit');
const { parse } = require('../../utils/parse');

const router = express.Router();

router.param('id', validateUuidParam);

// ---- Delivery reports from the provider (no sign-in: it is the provider calling) ---------------------------------
// Open only when MSG91_WEBHOOK_SECRET is set, and only with the secret in the "token" query parameter or the
// x-webhook-token header. The body is normalised here: { requestId, status: "DELIVERED" | "FAILED", error? }.
// Mapping MSG91's own report format onto this needs confirming with a real account.
router.post('/delivery-report', express.json({ limit: '100kb' }), async (req, res) => {
    const { webhookSecret } = readConfig();
    const given = String(req.query.token || req.get('x-webhook-token') || '');
    const a = Buffer.from(given);
    const b = Buffer.from(webhookSecret);
    const ok = Boolean(webhookSecret) && a.length === b.length && crypto.timingSafeEqual(a, b);

    if (!ok) return res.status(404).json({ success: false, message: 'Not found.' });

    const body = parse(z.object({ requestId: z.string().min(1).max(100), status: z.enum(['DELIVERED', 'FAILED']), error: z.string().max(200).optional() }), req.body);

    await service.recordDeliveryReport(body);
    res.json({ success: true });
});

// ---- Signed-in routes -------------------------------------------------------------------------------------------

router.use(authenticate);
router.use(requirePasswordChangeCompleted);

// Whether SMS can be sent, for the administrator's screen. Never returns a key or a template id.
router.get('/status', async (req, res) => {
    if (!['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(req.user.role) && !req.user.permissions.some(item => item.key === 'sms:retry')) {
        return res.status(403).json({ success: false, message: 'You do not have permission to perform this action.' });
    }

    const problem = configProblem();

    res.json({ success: true, data: { ready: !problem, problem } });
});

module.exports = router;
