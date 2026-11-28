const prisma = require('../../config/database');
const billing = require('../billing/billing.service');
const { HttpError } = require('../../utils/http-error');
const { newNumber } = require('../../utils/numbers');
const { toCents, fromCents } = require('../../utils/parse');

// This is an internal workflow. Nothing here contacts an insurer: staff record
// what the insurer told them, and the system keeps the numbers consistent.

const TX_OPTIONS = { timeout: 20000, maxWait: 10000 };
const COUNTS_AGAINST_COVERAGE = ['APPROVED', 'PARTIALLY_APPROVED', 'SETTLED'];
const DECIDED_CLAIM = ['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'];

const CLAIM_FLOW = {
    DRAFT: ['READY_FOR_SUBMISSION'],
    READY_FOR_SUBMISSION: ['SUBMITTED'],
    SUBMITTED: ['UNDER_REVIEW', 'QUERY_RAISED', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'],
    UNDER_REVIEW: ['QUERY_RAISED', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'],
    QUERY_RAISED: ['SUBMITTED', 'UNDER_REVIEW'],
    APPROVED: [],
    PARTIALLY_APPROVED: [],
    REJECTED: [],
    SETTLED: []
};

const PREAUTH_FLOW = {
    DRAFT: ['SUBMITTED'],
    SUBMITTED: ['UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'MORE_INFO_REQUIRED'],
    UNDER_REVIEW: ['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'MORE_INFO_REQUIRED'],
    MORE_INFO_REQUIRED: ['SUBMITTED'],
    APPROVED: [],
    PARTIALLY_APPROVED: [],
    REJECTED: []
};

const patientBrief = { select: { id: true, uhid: true, firstName: true, lastName: true } };
const num = value => (value === null || value === undefined ? null : Number(value));

function startOfToday() {
    const now = new Date();

    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function effectiveStatus(policy) {
    if (policy.status !== 'ACTIVE') return policy.status;
    if (!policy.isActive) return 'CANCELLED';
    if (policy.validTo && policy.validTo < startOfToday()) return 'EXPIRED';
    if (policy.validFrom && policy.validFrom > startOfToday()) return 'SUSPENDED';

    return 'ACTIVE';
}

// Coverage still available on a policy: the limit (or sum insured) minus every
// amount already approved on its claims.
async function approvedTotals(policyIds, client = prisma, excludeClaimId = null) {
    if (policyIds.length === 0) return {};

    const rows = await client.insuranceClaim.groupBy({
        by: ['patientInsuranceId'],
        where: { patientInsuranceId: { in: policyIds }, status: { in: COUNTS_AGAINST_COVERAGE }, ...(excludeClaimId ? { id: { not: excludeClaimId } } : {}) },
        _sum: { approvedAmount: true }
    });

    return Object.fromEntries(rows.map(row => [row.patientInsuranceId, toCents(row._sum.approvedAmount || 0)]));
}

function presentPolicy(policy, usedCents = 0) {
    const limit = policy.coverageLimit !== null ? toCents(policy.coverageLimit) : policy.sumInsured !== null ? toCents(policy.sumInsured) : null;

    return {
        id: policy.id,
        patient: policy.patient,
        provider: policy.provider ? { id: policy.provider.id, name: policy.provider.name, code: policy.provider.code } : null,
        policyNumber: policy.policyNumber,
        memberId: policy.memberId,
        planName: policy.planName,
        policyholderName: policy.policyholderName,
        relationship: policy.relationship,
        validFrom: policy.validFrom,
        validTo: policy.validTo,
        sumInsured: num(policy.sumInsured),
        coverageAmount: num(policy.coverageLimit),
        approvedToDate: fromCents(usedCents),
        remainingCoverage: limit === null ? null : fromCents(Math.max(0, limit - usedCents)),
        isPrimary: policy.isPrimary,
        isActive: policy.isActive,
        status: effectiveStatus(policy),
        storedStatus: policy.status
    };
}

// ---- Providers -----------------------------------------------------------------------------------

async function listProviders({ search, includeInactive }) {
    return prisma.insuranceProvider.findMany({
        where: {
            ...(includeInactive ? {} : { isActive: true }),
            ...(search ? { OR: [{ name: { contains: search, mode: 'insensitive' } }, { code: { contains: search, mode: 'insensitive' } }] } : {})
        },
        orderBy: { name: 'asc' },
        include: { _count: { select: { policies: true } } }
    });
}

function createProvider(data) {
    return prisma.insuranceProvider.create({ data });
}

async function updateProvider(id, data) {
    if (!(await prisma.insuranceProvider.findUnique({ where: { id }, select: { id: true } }))) throw new HttpError(404, 'Provider not found.');

    return prisma.insuranceProvider.update({ where: { id }, data });
}

// ---- Policies --------------------------------------------------------------------------------------

const policyInclude = { patient: patientBrief, provider: true };

async function listPolicies({ patientId, providerId, status, search, page, limit }) {
    const where = {
        ...(patientId ? { patientId } : {}),
        ...(providerId ? { providerId } : {}),
        ...(search
            ? {
                OR: [
                    { policyNumber: { contains: search, mode: 'insensitive' } },
                    { memberId: { contains: search, mode: 'insensitive' } },
                    { patient: { firstName: { contains: search, mode: 'insensitive' } } },
                    { patient: { lastName: { contains: search, mode: 'insensitive' } } },
                    { patient: { uhid: { contains: search, mode: 'insensitive' } } }
                ]
            }
            : {})
    };

    // Status is derived (dates matter), so it is filtered after loading one page worth of candidates.
    const rows = await prisma.patientInsurance.findMany({ where, include: policyInclude, orderBy: { createdAt: 'desc' }, take: 1000 });
    const used = await approvedTotals(rows.map(row => row.id));
    let items = rows.map(row => presentPolicy(row, used[row.id] || 0));

    if (status) items = items.filter(item => item.status === status);

    return { data: items.slice((page - 1) * limit, page * limit), total: items.length };
}

async function getPolicy(id) {
    const policy = await prisma.patientInsurance.findUnique({
        where: { id },
        include: {
            ...policyInclude,
            verifications: { orderBy: { verifiedAt: 'desc' }, take: 10, include: { verifiedBy: { select: { displayName: true } } } },
            preAuthorizations: { orderBy: { createdAt: 'desc' }, take: 10 },
            claims: { orderBy: { createdAt: 'desc' }, take: 10, include: { invoice: { select: { invoiceNumber: true, total: true } } } },
            documents: { where: { document: { status: 'AVAILABLE' } }, include: { document: { select: { id: true, fileName: true, category: true, createdAt: true } } } }
        }
    });

    if (!policy) throw new HttpError(404, 'Policy not found.');

    const used = await approvedTotals([id]);

    return {
        ...presentPolicy(policy, used[id] || 0),
        verifications: policy.verifications.map(item => ({
            id: item.id, isPolicyValid: item.isPolicyValid, coverageAvailable: item.coverageAvailable, isEligible: item.isEligible,
            notes: item.notes, verifiedAt: item.verifiedAt, verifiedBy: item.verifiedBy ? item.verifiedBy.displayName : null
        })),
        preAuthorizations: policy.preAuthorizations.map(item => ({
            id: item.id, preAuthNumber: item.preAuthNumber, status: item.status, requestedAmount: num(item.requestedAmount), approvedAmount: num(item.approvedAmount)
        })),
        claims: policy.claims.map(item => ({
            id: item.id, claimNumber: item.claimNumber, status: item.status, claimedAmount: num(item.claimedAmount), approvedAmount: num(item.approvedAmount), invoiceNumber: item.invoice.invoiceNumber
        })),
        documents: policy.documents.map(item => ({ id: item.document.id, title: item.title, fileName: item.document.fileName, category: item.document.category, uploadedAt: item.document.createdAt }))
    };
}

function checkPolicyNumbers(data) {
    if (data.validFrom && data.validTo && data.validTo < data.validFrom) throw new HttpError(400, 'The policy expiry date cannot be before its start date.');
    if (data.sumInsured != null && data.coverageAmount != null && data.coverageAmount > data.sumInsured) {
        throw new HttpError(400, 'The coverage amount cannot be more than the sum insured.');
    }
}

async function createPolicy(data) {
    checkPolicyNumbers(data);

    const [patient, provider] = await Promise.all([
        prisma.patient.findUnique({ where: { id: data.patientId }, select: { id: true, archivedAt: true } }),
        prisma.insuranceProvider.findUnique({ where: { id: data.providerId }, select: { id: true, isActive: true } })
    ]);

    if (!patient || patient.archivedAt) throw new HttpError(404, 'Patient not found.');
    if (!provider || !provider.isActive) throw new HttpError(400, 'The selected insurance provider is not available.');

    const created = await prisma.patientInsurance.create({
        data: {
            patientId: data.patientId,
            providerId: data.providerId,
            policyNumber: data.policyNumber,
            memberId: data.memberId,
            planName: data.planName,
            policyholderName: data.policyholderName,
            relationship: data.relationship,
            validFrom: data.validFrom,
            validTo: data.validTo,
            sumInsured: data.sumInsured,
            coverageLimit: data.coverageAmount,
            isPrimary: data.isPrimary
        }
    });

    return getPolicy(created.id);
}

async function updatePolicy(id, data) {
    const existing = await prisma.patientInsurance.findUnique({ where: { id } });

    if (!existing) throw new HttpError(404, 'Policy not found.');

    const merged = {
        validFrom: data.validFrom !== undefined ? data.validFrom : existing.validFrom,
        validTo: data.validTo !== undefined ? data.validTo : existing.validTo,
        sumInsured: data.sumInsured !== undefined ? data.sumInsured : num(existing.sumInsured),
        coverageAmount: data.coverageAmount !== undefined ? data.coverageAmount : num(existing.coverageLimit)
    };

    checkPolicyNumbers(merged);

    const { coverageAmount, ...rest } = data;

    await prisma.patientInsurance.update({ where: { id }, data: { ...rest, ...(coverageAmount !== undefined ? { coverageLimit: coverageAmount } : {}) } });

    return getPolicy(id);
}

// A staff member's record of checking the policy (phone call, portal, letter). Not a live check.
async function addVerification(policyId, user, data) {
    const policy = await prisma.patientInsurance.findUnique({ where: { id: policyId } });

    if (!policy) throw new HttpError(404, 'Policy not found.');

    const created = await prisma.insuranceVerification.create({
        data: { patientInsuranceId: policyId, isPolicyValid: data.isPolicyValid, coverageAvailable: data.coverageAvailable, isEligible: data.isEligible, notes: data.notes, verifiedById: user.id }
    });

    const used = await approvedTotals([policyId]);
    const view = presentPolicy({ ...policy, patient: null, provider: null }, used[policyId] || 0);

    return {
        id: created.id,
        verifiedAt: created.verifiedAt,
        // What this system can see from its own records, shown beside the staff entry for comparison.
        systemCheck: { policyStatus: view.status, remainingCoverage: view.remainingCoverage, expiresOn: policy.validTo },
        note: 'Recorded by staff. This is not a live check with the insurer.'
    };
}

// ---- Pre-authorizations ------------------------------------------------------------------------------

const preAuthInclude = {
    patient: patientBrief,
    patientInsurance: { include: { provider: { select: { id: true, name: true } } } },
    admission: { select: { id: true, admissionNumber: true } }
};

function presentPreAuth(row) {
    return {
        id: row.id,
        preAuthNumber: row.preAuthNumber,
        status: row.status,
        patient: row.patient,
        policyId: row.patientInsuranceId,
        policyNumber: row.patientInsurance.policyNumber,
        provider: row.patientInsurance.provider,
        admission: row.admission,
        requestedTreatment: row.requestedTreatment,
        estimatedCost: num(row.estimatedCost),
        requestedAmount: num(row.requestedAmount),
        approvedAmount: num(row.approvedAmount),
        authorizationReference: row.authorizationReference,
        requestedAt: row.requestedAt,
        decidedAt: row.decidedAt,
        decisionNotes: row.decisionNotes,
        nextStatuses: PREAUTH_FLOW[row.status] || []
    };
}

async function listPreAuths({ status, patientId, search, page, limit }) {
    const where = {
        ...(status ? { status } : {}),
        ...(patientId ? { patientId } : {}),
        ...(search
            ? {
                OR: [
                    { preAuthNumber: { contains: search, mode: 'insensitive' } },
                    { authorizationReference: { contains: search, mode: 'insensitive' } },
                    { patient: { firstName: { contains: search, mode: 'insensitive' } } },
                    { patient: { lastName: { contains: search, mode: 'insensitive' } } }
                ]
            }
            : {})
    };

    const [total, rows] = await Promise.all([
        prisma.preAuthorization.count({ where }),
        prisma.preAuthorization.findMany({ where, include: preAuthInclude, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit })
    ]);

    return { data: rows.map(presentPreAuth), total };
}

async function getPreAuth(id) {
    const row = await prisma.preAuthorization.findUnique({
        where: { id },
        include: {
            ...preAuthInclude,
            events: { orderBy: { createdAt: 'desc' }, include: { by: { select: { displayName: true } } } },
            documents: { where: { document: { status: 'AVAILABLE' } }, include: { document: { select: { id: true, fileName: true, category: true, createdAt: true } } } }
        }
    });

    if (!row) throw new HttpError(404, 'Pre-authorization not found.');

    return {
        ...presentPreAuth(row),
        events: row.events.map(item => ({ id: item.id, status: item.status, note: item.note, at: item.createdAt, by: item.by ? item.by.displayName : null })),
        documents: row.documents.map(item => ({ id: item.document.id, title: item.title, fileName: item.document.fileName, category: item.document.category, uploadedAt: item.document.createdAt }))
    };
}

// options (seed scripts only): preAuthNumber.
async function createPreAuth(user, data, options = {}) {
    const policy = await prisma.patientInsurance.findFirst({ where: { id: data.patientInsuranceId, patientId: data.patientId } });

    if (!policy) throw new HttpError(400, 'That policy does not belong to this patient.');
    if (effectiveStatus(policy) !== 'ACTIVE') throw new HttpError(409, `This policy is ${effectiveStatus(policy).toLowerCase()} and cannot be used for a new request.`);
    if (data.requestedAmount > data.estimatedCost) throw new HttpError(400, 'The requested amount cannot be more than the estimated treatment cost.');

    if (data.admissionId && !(await prisma.admission.findFirst({ where: { id: data.admissionId, patientId: data.patientId }, select: { id: true } }))) {
        throw new HttpError(400, 'That admission does not belong to this patient.');
    }

    const created = await prisma.preAuthorization.create({
        data: {
            preAuthNumber: options.preAuthNumber || newNumber('PA'),
            patientId: data.patientId,
            patientInsuranceId: data.patientInsuranceId,
            admissionId: data.admissionId || null,
            requestedTreatment: data.requestedTreatment,
            estimatedCost: data.estimatedCost,
            requestedAmount: data.requestedAmount,
            createdById: user.id,
            events: { create: { status: 'DRAFT', note: 'Request created', byId: user.id } }
        }
    });

    return getPreAuth(created.id);
}

async function changePreAuthStatus(id, user, { status, note, authorizationReference, approvedAmount }) {
    const row = await prisma.preAuthorization.findUnique({ where: { id } });

    if (!row) throw new HttpError(404, 'Pre-authorization not found.');

    if (!(PREAUTH_FLOW[row.status] || []).includes(status)) {
        throw new HttpError(409, `A request that is ${row.status.replace(/_/g, ' ').toLowerCase()} cannot move to ${status.replace(/_/g, ' ').toLowerCase()}.`);
    }

    const data = { status, ...(note ? { decisionNotes: note } : {}) };
    const requested = toCents(row.requestedAmount);

    if (['APPROVED', 'PARTIALLY_APPROVED'].includes(status)) {
        const approved = approvedAmount == null ? (status === 'APPROVED' ? num(row.requestedAmount) : null) : approvedAmount;

        if (!authorizationReference) throw new HttpError(400, 'Enter the authorization reference number given by the insurer.');
        if (approved == null || approved <= 0) throw new HttpError(400, 'Enter the approved amount.');
        if (toCents(approved) > requested) throw new HttpError(400, 'The approved amount cannot be more than the requested amount.');
        if (status === 'APPROVED' && toCents(approved) !== requested) throw new HttpError(400, 'A full approval must equal the requested amount. Use "Partially approved" for a lower amount.');
        if (status === 'PARTIALLY_APPROVED' && toCents(approved) >= requested) throw new HttpError(400, 'A partial approval must be less than the requested amount.');

        Object.assign(data, { approvedAmount: approved, authorizationReference, decidedAt: new Date() });
    } else if (status === 'REJECTED') {
        if (!note) throw new HttpError(400, 'Give the reason for the rejection.');

        Object.assign(data, { decidedAt: new Date() });
    } else if (authorizationReference) {
        data.authorizationReference = authorizationReference;
    }

    // The status must still be the one we checked (guards against two people updating at once).
    const changed = await prisma.preAuthorization.updateMany({ where: { id, status: row.status }, data });

    if (changed.count === 0) throw new HttpError(409, 'This request was changed by someone else. Reload and try again.');

    await prisma.preAuthEvent.create({ data: { preAuthId: id, status, note: note || null, byId: user.id } });

    return getPreAuth(id);
}

// ---- Claims -------------------------------------------------------------------------------------------------

const claimInclude = {
    patientInsurance: { include: { provider: { select: { id: true, name: true } }, patient: patientBrief } },
    invoice: { select: { id: true, invoiceNumber: true, total: true, amountPaid: true, status: true } },
    admission: { select: { id: true, admissionNumber: true, admittedAt: true, dischargedAt: true, dischargeSummary: { select: { id: true, createdAt: true } } } },
    preAuthorization: { select: { id: true, preAuthNumber: true, authorizationReference: true, status: true } }
};

function presentClaim(row) {
    const total = toCents(row.invoice.total);
    const claimed = toCents(row.claimedAmount);
    const approved = row.approvedAmount === null ? null : toCents(row.approvedAmount);
    const received = toCents(row.amountReceived);
    const decided = DECIDED_CLAIM.includes(row.status) || row.status === 'SETTLED';
    const payable = decided ? total - (approved || 0) : total - claimed;

    return {
        id: row.id,
        claimNumber: row.claimNumber,
        status: row.status,
        patient: row.patientInsurance.patient,
        provider: row.patientInsurance.provider,
        policyId: row.patientInsuranceId,
        policyNumber: row.patientInsurance.policyNumber,
        admission: row.admission ? { id: row.admission.id, admissionNumber: row.admission.admissionNumber, admittedAt: row.admission.admittedAt } : null,
        discharge: row.admission && row.admission.dischargeSummary ? { id: row.admission.dischargeSummary.id, dischargedAt: row.admission.dischargedAt } : null,
        invoice: { id: row.invoice.id, invoiceNumber: row.invoice.invoiceNumber, total: num(row.invoice.total), amountPaid: num(row.invoice.amountPaid), status: row.invoice.status },
        preAuthorization: row.preAuthorization,
        totalBill: fromCents(total),
        claimedAmount: fromCents(claimed),
        approvedAmount: approved === null ? null : fromCents(approved),
        rejectedAmount: row.status === 'REJECTED' ? fromCents(claimed) : approved === null ? null : fromCents(claimed - approved),
        patientPayable: fromCents(Math.max(0, payable)),
        patientPayableIsProvisional: !decided,
        amountReceived: fromCents(received),
        amountPending: approved === null || row.status === 'REJECTED' ? 0 : fromCents(Math.max(0, approved - received)),
        submittedAt: row.submittedAt,
        decidedAt: row.decidedAt,
        settledAt: row.settledAt,
        rejectionReason: row.rejectionReason,
        settlementReference: row.settlementReference,
        notes: row.notes,
        createdAt: row.createdAt,
        nextStatuses: CLAIM_FLOW[row.status] || []
    };
}

async function listClaims({ status, patientId, providerId, search, page, limit }) {
    const where = {
        ...(status ? { status } : {}),
        ...(patientId || providerId ? { patientInsurance: { ...(patientId ? { patientId } : {}), ...(providerId ? { providerId } : {}) } } : {}),
        ...(search
            ? {
                OR: [
                    { claimNumber: { contains: search, mode: 'insensitive' } },
                    { patientInsurance: { policyNumber: { contains: search, mode: 'insensitive' } } },
                    { patientInsurance: { patient: { firstName: { contains: search, mode: 'insensitive' } } } },
                    { patientInsurance: { patient: { lastName: { contains: search, mode: 'insensitive' } } } },
                    { invoice: { invoiceNumber: { contains: search, mode: 'insensitive' } } }
                ]
            }
            : {})
    };

    const [total, rows] = await Promise.all([
        prisma.insuranceClaim.count({ where }),
        prisma.insuranceClaim.findMany({ where, include: claimInclude, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit })
    ]);

    return { data: rows.map(presentClaim), total };
}

async function getClaim(id) {
    const row = await prisma.insuranceClaim.findUnique({
        where: { id },
        include: {
            ...claimInclude,
            events: { orderBy: { createdAt: 'desc' }, include: { by: { select: { displayName: true } } } },
            settlements: { orderBy: { receivedAt: 'desc' }, include: { recordedBy: { select: { displayName: true } } } },
            documents: { where: { document: { status: 'AVAILABLE' } }, include: { document: { select: { id: true, fileName: true, category: true, sizeBytes: true, createdAt: true } } } }
        }
    });

    if (!row) throw new HttpError(404, 'Claim not found.');

    return {
        ...presentClaim(row),
        events: row.events.map(item => ({ id: item.id, status: item.status, note: item.note, at: item.createdAt, by: item.by ? item.by.displayName : null })),
        settlements: row.settlements.map(item => ({
            id: item.id, amount: num(item.amount), receivedAt: item.receivedAt, transactionReference: item.transactionReference,
            paymentMode: item.paymentMode, details: item.details, recordedBy: item.recordedBy ? item.recordedBy.displayName : null
        })),
        documents: row.documents.map(item => ({ id: item.document.id, title: item.title, fileName: item.document.fileName, category: item.document.category, sizeBytes: item.document.sizeBytes, uploadedAt: item.document.createdAt }))
    };
}

// options (seed scripts only): claimNumber.
async function createClaim(user, data, options = {}) {
    const policy = await prisma.patientInsurance.findUnique({ where: { id: data.patientInsuranceId } });

    if (!policy) throw new HttpError(404, 'Policy not found.');
    if (effectiveStatus(policy) !== 'ACTIVE') throw new HttpError(409, `This policy is ${effectiveStatus(policy).toLowerCase()}; a new claim cannot be raised on it.`);

    const invoice = await prisma.invoice.findUnique({ where: { id: data.invoiceId } });

    if (!invoice) throw new HttpError(404, 'Invoice not found.');
    if (invoice.patientId !== policy.patientId) throw new HttpError(400, 'The invoice and the policy belong to different patients.');
    if (!['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status)) throw new HttpError(409, 'Claims can only be raised on an issued invoice that is not fully paid.');

    const claimed = toCents(data.claimedAmount);

    if (claimed <= 0) throw new HttpError(400, 'The claimed amount must be greater than zero.');

    const existing = await prisma.insuranceClaim.aggregate({
        where: { invoiceId: invoice.id, status: { not: 'REJECTED' } },
        _sum: { claimedAmount: true }
    });
    const room = toCents(invoice.total) - toCents(invoice.amountPaid) - toCents(existing._sum.claimedAmount || 0);

    if (claimed > room) {
        throw new HttpError(409, `The claim exceeds what is still unclaimed and unpaid on this invoice (${fromCents(Math.max(0, room)).toFixed(2)}).`);
    }

    if (data.admissionId && !(await prisma.admission.findFirst({ where: { id: data.admissionId, patientId: policy.patientId }, select: { id: true } }))) {
        throw new HttpError(400, 'That admission does not belong to this patient.');
    }

    if (data.preAuthorizationId && !(await prisma.preAuthorization.findFirst({ where: { id: data.preAuthorizationId, patientInsuranceId: policy.id }, select: { id: true } }))) {
        throw new HttpError(400, 'That pre-authorization belongs to a different policy.');
    }

    const created = await prisma.insuranceClaim.create({
        data: {
            claimNumber: options.claimNumber || newNumber('CLM'),
            patientInsuranceId: policy.id,
            invoiceId: invoice.id,
            admissionId: data.admissionId || null,
            preAuthorizationId: data.preAuthorizationId || null,
            claimedAmount: fromCents(claimed),
            notes: data.notes,
            createdById: user.id,
            events: { create: { status: 'DRAFT', note: 'Claim created', byId: user.id } }
        }
    });

    return getClaim(created.id);
}

async function changeClaimStatus(id, user, { status, note, approvedAmount, rejectionReason }) {
    await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT 1 FROM "insurance_claims" WHERE "id" = ${id}::uuid FOR UPDATE`;

        const claim = await tx.insuranceClaim.findUnique({ where: { id }, include: { patientInsurance: true } });

        if (!claim) throw new HttpError(404, 'Claim not found.');

        if (!(CLAIM_FLOW[claim.status] || []).includes(status)) {
            throw new HttpError(409, `A claim that is ${claim.status.replace(/_/g, ' ').toLowerCase()} cannot move to ${status.replace(/_/g, ' ').toLowerCase()}.`);
        }

        const data = { status };
        const claimed = toCents(claim.claimedAmount);

        if (status === 'SUBMITTED') {
            data.submittedAt = claim.submittedAt || new Date();
        } else if (status === 'APPROVED' || status === 'PARTIALLY_APPROVED') {
            const approved = approvedAmount == null ? (status === 'APPROVED' ? num(claim.claimedAmount) : null) : approvedAmount;

            if (approved == null || approved <= 0) throw new HttpError(400, 'Enter the approved amount.');
            if (toCents(approved) > claimed) throw new HttpError(400, 'The approved amount cannot be more than the claimed amount.');
            if (status === 'APPROVED' && toCents(approved) !== claimed) throw new HttpError(400, 'A full approval must equal the claimed amount. Use "Partially approved" for a lower amount.');
            if (status === 'PARTIALLY_APPROVED' && toCents(approved) >= claimed) throw new HttpError(400, 'A partial approval must be less than the claimed amount.');

            // Never approve more than the policy still covers.
            const policy = claim.patientInsurance;
            const limit = policy.coverageLimit !== null ? toCents(policy.coverageLimit) : policy.sumInsured !== null ? toCents(policy.sumInsured) : null;

            if (limit !== null) {
                const used = (await approvedTotals([policy.id], tx, id))[policy.id] || 0;

                if (toCents(approved) > limit - used) {
                    throw new HttpError(409, `The approved amount exceeds the remaining coverage of ${fromCents(Math.max(0, limit - used)).toFixed(2)}.`);
                }
            }

            Object.assign(data, { approvedAmount: approved, decidedAt: new Date(), rejectionReason: null });
        } else if (status === 'REJECTED') {
            if (!rejectionReason) throw new HttpError(400, 'Give the rejection reason.');

            Object.assign(data, { approvedAmount: null, rejectionReason, decidedAt: new Date() });
        }

        await tx.insuranceClaim.update({ where: { id }, data });
        await tx.insuranceClaimEvent.create({ data: { claimId: id, status, note: note || rejectionReason || null, byId: user.id } });
    }, TX_OPTIONS);

    return getClaim(id);
}

// Records money received from the insurer. The same amount is applied to the
// invoice as an INSURANCE payment inside one transaction, so the claim, the
// settlement and the invoice balance can never disagree.
async function addSettlement(id, user, { amount, transactionReference, receivedAt, paymentMode, details }) {
    await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT 1 FROM "insurance_claims" WHERE "id" = ${id}::uuid FOR UPDATE`;

        const claim = await tx.insuranceClaim.findUnique({ where: { id } });

        if (!claim) throw new HttpError(404, 'Claim not found.');
        if (!['APPROVED', 'PARTIALLY_APPROVED'].includes(claim.status)) {
            throw new HttpError(409, 'Money can only be recorded against an approved claim that is not fully settled.');
        }

        const cents = toCents(amount);
        const pending = toCents(claim.approvedAmount) - toCents(claim.amountReceived);

        if (cents <= 0) throw new HttpError(400, 'The amount must be greater than zero.');
        if (cents > pending) throw new HttpError(409, `The amount exceeds the pending insurance payment of ${fromCents(pending).toFixed(2)}.`);

        if (await tx.insuranceSettlement.findUnique({ where: { claimId_transactionReference: { claimId: id, transactionReference } }, select: { id: true } })) {
            throw new HttpError(409, 'This transaction reference has already been recorded for this claim.');
        }

        // Fails with 409 if the invoice cannot take this much (already paid, cancelled).
        const payment = await billing.applyPayment(
            tx,
            claim.invoiceId,
            { amount: fromCents(cents), method: 'INSURANCE', reference: `${claim.claimNumber} / ${transactionReference}` },
            user,
            receivedAt ? { paidAt: receivedAt } : {}
        );

        await tx.insuranceSettlement.create({
            data: { claimId: id, amount: fromCents(cents), receivedAt: receivedAt || new Date(), transactionReference, paymentMode: paymentMode || null, details: details || null, paymentId: payment.id, recordedById: user.id }
        });

        const receivedAfter = toCents(claim.amountReceived) + cents;
        const complete = receivedAfter === toCents(claim.approvedAmount);

        await tx.insuranceClaim.update({
            where: { id },
            data: {
                amountReceived: fromCents(receivedAfter),
                settlementReference: transactionReference,
                ...(complete ? { status: 'SETTLED', settledAt: receivedAt || new Date() } : {})
            }
        });

        await tx.insuranceClaimEvent.create({
            data: { claimId: id, status: complete ? 'SETTLED' : claim.status, note: `Received ${fromCents(cents).toFixed(2)} (${transactionReference})`, byId: user.id }
        });
    }, TX_OPTIONS);

    return getClaim(id);
}

// ---- Dashboard -----------------------------------------------------------------------------------------------------

async function summary() {
    const [policies, claimGroups, preauthGroups, pendingRows] = await Promise.all([
        prisma.patientInsurance.findMany({ select: { status: true, isActive: true, validFrom: true, validTo: true } }),
        prisma.insuranceClaim.groupBy({ by: ['status'], _count: { _all: true } }),
        prisma.preAuthorization.groupBy({ by: ['status'], _count: { _all: true } }),
        prisma.insuranceClaim.findMany({ where: { status: { in: ['APPROVED', 'PARTIALLY_APPROVED'] } }, select: { approvedAmount: true, amountReceived: true } })
    ]);

    const claims = Object.fromEntries(claimGroups.map(item => [item.status, item._count._all]));
    const preauths = Object.fromEntries(preauthGroups.map(item => [item.status, item._count._all]));
    const pendingCents = pendingRows.reduce((sum, row) => sum + toCents(row.approvedAmount || 0) - toCents(row.amountReceived || 0), 0);

    return {
        totalPolicies: policies.length,
        activePolicies: policies.filter(policy => effectiveStatus(policy) === 'ACTIVE').length,
        pendingPreAuthorizations: (preauths.SUBMITTED || 0) + (preauths.UNDER_REVIEW || 0) + (preauths.MORE_INFO_REQUIRED || 0),
        claimsSubmitted: claims.SUBMITTED || 0,
        claimsUnderReview: (claims.UNDER_REVIEW || 0) + (claims.QUERY_RAISED || 0),
        claimsApproved: (claims.APPROVED || 0) + (claims.PARTIALLY_APPROVED || 0),
        claimsRejected: claims.REJECTED || 0,
        claimsSettled: claims.SETTLED || 0,
        totalClaims: Object.values(claims).reduce((sum, value) => sum + value, 0),
        pendingInsurancePayments: fromCents(pendingCents)
    };
}

module.exports = {
    CLAIM_FLOW,
    PREAUTH_FLOW,
    effectiveStatus,
    listProviders,
    createProvider,
    updateProvider,
    listPolicies,
    getPolicy,
    createPolicy,
    updatePolicy,
    addVerification,
    listPreAuths,
    getPreAuth,
    createPreAuth,
    changePreAuthStatus,
    listClaims,
    getClaim,
    createClaim,
    changeClaimStatus,
    addSettlement,
    summary
};
