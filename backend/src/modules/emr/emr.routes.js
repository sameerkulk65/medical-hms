const express = require('express');
const { z } = require('zod');

const service = require('./emr.service');
const { authenticate } = require('../../middleware/auth.middleware');
const { requirePermission, preventReadOnlyWrites } = require('../../middleware/permission.middleware');
const { requirePasswordChangeCompleted } = require('../../middleware/password-change.middleware');
const { validateUuidParam } = require('../../middleware/validate.middleware');
const { recordAudit } = require('../../utils/audit');
const { parse } = require('../../utils/parse');

const router = express.Router();

router.param('patientId', validateUuidParam);
router.use(authenticate);
router.use(requirePasswordChangeCompleted);

const whole = (min, max) => z.coerce.number().int().min(min).max(max);

const vitalSchema = z.object({
    pulse: whole(20, 250).optional(),
    systolic: whole(50, 300).optional(),
    diastolic: whole(30, 200).optional(),
    spo2: whole(50, 100).optional(),
    temperatureC: z.coerce.number().min(30).max(45).optional().transform(value => (value === undefined ? undefined : Math.round(value * 10) / 10)),
    respiratoryRate: whole(4, 70).optional(),
    note: z.string().trim().max(500).optional(),
    admissionId: z.string().uuid().optional()
}).strict().superRefine((data, context) => {
    const measured = ['pulse', 'systolic', 'diastolic', 'spo2', 'temperatureC', 'respiratoryRate'].some(key => data[key] !== undefined);

    if (!measured) context.addIssue({ code: 'custom', message: 'Enter at least one measurement.' });
    if ((data.systolic === undefined) !== (data.diastolic === undefined)) context.addIssue({ code: 'custom', path: ['diastolic'], message: 'Enter both blood pressure values.' });
    if (data.systolic !== undefined && data.diastolic !== undefined && data.systolic <= data.diastolic) context.addIssue({ code: 'custom', path: ['systolic'], message: 'Systolic pressure must be higher than diastolic.' });
});

const historySchema = z.object({
    type: z.enum(['CONDITION', 'SURGERY', 'ALLERGY', 'FAMILY_HISTORY', 'MEDICATION', 'VACCINATION', 'OTHER']),
    title: z.string().trim().min(1, 'A title is required').max(150),
    description: z.string().trim().max(1000).optional(),
    onsetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD').refine(value => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`) <= new Date(), 'The date cannot be in the future').optional()
}).strict();

// Audit entries record the action and the patient, never the clinical values.
function audit(req, action, patientId, summary) {
    return recordAudit({ req, action, entityType: 'Patient', entityId: patientId, summary });
}

router.get('/patients/:patientId/vitals', requirePermission('reports:read'), async (req, res) => {
    const { limit } = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }), req.query);
    const data = await service.listVitals(req.user, req.params.patientId, { limit });

    audit(req, 'VITALS_VIEW', req.params.patientId, 'Vital signs viewed');
    res.json({ success: true, data });
});

router.post('/patients/:patientId/vitals', requirePermission('vitals:record'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(vitalSchema, req.body);
    const data = await service.addVital(req.user, req.params.patientId, body);

    audit(req, 'VITALS_RECORD', req.params.patientId, `Vital signs recorded${data.flags.length ? ` (${data.flags.length} flag${data.flags.length === 1 ? '' : 's'})` : ''}`);
    res.status(201).json({ success: true, message: 'Vital signs recorded.', data });
});

router.get('/patients/:patientId/history', requirePermission('reports:read'), async (req, res) => {
    const { type } = parse(z.object({ type: z.enum(['CONDITION', 'SURGERY', 'ALLERGY', 'FAMILY_HISTORY', 'MEDICATION', 'VACCINATION', 'OTHER']).optional() }), req.query);
    const data = await service.listHistory(req.user, req.params.patientId, { type });

    audit(req, 'HISTORY_VIEW', req.params.patientId, 'Medical history viewed');
    res.json({ success: true, data });
});

router.post('/patients/:patientId/history', requirePermission('medical_history:write'), preventReadOnlyWrites, async (req, res) => {
    const body = parse(historySchema, req.body);
    const data = await service.addHistory(req.user, req.params.patientId, body);

    audit(req, 'HISTORY_ADD', req.params.patientId, `Medical history entry added (${data.type})`);
    res.status(201).json({ success: true, message: 'History entry added.', data });
});

module.exports = router;
