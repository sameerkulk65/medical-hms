const express = require('express');
const { z } = require('zod');

const service = require('./pharmacy.service');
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

const FORMS = ['TABLET', 'CAPSULE', 'SYRUP', 'INJECTION', 'OINTMENT', 'DROPS', 'INHALER', 'IV_FLUID', 'OTHER'];

const medicineSchema = z.object({
    name: text(120, 'Name'),
    genericName: optionalText(120),
    strength: optionalText(40),
    form: z.enum(FORMS).default('TABLET'),
    categoryId: z.string().uuid().optional().nullable(),
    manufacturer: optionalText(120),
    sellingPrice: money.default(0),
    packSize: z.coerce.number().int().min(1).max(10000).default(1),
    packUnit: z.string().trim().min(1).max(30).default('Unit'),
    reorderLevel: z.coerce.number().int().min(0).max(1000000).optional().nullable()
});

const listQuery = paging.extend({
    limit: z.coerce.number().int().min(1).max(500).default(25),
    search: z.string().trim().max(100).optional(),
    status: z.enum(['LOW', 'OUT', 'NEAR_EXPIRY', 'EXPIRED']).optional(),
    categoryId: z.string().uuid().optional(),
    includeInactive: z.enum(['true', 'false']).optional().transform(value => value === 'true')
});

function audit(req, action, entityType, entityId, summary) {
    return recordAudit({ req, action, entityType, entityId, summary });
}

// ---- Medicines and stock ----------------------------------------------

router.get('/summary', requirePermission('pharmacy:read'), async (req, res) => {
    res.json({ success: true, data: await service.stockSummary(req.user) });
});

router.get('/categories', requirePermission('pharmacy:read'), async (req, res) => {
    res.json({ success: true, data: await service.listCategories() });
});

router.post('/categories', requirePermission('pharmacy:manage'), preventReadOnlyWrites, async (req, res) => {
    const { name } = parse(z.object({ name: text(80, 'Name') }), req.body);
    const category = await service.createCategory(name);

    audit(req, 'MEDICINE_CATEGORY_CREATE', 'MedicineCategory', category.id, 'Medicine category created');
    res.status(201).json({ success: true, message: 'Category created.', data: category });
});

router.patch('/categories/:id', requirePermission('pharmacy:manage'), preventReadOnlyWrites, async (req, res) => {
    const { name } = parse(z.object({ name: text(80, 'Name') }), req.body);
    const category = await service.renameCategory(req.params.id, name);

    audit(req, 'MEDICINE_CATEGORY_RENAME', 'MedicineCategory', category.id, 'Medicine category renamed');
    res.json({ success: true, message: 'Category renamed.', data: category });
});

router.get('/medicines', requirePermission('pharmacy:read'), async (req, res) => {
    const query = parse(listQuery, req.query);
    const { data, total } = await service.listMedicines(query);

    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

router.post('/medicines', requirePermission('pharmacy:manage'), preventReadOnlyWrites, async (req, res) => {
    const medicine = await service.createMedicine(parse(medicineSchema, req.body));

    audit(req, 'MEDICINE_CREATE', 'Medicine', medicine.id, 'Medicine created');
    res.status(201).json({ success: true, message: 'Medicine added.', data: medicine });
});

router.patch('/medicines/:id', requirePermission('pharmacy:manage'), preventReadOnlyWrites, async (req, res) => {
    const data = parse(medicineSchema.partial().extend({ isActive: z.boolean().optional() }), req.body);
    const medicine = await service.updateMedicine(req.params.id, data);

    audit(req, 'MEDICINE_UPDATE', 'Medicine', medicine.id, 'Medicine updated');
    res.json({ success: true, message: 'Medicine updated.', data: medicine });
});

router.post('/medicines/:id/stock', requirePermission('pharmacy:manage'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({
        batchNumber: text(60, 'Batch number'),
        expiryDate: z.coerce.date(),
        quantity: z.coerce.number().int().min(1).max(1000000).optional(),
        bundles: z.coerce.number().int().min(1).max(100000).optional(),
        unitsPerBundle: z.coerce.number().int().min(1).max(10000).optional(),
        purchasePrice: money.default(0),
        pricePerBundle: z.coerce.number().finite().min(0).max(10000000).optional().nullable(),
        supplierId: z.string().uuid().optional().nullable()
    }).refine(data => data.quantity != null || data.bundles != null, {
        message: 'Quantity or number of bundles is required.'
    }), req.body);

    const batch = await service.receiveStock(req.params.id, body, req.user);
    const addedUnits = batch.receivedUnits ?? body.quantity;

    audit(req, 'STOCK_RECEIVE', 'MedicineBatch', batch.id, `Received ${addedUnits} units`);
    res.status(201).json({ success: true, message: `Stock received (+${addedUnits} units).`, data: batch });
});

router.post('/medicines/:id/adjust', requirePermission('pharmacy:manage'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({
        batchId: z.string().uuid(),
        quantityChange: z.coerce.number().int().refine(value => value !== 0, 'Change cannot be zero').refine(value => Math.abs(value) <= 1000000),
        reason: text(200, 'Reason')
    }), req.body);

    const batch = await service.adjustStock(req.params.id, body, req.user);

    audit(req, 'STOCK_ADJUST', 'MedicineBatch', batch.id, `Adjusted by ${body.quantityChange}: ${body.reason}`);
    res.json({ success: true, message: 'Stock adjusted.', data: batch });
});

