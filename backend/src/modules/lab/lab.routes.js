const express = require('express');
const { z } = require('zod');

const service = require('./lab.service');
const { authenticate } = require('../../middleware/auth.middleware');
const { requirePermission, preventReadOnlyWrites } = require('../../middleware/permission.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { validateUuidParam } = require('../../middleware/validate.middleware');
const { recordAudit } = require('../../utils/audit');
const { parse, paging, money, pageMeta } = require('../../utils/parse');

const router = express.Router();

router.param('id', validateUuidParam);
router.use(authenticate);
router.use(requirePasswordChangeCompleted);

const text = (max, label) => z.string().trim().min(1, `${label} is required`).max(max);
const optionalText = max => z.string().trim().max(max).optional().transform(value => value || null);

function audit(req, action, entityId, summary) {
    return recordAudit({ req, action, entityType: 'LabOrder', entityId, summary });
}

// ---- Catalogue -----------------------------------------------------------

router.get('/categories', requirePermission('lab:read'), async (req, res) => {
    res.json({ success: true, data: await service.listCategories() });
});

router.post('/categories', requirePermission('lab:process'), preventReadOnlyWrites, async (req, res) => {
    const { name } = parse(z.object({ name: text(80, 'Name') }), req.body);
    const category = await service.createCategory(name);

    recordAudit({ req, action: 'LAB_CATEGORY_CREATE', entityType: 'LabTestCategory', entityId: category.id, summary: 'Lab category created' });
    res.status(201).json({ success: true, message: 'Category created.', data: category });
});

router.get('/tests', requirePermission('lab:read'), async (req, res) => {
    const query = parse(z.object({
        search: z.string().trim().max(100).optional(),
        categoryId: z.string().uuid().optional(),
        includeInactive: z.enum(['true', 'false']).optional().transform(value => value === 'true')
    }), req.query);

    res.json({ success: true, data: await service.listTests(query) });
});

const testSchema = z.object({
    code: text(30, 'Code').transform(value => value.toUpperCase()),
    name: text(120, 'Name'),
    categoryId: z.string().uuid(),
    price: money.default(0),
    sampleType: optionalText(40),
    unit: optionalText(30),
    referenceRange: optionalText(100),
    turnaroundHours: z.coerce.number().int().min(1).max(720).default(24)
});

router.post('/tests', requirePermission('lab:process'), preventReadOnlyWrites, async (req, res) => {
    const test = await service.createTest(parse(testSchema, req.body));

    recordAudit({ req, action: 'LAB_TEST_CREATE', entityType: 'LabTest', entityId: test.id, summary: 'Lab test created' });
    res.status(201).json({ success: true, message: 'Test added to the catalogue.', data: test });
});

router.patch('/tests/:id', requirePermission('lab:process'), preventReadOnlyWrites, async (req, res) => {
    const data = parse(testSchema.partial().extend({ isActive: z.boolean().optional() }), req.body);
    const test = await service.updateTest(req.params.id, data);

    recordAudit({ req, action: 'LAB_TEST_UPDATE', entityType: 'LabTest', entityId: test.id, summary: 'Lab test updated' });
    res.json({ success: true, message: 'Test updated.', data: test });
});

// ---- Orders --------------------------------------------------------------

router.get('/summary', requirePermission('lab:read'), async (req, res) => {
    res.json({ success: true, data: await service.summary(req.user, req.permissionScope) });
});

router.get('/orders', requirePermission('lab:read'), async (req, res) => {
    const query = parse(paging.extend({
        status: z.enum(['ORDERED', 'SAMPLE_COLLECTED', 'IN_PROCESSING', 'COMPLETED', 'CANCELLED']).optional(),
        priority: z.enum(['ROUTINE', 'URGENT', 'STAT']).optional(),
        patientId: z.string().uuid().optional()
    }), req.query);

    const { data, total } = await service.listOrders(query, req.user, req.permissionScope);

    audit(req, 'LAB_ORDER_LIST', null, 'Lab orders listed');
    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

router.get('/orders/:id', requirePermission('lab:read'), async (req, res) => {
    const order = await service.getOrder(req.params.id, req.user, req.permissionScope);

    audit(req, 'LAB_ORDER_VIEW', order.id, 'Lab order viewed');
    res.json({ success: true, data: order });
});

router.post('/orders', requirePermission('lab:order'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({
        patientId: z.string().uuid(),
        appointmentId: z.string().uuid().optional().nullable(),
        priority: z.enum(['ROUTINE', 'URGENT', 'STAT']).default('ROUTINE'),
        testIds: z.array(z.string().uuid()).min(1, 'Select at least one test').max(30)
    }), req.body);

    const order = await service.createOrder(req.user, req.permissionScope, body);

    audit(req, 'LAB_ORDER_CREATE', order.id, `Lab order with ${body.testIds.length} test(s)`);
    res.status(201).json({ success: true, message: 'Lab order created.', data: order });
});

router.post('/orders/:id/collect-sample', requirePermission('lab:process'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({ sampleType: optionalText(40) }), req.body || {});

    await service.collectSample(req.params.id, body, req.user);
    audit(req, 'LAB_SAMPLE_COLLECT', req.params.id, 'Sample collected');
    res.json({ success: true, message: 'Sample collected.', data: await service.getOrder(req.params.id, req.user, 'ALL') });
});

router.post('/orders/:id/cancel', requirePermission('lab:order'), preventReadOnlyWrites, async (req, res) => {
    await service.getOrder(req.params.id, req.user, req.permissionScope); // scope check
    await service.cancelOrder(req.params.id);

    audit(req, 'LAB_ORDER_CANCEL', req.params.id, 'Lab order cancelled');
    res.json({ success: true, message: 'Lab order cancelled.' });
});

function requireAnyPermission(keys, deniedMessage) {
    return (req, res, next) => {
        const held = req.user?.permissions?.find(item => keys.includes(item.key));

        if (!held) {
            recordAudit({ req, action: 'PERMISSION_DENIED', entityType: 'Permission', summary: `${req.method} ${req.baseUrl}${req.path} needs ${keys.join(' or ')}` });
            return res.status(403).json({ success: false, message: deniedMessage });
        }

        req.permissionScope = held.scope;
        next();
    };
}

const canGenerateLabInvoice = requireAnyPermission(
    ['lab:process', 'billing:create'],
    'You do not have permission to generate a laboratory invoice.'
);

const canReadLabInvoice = requireAnyPermission(
    ['lab:process', 'billing:read', 'billing:create'],
    'You do not have permission to view laboratory invoices.'
);

router.post('/orders/:id/invoice', canGenerateLabInvoice, preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({
        itemId: z.string().uuid().optional().nullable(),
        discount: money.default(0),
        tax: money.default(0)
    }), req.body || {});

    const invoice = await service.generateOrderInvoice(req.params.id, req.user, req.permissionScope, body);
    const order = await service.getOrder(req.params.id, req.user, req.permissionScope);

    audit(req, 'LAB_INVOICE_CREATE', req.params.id, `Lab invoice ${invoice.invoiceNumber} generated`);
    res.status(201).json({ success: true, message: `Invoice ${invoice.invoiceNumber} generated.`, data: { invoice, order } });
});

router.get('/invoices/:id', canReadLabInvoice, async (req, res) => {
    const invoice = await service.getLabInvoice(req.params.id, req.user, req.permissionScope);

    res.json({ success: true, data: invoice });
});

router.post('/items/:id/result', requirePermission('lab:process'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({
        value: text(200, 'Result value'),
        unit: optionalText(30),
        referenceRange: optionalText(100),
        flag: z.enum(['NORMAL', 'LOW', 'HIGH', 'CRITICAL']).default('NORMAL'),
        remarks: optionalText(500)
    }), req.body);

    const orderId = await service.enterResult(req.params.id, body, req.user);

    audit(req, 'LAB_RESULT_ENTER', orderId, `Result entered (${body.flag})`);
    res.json({ success: true, message: 'Result saved.', data: await service.getOrder(orderId, req.user, 'ALL') });
});

router.post('/items/:id/verify', requirePermission('lab:verify'), preventReadOnlyWrites, async (req, res) => {
    const { orderId } = await service.verifyResult(req.params.id, req.user);

    audit(req, 'LAB_RESULT_VERIFY', orderId, 'Result verified');
    res.json({ success: true, message: 'Result verified.', data: await service.getOrder(orderId, req.user, 'ALL') });
});

module.exports = router;
