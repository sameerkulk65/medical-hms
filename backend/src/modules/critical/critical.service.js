// Critical patients: a flag on an open admission, with the condition, a severity and the doctor who is told.
//
// Rules (also enforced by the database, see migration 20261201132000_critical_flags_sms):
//   - only an open admission (admitted or under treatment) can be flagged
//   - one open flag per admission; a resolved flag is history and is never deleted or edited
//   - who the flag is for, which admission, the doctor, and who marked it and when never change
const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { patientScopeFilter } = require('../../utils/scope');

const OPEN_ADMISSION = ['ADMITTED', 'UNDER_TREATMENT'];
const SEVERITIES = ['WARNING', 'CRITICAL']; // INFO is not a clinical level for a critical flag

const doctorLabel = employee => (employee ? `Dr. ${employee.firstName} ${employee.lastName}` : null);

const flagInclude = {
    patient: { select: { id: true, uhid: true, firstName: true, lastName: true } },
    admission: {
        select: {
            id: true,
            admissionNumber: true,
            status: true,
            bedAllocations: { where: { toAt: null }, take: 1, select: { bed: { select: { bedNumber: true, ward: { select: { name: true } } } } } }
        }
    },
    assignedDoctor: { select: { employee: { select: { id: true, firstName: true, lastName: true, phone: true } } } },
    markedBy: { select: { displayName: true } },
    resolvedBy: { select: { displayName: true } },
    whatsappDeliveries: { orderBy: { createdAt: 'desc' }, take: 1 }
};

// What the screens get. The doctor's phone number is never included.
function present(flag) {
    const allocation = flag.admission.bedAllocations[0];
    const whatsapp = flag.whatsappDeliveries[0];

    return {
        id: flag.id,
        patient: flag.patient,
        admission: { id: flag.admission.id, admissionNumber: flag.admission.admissionNumber },
        ward: allocation ? allocation.bed.ward.name : null,
        bed: allocation ? allocation.bed.bedNumber : null,
        condition: flag.condition,
        severity: flag.severity,
        doctor: { id: flag.assignedDoctorId, name: doctorLabel(flag.assignedDoctor.employee) },
        markedBy: flag.markedBy.displayName,
        markedAt: flag.markedAt,
        resolved: Boolean(flag.resolvedAt),
        resolvedAt: flag.resolvedAt,
        resolvedBy: flag.resolvedBy ? flag.resolvedBy.displayName : null,
        resolutionNote: flag.resolutionNote,
        whatsapp: whatsapp ? { id: whatsapp.id, status: whatsapp.status, attempts: whatsapp.attempts, to: whatsapp.toMasked, nextRetryAt: whatsapp.nextRetryAt, sentAt: whatsapp.sentAt, deliveredAt: whatsapp.deliveredAt, error: whatsapp.lastError } : null
    };
}

// The caller may act on this patient: everyone under ALL, otherwise the doctor's own patients or the nurse's ward.
async function patientAllowed(user, scope, patientId) {
    if (scope === 'ALL') return true;
    if (scope !== 'ASSIGNED') return false;

    const found = await prisma.patient.findFirst({ where: { id: patientId, ...patientScopeFilter(user, 'ASSIGNED') }, select: { id: true } });

    return Boolean(found);
}

function cleanCondition(value) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();

    if (text.length < 3) throw new HttpError(400, 'Describe the critical condition (at least 3 characters).');
    if (text.length > 200) throw new HttpError(400, 'The condition is too long (200 characters at most).');

    return text;
}

function cleanSeverity(value) {
    const severity = value || 'CRITICAL';

    if (!SEVERITIES.includes(severity)) throw new HttpError(400, 'Severity must be WARNING or CRITICAL.');

    return severity;
}

// The doctor to tell: the one asked for, else the patient's current assigned doctor, else the admitting doctor.
async function pickDoctor(admission, requestedId) {
    let doctorId = requestedId;

    if (!doctorId) {
        const current = await prisma.patientDoctorAssignment.findFirst({ where: { admissionId: admission.id, toAt: null }, orderBy: { fromAt: 'desc' }, select: { doctorId: true } });

        doctorId = current ? current.doctorId : admission.admittingDoctorId;
    }

    const doctor = await prisma.doctorProfile.findUnique({ where: { employeeId: doctorId }, select: { employeeId: true, employee: { select: { status: true, archivedAt: true } } } });

    if (!doctor || doctor.employee.archivedAt) throw new HttpError(400, 'That doctor was not found.');
    if (doctor.employee.status !== 'ACTIVE') throw new HttpError(409, 'That doctor is not active, so cannot be alerted. Choose another doctor.');

    return doctor.employeeId;
}

