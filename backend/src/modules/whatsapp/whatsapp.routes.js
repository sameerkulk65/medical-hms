const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');

const service = require('./whatsapp.service');
const { readConfig, configProblem } = require('./whatsapp.config');
const { authenticate } = require('../../middleware/auth.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { parse } = require('../../utils/parse');

const router = express.Router();

function safeEqual(aText, bText) {
    if (!aText || !bText) return false;

    const a = Buffer.from(aText);
    const b = Buffer.from(bText);

    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function verifyMetaSignature(req, appSecret) {
    if (!appSecret) return false;

    const signature = String(req.get('x-hub-signature-256') || '');
    const raw = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
    const expected = `sha256=${crypto.createHmac('sha256', appSecret).update(raw).digest('hex')}`;

    return safeEqual(signature, expected);
}

// ---- Webhook verification (Meta WhatsApp Cloud API) --------------------------------------------------------------
// Open only when WHATSAPP_WEBHOOK_VERIFY_TOKEN is configured.
router.get('/webhook', (req, res) => {
    const { webhookVerifyToken } = readConfig();
    const mode = String(req.query['hub.mode'] || '');
    const token = String(req.query['hub.verify_token'] || '');
    const challenge = String(req.query['hub.challenge'] || '');

    if (mode !== 'subscribe' || !safeEqual(token, webhookVerifyToken)) {
        return res.status(404).json({ success: false, message: 'Not found.' });
    }

    return res.status(200).type('text/plain').send(challenge);
});

// ---- Delivery reports from Meta WhatsApp Cloud API or normalized webhook -----------------------------------------
// Open only when WHATSAPP_APP_SECRET (X-Hub-Signature-256) or WHATSAPP_WEBHOOK_SECRET (?token= / x-webhook-token) is set.
router.post('/webhook', async (req, res) => {
    const { appSecret, webhookSecret } = readConfig();
    const givenToken = String(req.query.token || req.get('x-webhook-token') || '');
    const signatureOk = verifyMetaSignature(req, appSecret);
    const tokenOk = safeEqual(givenToken, webhookSecret);

    if (!signatureOk && !tokenOk) {
        return res.status(404).json({ success: false, message: 'Not found.' });
    }

    if (req.body && req.body.object === 'whatsapp_business_account') {
        await service.processMetaWebhook(req.body);

        return res.json({ success: true });
    }

    const body = parse(
        z.object({
            messageId: z.string().min(1).max(100).optional(),
            requestId: z.string().min(1).max(100).optional(),
            status: z.enum(['DELIVERED', 'FAILED']),
            error: z.string().max(200).optional()
        }).refine(item => Boolean(item.messageId || item.requestId), { message: 'messageId is required' }),
        req.body
    );

    await service.recordDeliveryReport(body);
    res.json({ success: true });
});

// ---- Signed-in routes --------------------------------------------------------------------------------------------

router.use(authenticate);
router.use(requirePasswordChangeCompleted);

// Whether WhatsApp alerts can be sent, for the administrator's screen. Never returns tokens or ids.
router.get('/status', async (req, res) => {
    if (!['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(req.user.role) && !req.user.permissions.some(item => item.key === 'whatsapp:retry')) {
        return res.status(403).json({ success: false, message: 'You do not have permission to perform this action.' });
    }

    const problem = configProblem();

    res.json({ success: true, data: { ready: !problem, problem } });
});

module.exports = router;