// ---- Direct counter sales ----------------------------------------------

const salesQuery = paging.extend({
    search: z.string().trim().max(100).optional(),
    todayOnly: z.enum(['true', 'false']).optional().transform(value => value === 'true')
});

const saleItemSchema = z.object({
    medicineId: z.string().uuid(),
    quantity: z.coerce.number().int().min(1).max(100000).optional(),
    bundles: z.coerce.number().int().min(1).max(10000).optional()
}).refine(item => item.quantity != null || item.bundles != null, {
    message: 'Quantity or number of bundles is required.'
});

const saleSchema = z.object({
    patientId: z.string().uuid().optional().nullable(),
    note: optionalText(160),
    items: z.array(saleItemSchema).min(1, 'Add at least one medicine').max(30)
});

router.get('/sales', requirePermission('pharmacy:read'), async (req, res) => {
    const query = parse(salesQuery, req.query);
    const { data, total } = await service.listSales(query);

    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

router.post('/sales', requirePermission('pharmacy:dispense'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(saleSchema, req.body);
    const sale = await service.recordSale(body, req.user);

    audit(req, 'PHARMACY_SALE_CREATE', 'PharmacySale', sale.id, `Counter sale ${sale.saleNumber} (${sale.totalUnits} units)`);
    res.status(201).json({
        success: true,
        message: `Sale ${sale.saleNumber} recorded (${sale.totalUnits} ${sale.totalUnits === 1 ? 'unit' : 'units'}).`,
        data: sale
    });
});

// ---- Prescriptions ------------------------------------------------------

const prescriptionQuery = paging.extend({
    status: z.enum(['ISSUED', 'PARTIALLY_DISPENSED', 'DISPENSED', 'CANCELLED']).optional(),
    patientId: z.string().uuid().optional()
});

router.get('/prescriptions', requirePermission('prescriptions:read'), async (req, res) => {
    const query = parse(prescriptionQuery, req.query);
    const { data, total } = await service.listPrescriptions(query, req.user, req.permissionScope);

    audit(req, 'PRESCRIPTION_LIST', 'Prescription', null, 'Prescriptions listed');
    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

router.post('/prescriptions', requirePermission('prescriptions:write'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(z.object({
        patientId: z.string().uuid(),
        appointmentId: z.string().uuid().optional().nullable(),
        diagnosis: optionalText(500),
        notes: optionalText(1000),
        followUpDate: z.coerce.date().optional().nullable(),
        items: z.array(z.object({
            medicineId: z.string().uuid(),
            dosage: text(60, 'Dosage'),
            frequency: text(60, 'Frequency'),
            durationDays: z.coerce.number().int().min(1).max(365),
            route: optionalText(40),
            instructions: optionalText(300),
            quantity: z.coerce.number().int().min(1).max(100000)
        })).min(1, 'Add at least one medicine').max(30)
    }), req.body);

    const rx = await service.createPrescription(req.user, req.permissionScope, body);

    audit(req, 'PRESCRIPTION_CREATE', 'Prescription', rx.id, 'Prescription issued');
    res.status(201).json({ success: true, message: 'Prescription issued.', data: rx });
});

router.post('/prescriptions/:id/cancel', requirePermission('prescriptions:write'), preventReadOnlyWrites, async (req, res) => {
    const rx = await service.cancelPrescription(req.params.id, req.user, req.permissionScope);

    audit(req, 'PRESCRIPTION_CANCEL', 'Prescription', rx.id, 'Prescription cancelled');
    res.json({ success: true, message: 'Prescription cancelled.', data: rx });
});

router.post('/prescriptions/:id/dispense', requirePermission('pharmacy:dispense'), preventReadOnlyWrites, async (req, res) => {
    const { allowPartial } = parse(z.object({ allowPartial: z.boolean().default(false) }), req.body || {});
    const result = await service.dispensePrescription(req.params.id, { allowPartial }, req.user);

    audit(req, 'PRESCRIPTION_DISPENSE', 'PharmacySale', result.sale.id, result.shortages.length ? 'Partially dispensed' : 'Dispensed');
    res.status(201).json({
        success: true,
        message: result.shortages.length ? 'Prescription partially dispensed.' : 'Prescription dispensed.',
        data: result
    });
});

module.exports = router;
