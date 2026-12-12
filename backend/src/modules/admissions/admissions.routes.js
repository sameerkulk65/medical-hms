const express = require('express');
const { z } = require('zod');

const service = require('./admissions.service');
const { authenticate } = require('../../middleware/auth.middleware');
const { requirePermission, preventReadOnlyWrites } = require('../../middleware/permission.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { validateUuidParam } = require('../../middleware/validate.middleware');
const { scopeOf } = require('../../utils/scope');
const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { parse, paging, pageMeta } = require('../../utils/parse');

const router = express.Router();

router.param('id', validateUuidParam);
router.use(authenticate);
router.use(requirePasswordChangeCompleted);

const text = (max, label) => z.string().trim().min(1, `${label} is required`).max(max);
const optionalText = max => z.string().trim().max(max).optional().nullable().transform(value => value || null);
const optionalId = z.string().uuid().optional().nullable().or(z.literal('').transform(() => null));
const optionalDate = z.coerce.date().optional().nullable().or(z.literal('').transform(() => null));

function audit(req, action, entityType, entityId, summary) {
    return recordAudit({ req, action, entityType, entityId, summary });
}

// ---- Wards and beds ---------------------------------------------------------------------

router.get('/wards', requirePermission('wards:read'), async (req, res) => {
    res.json({ success: true, data: await service.listWards(req.user) });
});

router.get('/departments', requirePermission('admissions:read'), async (req, res) => {
    res.json({ success: true, data: await service.listDepartments() });
});

router.get('/beds/available', requirePermission('wards:read'), async (req, res) => {
    res.json({ success: true, data: await service.availableBeds() });
});

router.post('/wards', requirePermission('wards:manage'), preventReadOnlyWrites, async (req, res) => {
    const data = parse(z.object({
        code: text(20, 'Code').transform(value => value.toUpperCase()),
        name: text(80, 'Name'),
        type: z.enum(['ICU', 'GENERAL', 'PRIVATE', 'EMERGENCY', 'MATERNITY', 'PEDIATRIC', 'ISOLATION', 'OPERATION_THEATRE']),
        floor: optionalText(20),
        departmentId: optionalId
    }), req.body);

    const ward = await service.createWard(data);

    audit(req, 'WARD_CREATE', 'Ward', ward.id, 'Ward created');
    res.status(201).json({ success: true, message: 'Ward created.', data: ward });
});

router.post('/wards/:id/beds', requirePermission('wards:manage'), preventReadOnlyWrites, async (req, res) => {
    const data = parse(z.object({
        bedNumber: text(20, 'Bed number'),
        roomNumber: optionalText(20),
        dailyRate: z.coerce.number().min(0).max(1000000).default(0)
    }), req.body);

    const bed = await service.createBed(req.params.id, data);

    audit(req, 'BED_CREATE', 'Bed', bed.id, 'Bed added');
    res.status(201).json({ success: true, message: 'Bed added.', data: bed });
});

router.patch('/beds/:id/status', requirePermission('beds:update_status'), preventReadOnlyWrites, async (req, res) => {
    const { status } = parse(z.object({ status: z.enum(['AVAILABLE', 'CLEANING', 'MAINTENANCE', 'RESERVED']) }), req.body);
    const bed = await service.setBedStatus(req.params.id, status, req.user);

    audit(req, 'BED_STATUS', 'Bed', bed.id, `Bed set to ${status}`);
    res.json({ success: true, message: 'Bed status updated.', data: bed });
});

// Housekeeping finishes cleaning: Cleaning -> Available.
router.post('/beds/:id/mark-clean', requirePermission('beds:mark_clean'), preventReadOnlyWrites, async (req, res) => {
    const bed = await service.setBedStatus(req.params.id, 'AVAILABLE', req.user, 'clean');

    audit(req, 'BED_CLEANED', 'Bed', bed.id, 'Bed marked clean and available');
    res.json({ success: true, message: 'Bed marked clean and available.', data: bed });
});

// Nursing staff ask for an available bed to be cleaned: Available -> Cleaning.
router.post('/beds/:id/request-cleaning', requirePermission('beds:request_cleaning'), preventReadOnlyWrites, async (req, res) => {
    const bed = await service.setBedStatus(req.params.id, 'CLEANING', req.user, 'request-cleaning');

    audit(req, 'BED_CLEANING_REQUESTED', 'Bed', bed.id, 'Bed cleaning requested');
    res.json({ success: true, message: 'Cleaning requested.', data: bed });
});

// ---- Discharge records (before the :id routes) ---------------------------------------------

router.get('/discharges', requirePermission('discharge:read'), async (req, res) => {
    const query = parse(paging.extend({ search: z.string().trim().max(100).optional() }), req.query);
    const { data, total } = await service.listDischarges(query, req.user, req.permissionScope);

    audit(req, 'DISCHARGE_LIST', 'DischargeSummary', null, 'Discharge records listed');
    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

router.get('/summary', requirePermission('admissions:read'), async (req, res) => {
    res.json({ success: true, data: await service.summary(req.user, req.permissionScope) });
});

// ---- Admissions ------------------------------------------------------------------------------

router.get('/', requirePermission('admissions:read'), async (req, res) => {
    const query = parse(paging.extend({
        status: z.enum(['ACTIVE', 'ADMITTED', 'UNDER_TREATMENT', 'DISCHARGED', 'TRANSFERRED_OUT', 'LEFT_AGAINST_ADVICE', 'DECEASED']).optional(),
        search: z.string().trim().max(100).optional(),
        patientId: z.string().uuid().optional()
    }), req.query);

    const { data, total } = await service.listAdmissions(query, req.user, req.permissionScope);

    audit(req, 'ADMISSION_LIST', 'Admission', null, 'Admissions listed');
    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

router.get('/:id', requirePermission('admissions:read'), async (req, res) => {
    const admission = await service.getAdmission(req.params.id, req.user, req.permissionScope);

    audit(req, 'ADMISSION_VIEW', 'Admission', admission.id, 'Admission viewed');
    res.json({ success: true, data: admission });
});

router.post('/', requirePermission('admissions:create'), preventReadOnlyWrites, async (req, res) => {
    // Choosing a bed is a separate permission.
    if (!service.has(req.user, 'beds:allocate')) {
        throw new HttpError(403, 'You do not have permission to assign beds.');
    }

    const data = parse(z.object({
        patientId: z.string().uuid(),
        doctorId: z.string().uuid(),
        departmentId: optionalId,
        wardId: optionalId,
        bedId: z.string().uuid({ message: 'Select a bed' }),
        admittedAt: optionalDate,
        source: z.enum(['OPD', 'EMERGENCY', 'REFERRAL', 'DIRECT']).default('OPD'),
        reason: text(500, 'Admission reason'),
        diagnosisOnAdmission: optionalText(500),
        notes: optionalText(2000)
    }), req.body);

    const admission = await service.createAdmission(req.user, req.permissionScope, data);

    audit(req, 'ADMISSION_CREATE', 'Admission', admission.id, `Admitted to bed ${admission.bed?.bedNumber}`);
    res.status(201).json({ success: true, message: 'Patient admitted.', data: admission });
});

router.post('/:id/transfer', requirePermission('beds:allocate'), preventReadOnlyWrites, async (req, res) => {
    const data = parse(z.object({ bedId: z.string().uuid({ message: 'Select a bed' }), reason: text(300, 'Reason') }), req.body);

    // Scope check first: enforce patient/admission visibility alongside beds:allocate.
    const admissionScope = scopeOf(req.user, 'admissions:read') || req.permissionScope;
    await service.getAdmission(req.params.id, req.user, admissionScope);

    const admission = await service.transferBed(req.params.id, req.user, data);

    audit(req, 'ADMISSION_TRANSFER', 'Admission', admission.id, `Moved to bed ${admission.bed?.bedNumber}`);
    res.json({ success: true, message: 'Patient moved to the new bed.', data: admission });
});

router.patch('/:id/status', requirePermission('admissions:create'), preventReadOnlyWrites, async (req, res) => {
    const { status } = parse(z.object({ status: z.enum(['ADMITTED', 'UNDER_TREATMENT']) }), req.body);
    const admission = await service.setAdmissionStatus(req.params.id, status, req.user, req.permissionScope);

    audit(req, 'ADMISSION_STATUS', 'Admission', admission.id, `Status set to ${status}`);
    res.json({ success: true, message: 'Admission status updated.', data: admission });
});

router.post('/:id/discharge', requirePermission('discharge:write'), preventReadOnlyWrites, async (req, res) => {
    const data = parse(z.object({
        dischargedAt: optionalDate,
        finalDiagnosis: text(500, 'Discharge diagnosis'),
        treatmentSummary: text(4000, 'Treatment summary'),
        proceduresPerformed: optionalText(2000),
        conditionAtDischarge: z.enum(['RECOVERED', 'IMPROVED', 'UNCHANGED', 'REFERRED', 'LEFT_AGAINST_ADVICE']),
        medicinesAdvised: optionalText(2000),
        followUpInstructions: optionalText(2000),
        followUpDate: optionalDate,
        notes: optionalText(2000),
        dischargingDoctorId: optionalId
    }), req.body);

    const result = await service.discharge(req.params.id, req.user, req.permissionScope, data);

    audit(req, 'ADMISSION_DISCHARGE', 'Admission', req.params.id, `Discharged (${data.conditionAtDischarge})`);
    res.status(201).json({ success: true, message: 'Patient discharged.', data: result });
});

router.get('/:id/discharge-summary', requirePermission('discharge:read'), async (req, res) => {
    const data = await service.getDischargeSummary(req.params.id, req.user, req.permissionScope);

    audit(req, 'DISCHARGE_VIEW', 'DischargeSummary', data.summary.id, 'Discharge summary viewed');
    res.json({ success: true, data });
});

module.exports = router;
