const express = require('express');
const { z } = require('zod');

const service = require('./billing.service');
const { authenticate } = require('../../middleware/auth.middleware');
const { requirePermission, preventReadOnlyWrites } = require('../../middleware/permission.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { validateUuidParam } = require('../../middleware/validate.middleware');
const { recordAudit } = require('../../utils/audit');
const { parse, paging, money, pageMeta } = require('../../utils/parse');

const router = express.Router();

router.param('id', validateUuidParam);
router.param('patientId', validateUuidParam);
router.use(authenticate);
router.use(requirePasswordChangeCompleted);

const CATEGORIES = ['CONSULTATION', 'LABORATORY', 'MEDICINE', 'ROOM', 'PROCEDURE', 'EMERGENCY', 'AMBULANCE', 'OTHER'];
const METHODS = ['CASH', 'CARD', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'INSURANCE'];

function audit(req, action, entityType, entityId, summary) {
    return recordAudit({ req, action, entityType, entityId, summary });
}

router.get('/summary', requirePermission('billing:read'), async (req, res) => {
    res.json({ success: true, data: await service.summary(req.user) });
});

router.get('/invoices', requirePermission('billing:read'), async (req, res) => {
    const query = parse(paging.extend({
        status: z.enum(['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED']).optional(),
        patientId: z.string().uuid().optional(),
        search: z.string().trim().max(100).optional()
    }), req.query);

    const { data, total } = await service.listInvoices(query);

    audit(req, 'INVOICE_LIST', 'Invoice', null, 'Invoices listed');
    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

router.get('/invoices/:id', requirePermission('billing:read'), async (req, res) => {
    const invoice = await service.getInvoice(req.params.id);

    audit(req, 'INVOICE_VIEW', 'Invoice', invoice.id, 'Invoice viewed');
    res.json({ success: true, data: invoice });
});

router.get('/patients/:patientId/billable', requirePermission('billing:create'), async (req, res) => {
    res.json({ success: true, data: await service.billableItems(req.params.patientId) });
});

router.post('/invoices', requirePermission('billing:create'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({
        patientId: z.string().uuid(),
        appointmentId: z.string().uuid().optional().nullable(),
        dueDate: z.coerce.date().optional().nullable(),
        discount: money.default(0),
        tax: money.default(0),
        lines: z.array(z.object({
            category: z.enum(CATEGORIES),
            description: z.string().trim().min(1, 'Description is required').max(200),
            quantity: z.coerce.number().int().min(1).max(10000).default(1),
            unitPrice: money,
            appointmentId: z.string().uuid().optional().nullable(),
            labOrderItemId: z.string().uuid().optional().nullable(),
            pharmacySaleId: z.string().uuid().optional().nullable()
        })).min(1, 'Add at least one line').max(100)
    }), req.body);

    const invoice = await service.createInvoice(req.user, body);

    audit(req, 'INVOICE_CREATE', 'Invoice', invoice.id, `Invoice issued, ${body.lines.length} line(s)`);
    res.status(201).json({ success: true, message: 'Invoice generated.', data: invoice });
});

router.post('/invoices/:id/payments', requirePermission('billing:payment'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({
        amount: money.refine(value => value > 0, 'Amount must be greater than zero'),
        method: z.enum(METHODS),
        reference: z.string().trim().max(100).optional().transform(value => value || null)
    }), req.body);

    const payment = await service.recordPayment(req.params.id, body, req.user);

    audit(req, 'PAYMENT_RECORD', 'Payment', payment.id, `Payment recorded via ${body.method}`);
    res.status(201).json({
        success: true,
        message: 'Payment recorded.',
        data: { payment, invoice: await service.getInvoice(req.params.id) }
    });
});

router.post('/invoices/:id/cancel', requirePermission('billing:refund_approve'), preventReadOnlyWrites, async (req, res) => {
    const { reason } = parse(z.object({ reason: z.string().trim().min(3, 'Reason is required').max(300) }), req.body);

    await service.cancelInvoice(req.params.id, reason);

    audit(req, 'INVOICE_CANCEL', 'Invoice', req.params.id, 'Invoice cancelled');
    res.json({ success: true, message: 'Invoice cancelled.', data: await service.getInvoice(req.params.id) });
});

module.exports = router;
