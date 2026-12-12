const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { newNumber } = require('../../utils/numbers');
const { patientScopeFilter, nurseAdmissionWhere } = require('../../utils/scope');
const { lockRow } = require('../../utils/locks');
const { dayRangeInTimeZone } = require('../../utils/time');

const TX_OPTIONS = { timeout: 20000, maxWait: 10000 };
const OPEN_STATUSES = ['ADMITTED', 'UNDER_TREATMENT'];
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const patientBrief = { select: { id: true, uhid: true, firstName: true, lastName: true, gender: true, dateOfBirth: true, bloodGroup: true, phone: true, address: true } };
const doctorBrief = { include: { employee: { select: { firstName: true, lastName: true } } } };

function doctorName(profile) {
    return profile ? `Dr. ${profile.employee.firstName} ${profile.employee.lastName}` : null;
}

function has(user, key) {
    return user.permissions.some(item => item.key === key);
}

// Which admissions the caller may see (scope of admissions:read / discharge:read).
function scopeWhere(user, scope) {
    if (scope === 'ALL') return {};

    if (scope === 'ASSIGNED') {
        // A nurse sees only open admissions in the wards they are assigned to today
        // (not the patient's earlier stays elsewhere).
        if (user.role === 'NURSE') return nurseAdmissionWhere(user);

        const byPatient = { patient: patientScopeFilter(user, 'ASSIGNED') };

        return user.employeeId && user.role === 'DOCTOR'
            ? { OR: [{ admittingDoctorId: user.employeeId }, byPatient] }
            : byPatient;
    }

    return { id: { in: [] } };
}

function currentAllocation(admission) {
    const list = admission.bedAllocations || [];

    return list.find(item => !item.toAt) || list[list.length - 1] || null;
}

function presentBed(allocation) {
    if (!allocation) return null;

    return {
        allocationId: allocation.id,
        bedId: allocation.bed.id,
        bedNumber: allocation.bed.bedNumber,
        roomNumber: allocation.bed.roomNumber,
        wardId: allocation.bed.ward.id,
        wardName: allocation.bed.ward.name,
        wardType: allocation.bed.ward.type,
        from: allocation.fromAt,
        to: allocation.toAt,
        transferReason: allocation.transferReason,
        current: !allocation.toAt
    };
}

const admissionInclude = {
    patient: patientBrief,
    admittingDoctor: doctorBrief,
    department: { select: { id: true, name: true } },
    bedAllocations: { include: { bed: { include: { ward: { select: { id: true, name: true, type: true } } } } }, orderBy: { fromAt: 'asc' } },
    dischargeSummary: { select: { id: true } }
};

function present(admission) {
    return {
        id: admission.id,
        admissionNumber: admission.admissionNumber,
        status: admission.status,
        source: admission.source,
        reason: admission.reason,
        diagnosisOnAdmission: admission.diagnosisOnAdmission,
        notes: admission.notes,
        admittedAt: admission.admittedAt,
        dischargedAt: admission.dischargedAt,
        patient: admission.patient,
        doctor: { id: admission.admittingDoctorId, name: doctorName(admission.admittingDoctor) },
        department: admission.department,
        bed: presentBed(currentAllocation(admission)),
        bedHistory: (admission.bedAllocations || []).map(presentBed),
        hasDischargeSummary: Boolean(admission.dischargeSummary)
    };
}

// ---- Wards and beds -----------------------------------------------------------------

