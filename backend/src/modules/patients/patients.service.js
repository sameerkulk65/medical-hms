const crypto = require('crypto');
const prisma = require('../../config/database');

function cleanOptionalFields(data) {
    const cleaned = { ...data };

    for (const key of Object.keys(cleaned)) {
        if (cleaned[key] === '') {
            cleaned[key] = null;
        }
    }

    if (cleaned.dateOfBirth) {
        const date = new Date(`${cleaned.dateOfBirth}T00:00:00.000Z`);

        if (Number.isNaN(date.getTime()) ||
            date.toISOString().slice(0, 10) !== cleaned.dateOfBirth) {
            throw new Error('Please enter a valid date of birth');
        }

        cleaned.dateOfBirth = date;
    } else if (cleaned.dateOfBirth === '') {
        cleaned.dateOfBirth = null;
    }

    return cleaned;
}

async function generateUHID() {
    for (let attempt = 0; attempt < 5; attempt++) {
        const uhid = `MRN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

        const existing = await prisma.patient.findUnique({
            where: { uhid },
            select: { id: true }
        });

        if (!existing) return uhid;
    }

    throw new Error('Unable to generate a unique patient ID. Please try again.');
}

async function createPatient(data, userId) {
    const patientData = cleanOptionalFields(data);
    const uhid = await generateUHID();

    return prisma.patient.create({
        data: {
            ...patientData,
            uhid,
            createdById: userId
        }
    });
}

async function listPatients({ page = 1, limit = 10, search = '' }) {
    const currentPage = Math.max(1, Number(page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(limit) || 10));

    const where = {
        archivedAt: null
    };

    if (search.trim()) {
        where.OR = [
            { firstName: { contains: search.trim(), mode: 'insensitive' } },
            { lastName: { contains: search.trim(), mode: 'insensitive' } },
            { uhid: { contains: search.trim(), mode: 'insensitive' } },
            { phone: { contains: search.trim() } }
        ];
    }

    const [patients, total] = await prisma.$transaction([
        prisma.patient.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            skip: (currentPage - 1) * pageSize,
            take: pageSize
        }),
        prisma.patient.count({ where })
    ]);

    return {
        patients,
        pagination: {
            page: currentPage,
            limit: pageSize,
            total,
            totalPages: Math.ceil(total / pageSize)
        }
    };
}

async function getPatientById(id) {
    return prisma.patient.findFirst({
        where: {
            id,
            archivedAt: null
        }
    });
}

async function updatePatient(id, data) {
    const existing = await getPatientById(id);

    if (!existing) return null;

    const patientData = cleanOptionalFields(data);

    return prisma.patient.update({
        where: { id },
        data: patientData
    });
}

async function archivePatient(id) {
    const existing = await getPatientById(id);

    if (!existing) return null;

    return prisma.patient.update({
        where: { id },
        data: { archivedAt: new Date() }
    });
}

module.exports = {
    createPatient,
    listPatients,
    getPatientById,
    updatePatient,
    archivePatient
};