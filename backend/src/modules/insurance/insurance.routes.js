const express = require('express');
const { z } = require('zod');

const service = require('./insurance.service');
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

const READ = requirePermission('insurance:read');
const MANAGE = [requirePermission('insurance:manage'), preventReadOnlyWrites];

const text = (max, label) => z.string().trim().min(1, `${label} is required`).max(max);
const optionalText = max => z.string().trim().max(max).optional().nullable().transform(value => value || null);
const optionalId = z.string().uuid().optional().nullable().or(z.literal('').transform(() => null));
const optionalDate = z.coerce.date().optional().nullable().or(z.literal('').transform(() => null));
const optionalMoney = money.optional().nullable().or(z.literal('').transform(() => null));

function audit(req, action, entityType, entityId, summary) {
    return recordAudit({ req, action, entityType, entityId, summary });
}

router.get('/summary', READ, async (req, res) => {
    res.json({ success: true, data: await service.summary() });
});

// ---- Providers ---------------------------------------------------------------------------------

router.get('/providers', READ, async (req, res) => {
    const query = parse(z.object({
        search: z.string().trim().max(100).optional(),
        includeInactive: z.enum(['true', 'false']).optional().transform(value => value === 'true')
    }), req.query);

    res.json({ success: true, data: await service.listProviders(query) });
});

const providerSchema = z.object({
    name: text(120, 'Company name'),
    code: z.string().trim().max(30).optional().nullable().transform(value => (value ? value.toUpperCase() : null)),
    phone: optionalText(30),
    email: z.string().trim().email('Enter a valid email').max(150).optional().nullable().or(z.literal('').transform(() => null)),
    address: optionalText(300),
    supportContact: optionalText(150)
});

router.post('/providers', ...MANAGE, async (req, res) => {
    const provider = await service.createProvider(parse(providerSchema, req.body));

    audit(req, 'INSURANCE_PROVIDER_CREATE', 'InsuranceProvider', provider.id, 'Insurance provider registered');
    res.status(201).json({ success: true, message: 'Insurance provider registered.', data: provider });
});

router.patch('/providers/:id', ...MANAGE, async (req, res) => {
    const data = parse(providerSchema.partial().extend({ isActive: z.boolean().optional() }), req.body);
    const provider = await service.updateProvider(req.params.id, data);

    audit(req, 'INSURANCE_PROVIDER_UPDATE', 'InsuranceProvider', provider.id, 'Insurance provider updated');
    res.json({ success: true, message: 'Insurance provider updated.', data: provider });
});

// ---- Policies ----------------------------------------------------------------------------------

