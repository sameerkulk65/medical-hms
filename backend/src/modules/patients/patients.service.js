const crypto = require('crypto');
const prisma = require('../../config/database');
const { dayRangeInTimeZone } = require('../../utils/time');
const { createAppointmentInTx, mapSlotConflict } = require('../appointments/appointments.service');

function cleanOptionalFields(data) {
    const cleaned = { ...data };

    for (const key of Object.keys(cleaned)) {
        if (cleaned[key] === '') {
            cleaned[key] = null;
        }
    }

    // The validator has already checked the format and range.
    if (cleaned.dateOfBirth) {
        cleaned.dateOfBirth = new Date(`${cleaned.dateOfBirth}T00:00:00.000Z`);
    }

    return cleaned;
}

function newUHID() {
    return `MRN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function isUhidCollision(error) {
    return Boolean(
        error &&
        error.code === 'P2002' &&
        String(error.meta?.target ?? '').includes('uhid')
    );
}

// Where clause for "an active patient the caller may access".
function accessibleWhere(scopeWhere, extra = {}) {
    return {
        archivedAt: null,
        ...extra,
        ...(scopeWhere && Object.keys(scopeWhere).length
            ? { AND: [scopeWhere] }
            : {})
    };
}

// Register a new patient (and optionally book an initial appointment in the same transaction).
async function createPatientWithAppointment(patientInput, appointmentInput, userId) {
    const patientData = cleanOptionalFields(patientInput);

    return mapSlotConflict(() => prisma.$transaction(async tx => {
        let patient = null;

        for (let attempt = 0; attempt < 5; attempt++) {
            try {
                patient = await tx.patient.create({
                    data: {
                        ...patientData,
                        uhid: newUHID(),
                        createdById: userId
                    }
                });
                break;
            } catch (error) {
                if (!isUhidCollision(error)) throw error;
            }
        }

        if (!patient) {
            throw new Error('Unable to generate a unique patient ID. Please try again.');
        }

        const appointment = await createAppointmentInTx(
            tx,
            { ...appointmentInput, patientId: patient.id },
            userId,
            { skipPatientCheck: true }
        );

        return { patient, appointment };
    }));
}

async function createPatient(data, userId) {
    const patientData = cleanOptionalFields(data);

    // The unique index is the source of truth; retry on the rare collision.
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            return await prisma.patient.create({
                data: {
                    ...patientData,
                    uhid: newUHID(),
                    createdById: userId
                }
            });
        } catch (error) {
            if (!isUhidCollision(error)) throw error;
        }
    }

    throw new Error('Unable to generate a unique patient ID. Please try again.');
}

const OPEN_ADMISSION = ['ADMITTED', 'UNDER_TREATMENT'];

// The list filters, each a real query:
//   ADMITTED   an open admission right now
//   OUTPATIENT registered as an outpatient with no open admission
//   RETURNING  at least one earlier completed visit: a completed appointment or a finished (discharged) stay that
//              ended before today. Cancelled, rescheduled and no-show appointments never count. A patient can be
//              returning and admitted at the same time; the two are separate questions.
function filterClause(filter) {
    const startOfToday = dayRangeInTimeZone().start;

    switch (filter) {
        case 'ADMITTED':
            return { admissions: { some: { status: { in: OPEN_ADMISSION } } } };
        case 'OUTPATIENT':
            return { status: 'OUTPATIENT', admissions: { none: { status: { in: OPEN_ADMISSION } } } };
        case 'RETURNING':
            return {
                OR: [
                    { appointments: { some: { status: 'COMPLETED', scheduledStart: { lt: startOfToday } } } },
                    { admissions: { some: { status: 'DISCHARGED', dischargedAt: { lt: startOfToday } } } }
                ]
            };
        default:
            return null;
    }
}

async function listPatients({ page = 1, limit = 10, search = '', filter = 'ALL', scopeWhere }) {
    const where = accessibleWhere(scopeWhere);
    const term = search.trim();
    const extra = filterClause(filter);

    if (extra) where.AND = [...(where.AND || []), extra];

    if (term) {
        where.OR = [
            { firstName: { contains: term } },
            { lastName: { contains: term } },
            { uhid: { contains: term } },
            { phone: { contains: term } }
        ];
    }

    const [patients, total] = await prisma.$transaction([
        prisma.patient.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit
        }),
        prisma.patient.count({ where })
    ]);

    return {
        patients,
        pagination: {
            page,
            limit,
            total,
            totalPages: Math.ceil(total / limit)
        }
    };
}

async function getPatientById(id, scopeWhere) {
    return prisma.patient.findFirst({
        where: accessibleWhere(scopeWhere, { id })
    });
}

async function updatePatient(id, data, scopeWhere) {
    const existing = await getPatientById(id, scopeWhere);

    if (!existing) return null;

    return prisma.patient.update({
        where: { id },
        data: cleanOptionalFields(data)
    });
}

async function archivePatient(id, scopeWhere) {
    const existing = await getPatientById(id, scopeWhere);

    if (!existing) return null;

    return prisma.patient.update({
        where: { id },
        data: { archivedAt: new Date() }
    });
}

module.exports = {
    createPatient,
    createPatientWithAppointment,
    listPatients,
    getPatientById,
    updatePatient,
    archivePatient
};
