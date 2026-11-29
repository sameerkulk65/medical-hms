const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { patientScopeFilter } = require('../../utils/scope');

// Clinical record basics: vital signs and medical history (conditions, surgeries,
// allergies, family history, medications, vaccinations).
//
// Reading needs reports:read (clinical staff, not reception or billing). Writing
// needs vitals:record or medical_history:write. The scope of the permission the
// caller holds decides which patients they may touch: ALL, or ASSIGNED (a doctor's
// patients, a nurse's ward patients). A patient outside the scope looks missing.
// Entries are append-only: a correction is a new entry, never an edit or delete.

function grant(user, key) {
    return user.permissions.find(item => item.key === key) || null;
}

async function ensurePatient(user, key, patientId) {
    const held = grant(user, key);

    if (!held) throw new HttpError(403, 'You do not have permission to do this.');

    const where = held.scope === 'ALL'
        ? { id: patientId, archivedAt: null }
        : held.scope === 'ASSIGNED'
            ? { id: patientId, archivedAt: null, ...patientScopeFilter(user, 'ASSIGNED') }
            : null;

    const patient = where ? await prisma.patient.findFirst({ where, select: { id: true } }) : null;

    if (!patient) throw new HttpError(404, 'Patient not found.');

    return patient;
}

// Screening flags from fixed thresholds. They are prompts for a clinician, not diagnoses.
function flagsFor({ pulse, systolic, diastolic, spo2, temperatureC, respiratoryRate }) {
    const flags = [];

    if (temperatureC !== undefined && temperatureC !== null) {
        if (temperatureC >= 38) flags.push('FEVER');
        if (temperatureC <= 35) flags.push('LOW_TEMPERATURE');
    }

    if (spo2 !== undefined && spo2 !== null && spo2 < 92) flags.push('LOW_OXYGEN');

    if (pulse !== undefined && pulse !== null) {
        if (pulse > 100) flags.push('HIGH_PULSE');
        if (pulse < 50) flags.push('LOW_PULSE');
    }

    if (systolic !== undefined && systolic !== null) {
        if (systolic >= 180 || diastolic >= 120) flags.push('HYPERTENSIVE_CRISIS');
        else if (systolic >= 140 || diastolic >= 90) flags.push('HIGH_BLOOD_PRESSURE');

        if (systolic < 90) flags.push('LOW_BLOOD_PRESSURE');
    }

    if (respiratoryRate !== undefined && respiratoryRate !== null) {
        if (respiratoryRate > 24) flags.push('HIGH_RESPIRATORY_RATE');
        if (respiratoryRate < 10) flags.push('LOW_RESPIRATORY_RATE');
    }

    return flags;
}

const vitalSelect = {
    id: true, recordedAt: true, pulse: true, systolic: true, diastolic: true, spo2: true,
    temperatureC: true, respiratoryRate: true, flags: true, note: true, admissionId: true,
    recordedBy: { select: { displayName: true } }
};

function presentVital(row) {
    return {
        id: row.id,
        recordedAt: row.recordedAt,
        pulse: row.pulse,
        systolic: row.systolic,
        diastolic: row.diastolic,
        spo2: row.spo2,
        temperatureC: row.temperatureC === null || row.temperatureC === undefined ? null : Number(row.temperatureC),
        respiratoryRate: row.respiratoryRate,
        flags: row.flags || [],
        note: row.note,
        admissionId: row.admissionId,
        recordedBy: row.recordedBy ? row.recordedBy.displayName : null
    };
}

async function listVitals(user, patientId, { limit }) {
    await ensurePatient(user, 'reports:read', patientId);

    const rows = await prisma.vitalSign.findMany({
        where: { patientId },
        select: vitalSelect,
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        take: limit
    });

    return rows.map(presentVital);
}

async function addVital(user, patientId, data) {
    await ensurePatient(user, 'vitals:record', patientId);

    // A linked admission must be this patient's own and still open.
    if (data.admissionId) {
        const admission = await prisma.admission.findFirst({
            where: { id: data.admissionId, patientId, status: { in: ['ADMITTED', 'UNDER_TREATMENT'] } },
            select: { id: true }
        });

        if (!admission) throw new HttpError(400, 'That admission is not an open admission of this patient.');
    }

    const row = await prisma.vitalSign.create({
        data: {
            patientId,
            admissionId: data.admissionId || null,
            pulse: data.pulse ?? null,
            systolic: data.systolic ?? null,
            diastolic: data.diastolic ?? null,
            spo2: data.spo2 ?? null,
            temperatureC: data.temperatureC ?? null,
            respiratoryRate: data.respiratoryRate ?? null,
            flags: flagsFor(data),
            note: data.note || null,
            recordedById: user.id
        },
        select: vitalSelect
    });

    return presentVital(row);
}

const historySelect = {
    id: true, type: true, title: true, description: true, onsetDate: true, createdAt: true,
    recordedBy: { select: { displayName: true } }
};

function presentHistory(row) {
    return {
        id: row.id,
        type: row.type,
        title: row.title,
        description: row.description,
        onsetDate: row.onsetDate,
        recordedAt: row.createdAt,
        recordedBy: row.recordedBy ? row.recordedBy.displayName : null
    };
}

async function listHistory(user, patientId, { type }) {
    await ensurePatient(user, 'reports:read', patientId);

    const rows = await prisma.medicalHistoryEntry.findMany({
        where: { patientId, ...(type ? { type } : {}) },
        select: historySelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 200
    });

    return rows.map(presentHistory);
}

async function addHistory(user, patientId, data) {
    await ensurePatient(user, 'medical_history:write', patientId);

    const row = await prisma.medicalHistoryEntry.create({
        data: {
            patientId,
            type: data.type,
            title: data.title,
            description: data.description || null,
            onsetDate: data.onsetDate ? new Date(`${data.onsetDate}T00:00:00.000Z`) : null,
            recordedById: user.id
        },
        select: historySelect
    });

    return presentHistory(row);
}

module.exports = { flagsFor, listVitals, addVital, listHistory, addHistory };