router.get('/policies', READ, async (req, res) => {
    const query = parse(paging.extend({
        patientId: z.string().uuid().optional(),
        providerId: z.string().uuid().optional(),
        status: z.enum(['ACTIVE', 'EXPIRED', 'CANCELLED', 'SUSPENDED']).optional(),
        search: z.string().trim().max(100).optional()
    }), req.query);

    const { data, total } = await service.listPolicies(query);

    audit(req, 'INSURANCE_POLICY_LIST', 'PatientInsurance', null, 'Policies listed');
    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

const policySchema = z.object({
    patientId: z.string().uuid({ message: 'Select a patient' }),
    providerId: z.string().uuid({ message: 'Select an insurance provider' }),
    policyNumber: text(60, 'Policy number'),
    memberId: optionalText(60),
    planName: optionalText(100),
    policyholderName: text(120, 'Policyholder name'),
    relationship: z.enum(['SELF', 'SPOUSE', 'CHILD', 'PARENT', 'OTHER']),
    validFrom: optionalDate,
    validTo: optionalDate,
    sumInsured: optionalMoney,
    coverageAmount: optionalMoney,
    isPrimary: z.boolean().default(true)
});

router.post('/policies', ...MANAGE, async (req, res) => {
    const policy = await service.createPolicy(parse(policySchema, req.body));

    audit(req, 'INSURANCE_POLICY_CREATE', 'PatientInsurance', policy.id, 'Patient policy registered');
    res.status(201).json({ success: true, message: 'Policy registered.', data: policy });
});

router.get('/policies/:id', READ, async (req, res) => {
    res.json({ success: true, data: await service.getPolicy(req.params.id) });
});

router.patch('/policies/:id', ...MANAGE, async (req, res) => {
    const data = parse(policySchema.omit({ patientId: true, providerId: true }).partial().extend({
        status: z.enum(['ACTIVE', 'EXPIRED', 'CANCELLED', 'SUSPENDED']).optional(),
        isActive: z.boolean().optional()
    }), req.body);

    const policy = await service.updatePolicy(req.params.id, data);

    audit(req, 'INSURANCE_POLICY_UPDATE', 'PatientInsurance', policy.id, 'Policy updated');
    res.json({ success: true, message: 'Policy updated.', data: policy });
});

router.post('/policies/:id/verifications', ...MANAGE, async (req, res) => {
    const data = parse(z.object({
        isPolicyValid: z.boolean(),
        coverageAvailable: z.boolean(),
        isEligible: z.boolean(),
        notes: optionalText(1000)
    }), req.body);

    const result = await service.addVerification(req.params.id, req.user, data);

    audit(req, 'INSURANCE_VERIFICATION', 'PatientInsurance', req.params.id, 'Eligibility recorded by staff');
    res.status(201).json({ success: true, message: 'Verification recorded.', data: result });
});

// ---- Pre-authorizations ---------------------------------------------------------------------------

router.get('/preauths', READ, async (req, res) => {
    const query = parse(paging.extend({
        status: z.enum(['DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'MORE_INFO_REQUIRED']).optional(),
        patientId: z.string().uuid().optional(),
        search: z.string().trim().max(100).optional()
    }), req.query);

    const { data, total } = await service.listPreAuths(query);

    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

router.get('/preauths/:id', READ, async (req, res) => {
    res.json({ success: true, data: await service.getPreAuth(req.params.id) });
});

router.post('/preauths', ...MANAGE, async (req, res) => {
    const data = parse(z.object({
        patientId: z.string().uuid({ message: 'Select a patient' }),
        patientInsuranceId: z.string().uuid({ message: 'Select a policy' }),
        admissionId: optionalId,
        requestedTreatment: text(500, 'Requested treatment'),
        estimatedCost: money.refine(value => value > 0, 'Enter the estimated cost'),
        requestedAmount: money.refine(value => value > 0, 'Enter the requested amount')
    }), req.body);

    const created = await service.createPreAuth(req.user, data);

    audit(req, 'PREAUTH_CREATE', 'PreAuthorization', created.id, 'Pre-authorization request created');
    res.status(201).json({ success: true, message: 'Pre-authorization request created.', data: created });
});

router.post('/preauths/:id/status', ...MANAGE, async (req, res) => {
    const data = parse(z.object({
        status: z.enum(['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'MORE_INFO_REQUIRED']),
        note: optionalText(1000),
        authorizationReference: optionalText(100),
        approvedAmount: optionalMoney
    }), req.body);

    const updated = await service.changePreAuthStatus(req.params.id, req.user, data);

    audit(req, 'PREAUTH_STATUS', 'PreAuthorization', updated.id, `Status set to ${data.status}`);
    res.json({ success: true, message: 'Pre-authorization updated.', data: updated });
});

// ---- Claims ------------------------------------------------------------------------------------------

router.get('/claims', READ, async (req, res) => {
    const query = parse(paging.extend({
        status: z.enum(['DRAFT', 'READY_FOR_SUBMISSION', 'SUBMITTED', 'UNDER_REVIEW', 'QUERY_RAISED', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'SETTLED']).optional(),
        patientId: z.string().uuid().optional(),
        providerId: z.string().uuid().optional(),
        search: z.string().trim().max(100).optional()
    }), req.query);

    const { data, total } = await service.listClaims(query);

    audit(req, 'INSURANCE_CLAIM_LIST', 'InsuranceClaim', null, 'Claims listed');
    res.json({ success: true, data, pagination: pageMeta(total, query) });
});

router.get('/claims/:id', READ, async (req, res) => {
    res.json({ success: true, data: await service.getClaim(req.params.id) });
});

router.post('/claims', ...MANAGE, async (req, res) => {
    const data = parse(z.object({
        patientInsuranceId: z.string().uuid({ message: 'Select a policy' }),
        invoiceId: z.string().uuid({ message: 'Select an invoice' }),
        admissionId: optionalId,
        preAuthorizationId: optionalId,
        claimedAmount: money.refine(value => value > 0, 'Enter the claimed amount'),
        notes: optionalText(1000)
    }), req.body);

    const claim = await service.createClaim(req.user, data);

    audit(req, 'INSURANCE_CLAIM_CREATE', 'InsuranceClaim', claim.id, 'Claim created');
    res.status(201).json({ success: true, message: 'Claim created.', data: claim });
});

router.post('/claims/:id/status', ...MANAGE, async (req, res) => {
    const data = parse(z.object({
        status: z.enum(['READY_FOR_SUBMISSION', 'SUBMITTED', 'UNDER_REVIEW', 'QUERY_RAISED', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED']),
        note: optionalText(1000),
        approvedAmount: optionalMoney,
        rejectionReason: optionalText(500)
    }), req.body);

    const claim = await service.changeClaimStatus(req.params.id, req.user, data);

    audit(req, 'INSURANCE_CLAIM_STATUS', 'InsuranceClaim', claim.id, `Status set to ${data.status}`);
    res.json({ success: true, message: 'Claim updated.', data: claim });
});

router.post('/claims/:id/settlements', ...MANAGE, async (req, res) => {
    const data = parse(z.object({
        amount: money.refine(value => value > 0, 'Enter the amount received'),
        transactionReference: text(100, 'Transaction reference'),
        receivedAt: optionalDate,
        paymentMode: optionalText(40),
        details: optionalText(500)
    }), req.body);

    const claim = await service.addSettlement(req.params.id, req.user, data);

    audit(req, 'INSURANCE_SETTLEMENT', 'InsuranceClaim', claim.id, `Insurance payment recorded (${data.transactionReference})`);
    res.status(201).json({ success: true, message: 'Insurance payment recorded.', data: claim });
});

module.exports = router;