async function listWards(user = null) {
    const readScope = !user || ['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(user.role)
        ? 'ALL'
        : user.permissions?.find(item => item.key === 'admissions:read')?.scope ||
          user.permissions?.find(item => item.key === 'patients:read')?.scope ||
          null;

    let allowedAdmissionIds = null;

    if (readScope === 'ASSIGNED') {
        const permitted = await prisma.admission.findMany({
            where: { status: { in: OPEN_STATUSES }, ...scopeWhere(user, 'ASSIGNED') },
            select: { id: true }
        });

        allowedAdmissionIds = new Set(permitted.map(item => item.id));
    }

    const wards = await prisma.ward.findMany({
        where: { isActive: true },
        orderBy: { name: 'asc' },
        include: {
            department: { select: { name: true } },
            beds: {
                where: { isActive: true },
                orderBy: [{ roomNumber: 'asc' }, { bedNumber: 'asc' }],
                include: readScope ? {
                    allocations: {
                        where: { toAt: null },
                        include: { admission: { select: { id: true, admissionNumber: true, admittedAt: true, admittingDoctor: doctorBrief, patient: { select: { id: true, uhid: true, firstName: true, lastName: true, gender: true, dateOfBirth: true } } } } }
                    }
                } : undefined
            }
        }
    });

    return wards.map(ward => ({
        id: ward.id,
        code: ward.code,
        name: ward.name,
        type: ward.type,
        floor: ward.floor,
        department: ward.department ? ward.department.name : null,
        beds: ward.beds.map(bed => {
            const activeAlloc = bed.allocations?.[0] || null;
            const showOccupant = Boolean(activeAlloc) && (readScope === 'ALL' || (allowedAdmissionIds && allowedAdmissionIds.has(activeAlloc.admission.id)));

            return {
                id: bed.id,
                bedNumber: bed.bedNumber,
                roomNumber: bed.roomNumber,
                status: bed.status,
                dailyRate: bed.dailyRate,
                occupant: showOccupant ? {
                    admissionId: activeAlloc.admission.id,
                    admissionNumber: activeAlloc.admission.admissionNumber,
                    admittedAt: activeAlloc.admission.admittedAt,
                    doctor: doctorName(activeAlloc.admission.admittingDoctor),
                    patient: activeAlloc.admission.patient
                } : null
            };
        })
    }));
}

async function availableBeds() {
    const beds = await prisma.bed.findMany({
        where: { isActive: true, status: 'AVAILABLE', ward: { isActive: true }, allocations: { none: { toAt: null } } },
        include: { ward: { select: { id: true, name: true, type: true } } },
        orderBy: [{ ward: { name: 'asc' } }, { roomNumber: 'asc' }, { bedNumber: 'asc' }]
    });

    return beds.map(bed => ({
        id: bed.id,
        wardId: bed.ward.id,
        wardName: bed.ward.name,
        wardType: bed.ward.type,
        roomNumber: bed.roomNumber,
        bedNumber: bed.bedNumber,
        dailyRate: bed.dailyRate
    }));
}

async function listDepartments() {
    return prisma.department.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
}

async function createWard(data) {
    return prisma.ward.create({ data });
}

async function createBed(wardId, data) {
    const ward = await prisma.ward.findUnique({ where: { id: wardId }, select: { id: true } });

    if (!ward) throw new HttpError(404, 'Ward not found.');

    return prisma.bed.create({ data: { ...data, wardId } });
}

// A bed that is being cleaned becomes available only when housekeeping (or an administrator) says it is clean.
// Administrators are named here as well as by permission so they keep full control before the new permission
// has been added to an existing database.
function mayMarkClean(user) {
    return has(user, 'beds:mark_clean') || user.role === 'SUPER_ADMIN' || user.role === 'HOSPITAL_ADMIN';
}

function mayRequestCleaning(user) {
    return has(user, 'beds:request_cleaning') || user.role === 'SUPER_ADMIN' || user.role === 'HOSPITAL_ADMIN';
}

// action: 'status' (the general control), 'clean' (cleaning finished) or 'request-cleaning'.
async function setBedStatus(bedId, status, user, action = 'status') {
    return prisma.$transaction(async tx => {
        await lockRow(tx, 'beds', bedId);

        const bed = await tx.bed.findUnique({ where: { id: bedId }, include: { allocations: { where: { toAt: null }, select: { id: true } } } });

        if (!bed || !bed.isActive) throw new HttpError(404, 'Bed not found.');
        if (bed.allocations.length > 0) {
            throw new HttpError(409, 'This bed is occupied. Transfer or discharge the patient first.');
        }

        if (action === 'clean' && bed.status !== 'CLEANING') {
            throw new HttpError(409, 'Only a bed that is being cleaned can be marked clean.');
        }

        if (action === 'request-cleaning' && bed.status !== 'AVAILABLE') {
            throw new HttpError(409, 'Cleaning can only be requested for an available bed.');
        }

        // Whatever the route, leaving CLEANING for AVAILABLE is housekeeping's decision.
        if (status === 'AVAILABLE' && bed.status === 'CLEANING' && !mayMarkClean(user)) {
            throw new HttpError(403, 'Only housekeeping or an administrator can mark a bed clean.');
        }

        if (action === 'request-cleaning' && !mayRequestCleaning(user)) {
            throw new HttpError(403, 'You cannot request bed cleaning.');
        }

        if (bed.status !== status) {
            await tx.bed.update({ where: { id: bedId }, data: { status } });
            await tx.bedStatusLog.create({ data: { bedId, fromStatus: bed.status, toStatus: status, changedById: user.id } });
        }

        return tx.bed.findUnique({ where: { id: bedId } });
    }, TX_OPTIONS);
}

// ---- Admissions -------------------------------------------------------------------------

async function summary(user, scope) {
    const where = scopeWhere(user, scope);
    const { start: startOfDay, end: endOfDay } = dayRangeInTimeZone();

    const [admitted, treatment, dischargedToday, admittedToday, totalBeds, occupied, available, cleaning] = await Promise.all([
        prisma.admission.count({ where: { ...where, status: 'ADMITTED' } }),
        prisma.admission.count({ where: { ...where, status: 'UNDER_TREATMENT' } }),
        prisma.admission.count({ where: { ...where, dischargedAt: { gte: startOfDay } } }),
        prisma.admission.count({ where: { ...where, admittedAt: { gte: startOfDay, lt: endOfDay } } }),
        prisma.bed.count({ where: { isActive: true } }),
        prisma.bed.count({ where: { isActive: true, status: 'OCCUPIED' } }),
        prisma.bed.count({ where: { isActive: true, status: 'AVAILABLE', allocations: { none: { toAt: null } } } }),
        prisma.bed.count({ where: { isActive: true, status: 'CLEANING' } })
    ]);

    return {
        admitted,
        underTreatment: treatment,
        currentlyAdmitted: admitted + treatment,
        dischargedToday,
        admittedToday,
        cleaningBeds: cleaning,
        totalBeds,
        occupiedBeds: occupied,
        availableBeds: available,
        occupancyPercent: totalBeds ? Math.round((occupied / totalBeds) * 100) : 0
    };
}

async function listAdmissions({ status, search, patientId, page, limit }, user, scope) {
    const where = { ...scopeWhere(user, scope) };

    if (patientId) where.patientId = patientId;
    const and = [];

    if (status === 'ACTIVE') where.status = { in: OPEN_STATUSES };
    else if (status) where.status = status;

    if (search) {
        and.push({
            OR: [
                { admissionNumber: { contains: search } },
                { patient: { uhid: { contains: search } } },
                { patient: { firstName: { contains: search } } },
                { patient: { lastName: { contains: search } } }
            ]
        });
    }

    const filter = and.length ? { AND: [where, ...and] } : where;
    const [total, rows] = await Promise.all([
        prisma.admission.count({ where: filter }),
        prisma.admission.findMany({ where: filter, include: admissionInclude, orderBy: { admittedAt: 'desc' }, skip: (page - 1) * limit, take: limit })
    ]);

    return { data: rows.map(present), total };
}

async function getAdmission(id, user, scope) {
    const admission = await prisma.admission.findFirst({ where: { id, ...scopeWhere(user, scope) }, include: admissionInclude });

    // Out-of-scope admissions look like missing ones.
    if (!admission) throw new HttpError(404, 'Admission not found.');

    const [documents, claims] = await Promise.all([
        prisma.patientDocument.count({ where: { admissionId: id, document: { status: 'AVAILABLE' } } }),
        prisma.insuranceClaim.count({ where: { admissionId: id } })
    ]);

    return { ...present(admission), documentCount: documents, claimCount: claims };
}

// options (seed scripts only): admissionNumber.
async function createAdmission(user, scope, data, options = {}) {
    const now = Date.now();
    const admittedAt = data.admittedAt || new Date(now);

    if (admittedAt.getTime() > now + CLOCK_SKEW_MS) throw new HttpError(400, 'The admission time cannot be in the future.');

    // A doctor with ASSIGNED scope may only admit under their own name.
    if (scope !== 'ALL' && (!user.employeeId || user.employeeId !== data.doctorId)) {
        throw new HttpError(403, 'You can only admit patients under your own name.');
    }

    const [patient, doctor, department] = await Promise.all([
        prisma.patient.findUnique({ where: { id: data.patientId }, select: { id: true, archivedAt: true } }),
        prisma.doctorProfile.findUnique({ where: { employeeId: data.doctorId }, include: { employee: { select: { status: true, archivedAt: true } } } }),
        data.departmentId ? prisma.department.findFirst({ where: { id: data.departmentId, isActive: true }, select: { id: true } }) : Promise.resolve(null)
    ]);

    if (!patient || patient.archivedAt) throw new HttpError(404, 'Patient not found.');
    if (!doctor || doctor.employee.status !== 'ACTIVE' || doctor.employee.archivedAt) throw new HttpError(400, 'The selected doctor is not available.');
    if (data.departmentId && !department) throw new HttpError(400, 'The selected department is not available.');

    return prisma.$transaction(async tx => {
        // Lock the bed row, then re-check everything that decides whether it is free.
        await lockRow(tx, 'beds', data.bedId);

        const bed = await tx.bed.findUnique({
            where: { id: data.bedId },
            include: { ward: true, allocations: { where: { toAt: null }, select: { id: true } } }
        });

        if (!bed || !bed.isActive || !bed.ward.isActive) throw new HttpError(400, 'The selected bed does not exist.');
        if (data.wardId && bed.wardId !== data.wardId) throw new HttpError(400, 'The selected bed is not in the selected ward.');
        if (bed.allocations.length > 0 || bed.status !== 'AVAILABLE') {
            throw new HttpError(409, `Bed ${bed.bedNumber} in ${bed.ward.name} is not available (${bed.allocations.length ? 'occupied' : bed.status.toLowerCase()}).`);
        }

        const open = await tx.admission.findFirst({ where: { patientId: data.patientId, status: { in: OPEN_STATUSES } }, select: { admissionNumber: true } });

        if (open) throw new HttpError(409, `This patient is already admitted (${open.admissionNumber}).`);

        const admission = await tx.admission.create({
            data: {
                admissionNumber: options.admissionNumber || newNumber('ADM'),
                patientId: data.patientId,
                admittingDoctorId: data.doctorId,
                departmentId: data.departmentId || null,
                source: data.source,
                reason: data.reason,
                diagnosisOnAdmission: data.diagnosisOnAdmission || null,
                notes: data.notes || null,
                admittedAt,
                createdById: user.id
            }
        });

        await tx.bedAllocation.create({ data: { admissionId: admission.id, bedId: bed.id, fromAt: admittedAt, allocatedById: user.id } });
        await tx.bed.update({ where: { id: bed.id }, data: { status: 'OCCUPIED' } });
        await tx.bedStatusLog.create({ data: { bedId: bed.id, fromStatus: 'AVAILABLE', toStatus: 'OCCUPIED', changedById: user.id } });
        await tx.patientDoctorAssignment.create({ data: { patientId: data.patientId, admissionId: admission.id, doctorId: data.doctorId, fromAt: admittedAt, reason: 'Admission' } });
        await tx.patient.update({ where: { id: data.patientId }, data: { status: 'ADMITTED' } });

        return admission.id;
    }, TX_OPTIONS).then(id => getAdmission(id, user, 'ALL'));
}

async function transferBed(id, user, { bedId, reason }) {
    await prisma.$transaction(async tx => {
        await lockRow(tx, 'admissions', id);

        const admission = await tx.admission.findUnique({ where: { id } });

        if (!admission) throw new HttpError(404, 'Admission not found.');
        if (!OPEN_STATUSES.includes(admission.status)) throw new HttpError(409, 'Only a current admission can be moved to another bed.');

        await lockRow(tx, 'beds', bedId);

        const target = await tx.bed.findUnique({ where: { id: bedId }, include: { ward: true, allocations: { where: { toAt: null }, select: { id: true } } } });

        if (!target || !target.isActive) throw new HttpError(400, 'The selected bed does not exist.');
        if (target.allocations.length > 0 || target.status !== 'AVAILABLE') throw new HttpError(409, `Bed ${target.bedNumber} in ${target.ward.name} is not available.`);

        const current = await tx.bedAllocation.findFirst({ where: { admissionId: id, toAt: null } });

        if (current && current.bedId === bedId) throw new HttpError(400, 'The patient is already in that bed.');

        const moment = new Date();

        if (current) {
            await tx.bedAllocation.update({ where: { id: current.id }, data: { toAt: moment } });
            await tx.bed.update({ where: { id: current.bedId }, data: { status: 'CLEANING' } });
            await tx.bedStatusLog.create({ data: { bedId: current.bedId, fromStatus: 'OCCUPIED', toStatus: 'CLEANING', changedById: user.id } });
        }

        await tx.bedAllocation.create({ data: { admissionId: id, bedId, fromAt: moment, transferReason: reason, allocatedById: user.id } });
        await tx.bed.update({ where: { id: bedId }, data: { status: 'OCCUPIED' } });
        await tx.bedStatusLog.create({ data: { bedId, fromStatus: 'AVAILABLE', toStatus: 'OCCUPIED', changedById: user.id } });
    }, TX_OPTIONS);

    return getAdmission(id, user, 'ALL');
}

async function setAdmissionStatus(id, status, user, scope) {
    await prisma.$transaction(async tx => {
        await lockRow(tx, 'admissions', id);

        const admission = await tx.admission.findFirst({ where: { id, ...scopeWhere(user, scope) } });

        if (!admission) throw new HttpError(404, 'Admission not found.');
        if (!OPEN_STATUSES.includes(admission.status)) throw new HttpError(409, 'A discharged or closed admission cannot change status.');

        await tx.admission.update({ where: { id }, data: { status } });
    }, TX_OPTIONS);

    return getAdmission(id, user, 'ALL');
}

// ---- Discharge ------------------------------------------------------------------------------

async function discharge(id, user, scope, data) {
    const found = await prisma.admission.findFirst({ where: { id, ...scopeWhere(user, scope) }, select: { id: true } });

    if (!found) throw new HttpError(404, 'Admission not found.');

    // The discharging doctor is the signed-in doctor, or one chosen by admin staff.
    const doctorId = user.employeeId && (await prisma.doctorProfile.findUnique({ where: { employeeId: user.employeeId }, select: { employeeId: true } }))
        ? user.employeeId
        : data.dischargingDoctorId;

    if (!doctorId) throw new HttpError(400, 'Select the discharging doctor.');

    const doctor = await prisma.doctorProfile.findUnique({
        where: { employeeId: doctorId },
        include: { employee: { select: { firstName: true, lastName: true, status: true, archivedAt: true } } }
    });

    if (!doctor || doctor.employee?.archivedAt || (doctor.employee?.status && doctor.employee.status !== 'ACTIVE')) {
        throw new HttpError(400, 'The discharging doctor was not found or is not active.');
    }

    await prisma.$transaction(async tx => {
        await lockRow(tx, 'admissions', id);

        const admission = await tx.admission.findUnique({ where: { id }, include: { dischargeSummary: { select: { id: true } } } });

        if (!OPEN_STATUSES.includes(admission.status) || admission.dischargeSummary) {
            throw new HttpError(409, 'This admission has already been discharged.');
        }

        const dischargedAt = data.dischargedAt || new Date();

        if (dischargedAt.getTime() > Date.now() + CLOCK_SKEW_MS) throw new HttpError(400, 'The discharge time cannot be in the future.');
        if (dischargedAt < admission.admittedAt) throw new HttpError(400, 'The discharge time cannot be before the admission time.');

        await tx.dischargeSummary.create({
            data: {
                admissionId: id,
                finalDiagnosis: data.finalDiagnosis,
                treatmentSummary: data.treatmentSummary,
                proceduresPerformed: data.proceduresPerformed || null,
                conditionAtDischarge: data.conditionAtDischarge,
                medicinesAdvised: data.medicinesAdvised || null,
                followUpInstructions: data.followUpInstructions || null,
                followUpDate: data.followUpDate || null,
                notes: data.notes || null,
                dischargingDoctorId: doctorId,
                doctorName: `Dr. ${doctor.employee.firstName} ${doctor.employee.lastName}`,
                doctorRegNo: doctor.medicalRegistrationNumber
            }
        });

        const finalStatus = data.conditionAtDischarge === 'LEFT_AGAINST_ADVICE' ? 'LEFT_AGAINST_ADVICE' : data.conditionAtDischarge === 'REFERRED' ? 'TRANSFERRED_OUT' : 'DISCHARGED';

        await tx.admission.update({ where: { id }, data: { status: finalStatus, dischargedAt } });

        const allocation = await tx.bedAllocation.findFirst({ where: { admissionId: id, toAt: null } });

        if (allocation) {
            await tx.bedAllocation.update({ where: { id: allocation.id }, data: { toAt: dischargedAt } });
            await tx.bed.update({ where: { id: allocation.bedId }, data: { status: 'CLEANING' } });
            await tx.bedStatusLog.create({ data: { bedId: allocation.bedId, fromStatus: 'OCCUPIED', toStatus: 'CLEANING', changedById: user.id } });
        }

        await tx.patientDoctorAssignment.updateMany({ where: { admissionId: id, toAt: null }, data: { toAt: dischargedAt } });
        if (tx.patientCriticalFlag?.updateMany) {
            await tx.patientCriticalFlag.updateMany({
                where: { admissionId: id, resolvedAt: null },
                data: { resolvedAt: dischargedAt, resolvedById: user.id, resolutionNote: 'Resolved automatically on discharge' }
            });
        }
        await tx.patient.update({ where: { id: admission.patientId }, data: { status: 'DISCHARGED' } });
    }, TX_OPTIONS);

    return getDischargeSummary(id, user, 'ALL');
}

async function listDischarges({ search, page, limit }, user, scope) {
    // The search is combined with the scope using AND. (Spreading both into one object let a
    // search term replace a doctor's own OR scope clause and show other patients' summaries.)
    const where = {
        admission: {
            AND: [
                scopeWhere(user, scope),
                ...(search
                    ? [{
                        OR: [
                            { admissionNumber: { contains: search } },
                            { patient: { uhid: { contains: search } } },
                            { patient: { firstName: { contains: search } } },
                            { patient: { lastName: { contains: search } } }
                        ]
                    }]
                    : [])
            ]
        }
    };

    const [total, rows] = await Promise.all([
        prisma.dischargeSummary.count({ where }),
        prisma.dischargeSummary.findMany({
            where,
            include: { admission: { include: { patient: patientBrief } } },
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * limit,
            take: limit
        })
    ]);

    return {
        total,
        data: rows.map(row => ({
            id: row.id,
            admissionId: row.admissionId,
            admissionNumber: row.admission.admissionNumber,
            patient: row.admission.patient,
            finalDiagnosis: row.finalDiagnosis,
            condition: row.conditionAtDischarge,
            doctorName: row.doctorName,
            admittedAt: row.admission.admittedAt,
            dischargedAt: row.admission.dischargedAt,
            followUpDate: row.followUpDate,
            hasPdf: Boolean(row.pdfDocumentId)
        }))
    };
}

// Everything the printable discharge summary needs, in one response.
async function getDischargeSummary(admissionId, user, scope) {
    const admission = await prisma.admission.findFirst({
        where: { id: admissionId, ...scopeWhere(user, scope) },
        include: { ...admissionInclude, dischargeSummary: true }
    });

    if (!admission || !admission.dischargeSummary) throw new HttpError(404, 'Discharge summary not found.');

    const summary = admission.dischargeSummary;
    const [settings, vitals] = await Promise.all([
        prisma.hospitalSettings.findFirst({ select: { name: true, legalName: true, address: true, phone: true, email: true } }).catch(() => null),
        prisma.vitalSign?.findFirst
            ? prisma.vitalSign.findFirst({
                where: { patientId: admission.patientId },
                orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }]
            }).catch(() => null)
            : Promise.resolve(null)
    ]);

    return {
        hospital: settings || {
            name: 'Shri Krishna Hospital',
            legalName: 'KPME/BGK/2026/00123',
            address: 'Near Bus Stand, Main Road, Jamkhandi, Dist. Bagalkot, Karnataka - 587301',
            phone: '+91 98765 43210',
            email: 'billing@shrikrishnahospital.in'
        },
        admission: present(admission),
        vitals: vitals ? {
            recordedAt: vitals.recordedAt,
            systolic: vitals.systolic,
            diastolic: vitals.diastolic,
            pulse: vitals.pulse,
            temperatureC: vitals.temperatureC === null || vitals.temperatureC === undefined ? null : Number(vitals.temperatureC),
            spo2: vitals.spo2,
            respiratoryRate: vitals.respiratoryRate,
            note: vitals.note
        } : null,
        summary: {
            id: summary.id,
            finalDiagnosis: summary.finalDiagnosis,
            treatmentSummary: summary.treatmentSummary,
            proceduresPerformed: summary.proceduresPerformed,
            conditionAtDischarge: summary.conditionAtDischarge,
            medicinesAdvised: summary.medicinesAdvised,
            followUpInstructions: summary.followUpInstructions,
            followUpDate: summary.followUpDate,
            notes: summary.notes,
            doctorName: summary.doctorName,
            doctorRegNo: summary.doctorRegNo,
            createdAt: summary.createdAt
        }
    };
}

module.exports = {
    has,
    listWards,
    availableBeds,
    listDepartments,
    createWard,
    createBed,
    setBedStatus,
    summary,
    listAdmissions,
    getAdmission,
    createAdmission,
    transferBed,
    setAdmissionStatus,
    discharge,
    listDischarges,
    getDischargeSummary
};