async function markCritical(user, scope, { admissionId, condition, severity, doctorId }) {
    const admission = await prisma.admission.findUnique({ where: { id: admissionId }, select: { id: true, patientId: true, status: true, admittingDoctorId: true, admissionNumber: true, patient: { select: { uhid: true } } } });

    // A patient the caller may not see looks missing, as everywhere else in the application.
    if (!admission || !(await patientAllowed(user, scope, admission.patientId))) throw new HttpError(404, 'Admission not found.');
    if (!OPEN_ADMISSION.includes(admission.status)) throw new HttpError(409, 'Only a patient who is currently admitted can be marked critical.');

    const data = { condition: cleanCondition(condition), severity: cleanSeverity(severity) };

    // Choosing a doctor other than the patient's own is for people who see every patient (administrators).
    if (doctorId && scope !== 'ALL') throw new HttpError(403, 'Only an administrator can choose a different doctor to alert.');

    const assignedDoctorId = await pickDoctor(admission, doctorId);

    try {
        const created = await prisma.patientCriticalFlag.create({
            data: { ...data, patientId: admission.patientId, admissionId: admission.id, assignedDoctorId, markedById: user.id },
            include: flagInclude
        });

        return { flag: present(created), uhid: admission.patient.uhid, admissionNumber: admission.admissionNumber };
    } catch (error) {
        // the database allows one open flag per admission, even for two requests at the same moment
        if (error && (error.code === 'P2002' || /UNIQUE constraint failed/i.test(String(error.message)))) {
            throw new HttpError(409, 'This patient is already marked critical. Update or resolve the existing flag instead.');
        }

        throw error;
    }
}

async function loadFlag(user, scope, id) {
    const flag = await prisma.patientCriticalFlag.findUnique({ where: { id }, include: flagInclude });

    if (!flag || !(await patientAllowed(user, scope, flag.patientId))) throw new HttpError(404, 'Critical flag not found.');

    return flag;
}

async function updateOpenFlag(user, scope, id, { condition, severity }) {
    const flag = await loadFlag(user, scope, id);

    if (flag.resolvedAt) throw new HttpError(409, 'This flag is resolved and cannot be changed.');

    const data = {};

    if (condition !== undefined) data.condition = cleanCondition(condition);
    if (severity !== undefined) data.severity = cleanSeverity(severity);
    if (!Object.keys(data).length) throw new HttpError(400, 'Nothing to change.');

    const updated = await prisma.patientCriticalFlag.update({ where: { id }, data, include: flagInclude });

    return present(updated);
}

async function resolveFlag(user, scope, id, note) {
    const flag = await loadFlag(user, scope, id);

    if (flag.resolvedAt) throw new HttpError(409, 'This flag is already resolved.');

    const text = String(note || '').trim();

    if (text.length > 300) throw new HttpError(400, 'The note is too long (300 characters at most).');

    // updateMany with the open condition keeps two simultaneous resolves from both succeeding
    const result = await prisma.patientCriticalFlag.updateMany({ where: { id, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedById: user.id, resolutionNote: text || null } });

    if (result.count === 0) throw new HttpError(409, 'This flag is already resolved.');

    return present(await prisma.patientCriticalFlag.findUnique({ where: { id }, include: flagInclude }));
}

async function listFlags(user, scope, { status = 'open', patientId, admissionId, page = 1, limit = 20 }) {
    const where = {};

    if (status === 'open') where.resolvedAt = null;
    if (status === 'resolved') where.resolvedAt = { not: null };
    if (patientId) where.patientId = patientId;
    if (admissionId) where.admissionId = admissionId;

    if (scope === 'ASSIGNED') where.patient = patientScopeFilter(user, 'ASSIGNED');
    else if (scope !== 'ALL') where.id = { in: [] };

    const [rows, total] = await prisma.$transaction([
        // the worst first, then the longest waiting
        prisma.patientCriticalFlag.findMany({ where, include: flagInclude, orderBy: [{ severity: 'desc' }, { markedAt: 'asc' }], skip: (page - 1) * limit, take: limit }),
        prisma.patientCriticalFlag.count({ where })
    ]);

    return { data: rows.map(present), total };
}

// One flag by id, as the screens see it (the caller has already been checked).
async function flagById(id) {
    return present(await prisma.patientCriticalFlag.findUnique({ where: { id }, include: flagInclude }));
}

module.exports = { flagById, markCritical, updateOpenFlag, resolveFlag, listFlags, loadFlag, SEVERITIES, OPEN_ADMISSION };
