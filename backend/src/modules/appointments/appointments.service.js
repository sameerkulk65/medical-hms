const prisma = require('../../config/database');

const { lockRow } = require('../../utils/locks');

const ACTIVE_STATUSES = [
    'SCHEDULED',
    'CHECKED_IN',
    'IN_CONSULTATION'
];

const appointmentInclude = {
    patient: true,
    doctor: {
        include: {
            employee: true
        }
    },
    department: true,
    statusHistory: {
        orderBy: {
            createdAt: 'desc'
        }
    }
};

function createError(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    return error;
}

// Serialise bookings per doctor: take the write lock (see utils/locks.js) on the doctor's profile for the
// rest of the transaction, so two concurrent requests cannot both pass the overlap check.
async function lockDoctor(tx, doctorId) {
    await lockRow(tx, 'doctor_profiles', doctorId, 'employeeId');
}

async function validateDepartment(tx, departmentId) {
    if (!departmentId) return;

    const department = await tx.department.findFirst({
        where: { id: departmentId, isActive: true },
        select: { id: true }
    });

    if (!department) {
        throw createError('Selected department is unavailable.', 400);
    }
}

// The database also forbids two live appointments for one doctor at the same
// start time. Report that as a normal conflict instead of a server error.
async function mapSlotConflict(work) {
    try {
        return await work();
    } catch (error) {
        if (error && error.code === 'P2002') {
            const target = String(error.meta?.target ?? '');

            if (
                target.includes('doctorId') ||
                target.includes('scheduledStart') ||
                target.includes('uq_doctor_no_double_booking')
            ) {
                throw createError(
                    'Doctor already has an appointment during this time.',
                    409
                );
            }
        }

        throw error;
    }
}

// Lightweight lookup used for permission checks.
async function getAppointmentRef(id) {
    const appointment = await prisma.appointment.findUnique({
        where: { id },
        select: { id: true, doctorId: true, status: true }
    });

    if (!appointment) {
        throw createError('Appointment not found.', 404);
    }

    return appointment;
}

async function generateAppointmentNumber(tx, date) {
    const year = date.getFullYear();
    const key = `APPOINTMENT-${year}`;

    const sequence = await tx.numberSequence.upsert({
        where: { key },
        create: {
            key,
            lastValue: 1
        },
        update: {
            lastValue: { increment: 1 }
        }
    });

    return `APT-${year}-${String(sequence.lastValue).padStart(6, '0')}`;
}

async function validatePatient(tx, patientId) {
    const patient = await tx.patient.findFirst({
        where: {
            id: patientId,
            archivedAt: null
        },
        select: { id: true }
    });

    if (!patient) {
        throw createError('Patient not found or archived.', 404);
    }
}

async function validateDoctor(tx, doctorId) {
    const doctor = await tx.doctorProfile.findUnique({
        where: { employeeId: doctorId },
        include: {
            employee: true
        }
    });

    if (
        !doctor ||
        !doctor.acceptsAppointments ||
        doctor.employee.status !== 'ACTIVE' ||
        doctor.employee.archivedAt
    ) {
        throw createError(
            'Doctor is unavailable for appointments.',
            400
        );
    }

    return doctor;
}

async function checkDoctorConflict(
    tx,
    doctorId,
    scheduledStart,
    scheduledEnd,
    excludeId = undefined
) {
    const conflict = await tx.appointment.findFirst({
        where: {
            doctorId,
            status: { in: ACTIVE_STATUSES },
            scheduledStart: { lt: scheduledEnd },
            scheduledEnd: { gt: scheduledStart },
            ...(excludeId ? { id: { not: excludeId } } : {})
        },
        select: { id: true }
    });

    if (conflict) {
        throw createError(
            'Doctor already has an appointment during this time.',
            409
        );
    }
}

async function createAppointmentInTx(tx, data, userId, { skipPatientCheck = false } = {}) {
    const start = new Date(data.scheduledStart);
    const end = new Date(data.scheduledEnd);

    if (start <= new Date()) {
        throw createError('Appointment must be scheduled in the future.');
    }

    await lockDoctor(tx, data.doctorId);

    if (!skipPatientCheck) {
        await validatePatient(tx, data.patientId);
    }

    await validateDoctor(tx, data.doctorId);
    await validateDepartment(tx, data.departmentId);

    await checkDoctorConflict(
        tx,
        data.doctorId,
        start,
        end
    );

    const appointmentNumber = await generateAppointmentNumber(
        tx,
        start
    );

    return tx.appointment.create({
        data: {
            appointmentNumber,
            patientId: data.patientId,
            doctorId: data.doctorId,
            departmentId: data.departmentId || null,
            type: data.type || 'CONSULTATION',
            status: 'SCHEDULED',
            scheduledStart: start,
            scheduledEnd: end,
            reason: data.reason || null,
            notes: data.notes || null,
            createdById: userId,
            statusHistory: {
                create: {
                    fromStatus: null,
                    toStatus: 'SCHEDULED',
                    reason: 'Appointment booked',
                    changedById: userId
                }
            }
        },
        include: appointmentInclude
    });
}

async function createAppointment(data, userId) {
    const start = new Date(data.scheduledStart);

    if (start <= new Date()) {
        throw createError('Appointment must be scheduled in the future.');
    }

    return mapSlotConflict(() => prisma.$transaction(tx => createAppointmentInTx(tx, data, userId)));
}

async function getAppointments({
    page = 1,
    limit = 10,
    search,
    status,
    doctorId,
    patientId,
    from,
    to
} = {}) {
    page = Math.max(1, Number(page) || 1);
    limit = Math.min(50, Math.max(1, Number(limit) || 10));

    // Filters are validated by the route; `search` is length-capped there.
    const where = {
        ...(status ? { status } : {}),
        ...(doctorId ? { doctorId } : {}),
        ...(patientId ? { patientId } : {}),
        ...(from || to ? {
            scheduledStart: {
                ...(from ? { gte: new Date(from) } : {}),
                ...(to ? { lte: new Date(to) } : {})
            }
        } : {}),
        ...(search ? {
            OR: [
                {
                    appointmentNumber: {
                        contains: search
                    }
                },
                {
                    patient: {
                        OR: [
                            {
                                firstName: {
                                    contains: search
                                }
                            },
                            {
                                lastName: {
                                    contains: search
                                }
                            }
                        ]
                    }
                }
            ]
        } : {})
    };

    const [data, total] = await Promise.all([
        prisma.appointment.findMany({
            where,
            include: appointmentInclude,
            orderBy: { scheduledStart: 'desc' },
            skip: (page - 1) * limit,
            take: limit
        }),
        prisma.appointment.count({ where })
    ]);

    return {
        data,
        pagination: {
            page,
            limit,
            total,
            totalPages: Math.ceil(total / limit)
        }
    };
}

async function getAppointmentById(id) {
    const appointment = await prisma.appointment.findUnique({
        where: { id },
        include: appointmentInclude
    });

    if (!appointment) {
        throw createError('Appointment not found.', 404);
    }

    return appointment;
}

async function patientMatchesFilter(patientId, filter) {
    if (!filter || Object.keys(filter).length === 0) return true;
    if (typeof prisma.patient?.findFirst !== 'function') return true;
    const found = await prisma.patient.findFirst({ where: { id: patientId, ...filter }, select: { id: true } });
    return Boolean(found);
}

async function getAppointmentPrescriptionSheet(id) {
    const appointment = await getAppointmentById(id);

    const [prescription, vitals] = await Promise.all([
        prisma.prescription?.findFirst
            ? prisma.prescription.findFirst({
                where: { appointmentId: id, status: { not: 'CANCELLED' } },
                include: {
                    items: {
                        include: {
                            medicine: { select: { id: true, name: true, strength: true, form: true } }
                        }
                    }
                },
                orderBy: { issuedAt: 'desc' }
            }).catch(() => null)
            : Promise.resolve(null),
        prisma.vitalSign?.findFirst
            ? prisma.vitalSign.findFirst({
                where: { patientId: appointment.patientId },
                orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }]
            }).catch(() => null)
            : Promise.resolve(null)
    ]);

    return {
        appointment,
        prescription,
        vitals: vitals ? {
            recordedAt: vitals.recordedAt,
            systolic: vitals.systolic,
            diastolic: vitals.diastolic,
            pulse: vitals.pulse,
            temperatureC: vitals.temperatureC === null || vitals.temperatureC === undefined ? null : Number(vitals.temperatureC),
            spo2: vitals.spo2,
            respiratoryRate: vitals.respiratoryRate
        } : null
    };
}

async function updateAppointment(id, data, userId) {
    return mapSlotConflict(() => prisma.$transaction(async tx => {
        const ref = await tx.appointment.findUnique({
            where: { id },
            select: { doctorId: true }
        });

        if (!ref) {
            throw createError('Appointment not found.', 404);
        }

        await lockDoctor(tx, ref.doctorId);

        // Re-read after taking the lock so the status check is current.
        const existing = await tx.appointment.findUnique({
            where: { id }
        });

        if (!['SCHEDULED'].includes(existing.status)) {
            throw createError(
                'Only scheduled appointments can be edited.',
                409
            );
        }

        const timeChanged = Boolean(data.scheduledStart || data.scheduledEnd);

        const start = data.scheduledStart
            ? new Date(data.scheduledStart)
            : existing.scheduledStart;

        const end = data.scheduledEnd
            ? new Date(data.scheduledEnd)
            : existing.scheduledEnd;

        if (end <= start) {
            throw createError('Appointment end time must be after start time.');
        }

        // Only a changed time has to be in the future; notes, reason and
        // department can still be corrected on an appointment that has begun.
        if (timeChanged && start <= new Date()) {
            throw createError('Appointment must be scheduled in the future.');
        }

        if (data.departmentId) {
            await validateDepartment(tx, data.departmentId);
        }

        if (timeChanged) {
            await validateDoctor(tx, existing.doctorId);

            await checkDoctorConflict(
                tx,
                existing.doctorId,
                start,
                end,
                id
            );
        }

        // Explicit field list: nothing else can be written through this route.
        const changes = {};

        for (const field of ['type', 'departmentId', 'reason', 'notes']) {
            if (data[field] !== undefined) changes[field] = data[field];
        }

        return tx.appointment.update({
            where: { id },
            data: {
                ...changes,
                scheduledStart: start,
                scheduledEnd: end
            },
            include: appointmentInclude
        });
    }));
}

async function cancelAppointment(id, cancelReason, userId) {
    return prisma.$transaction(async tx => {
        const existing = await tx.appointment.findUnique({
            where: { id }
        });

        if (!existing) {
            throw createError('Appointment not found.', 404);
        }

        if (!['SCHEDULED', 'CHECKED_IN'].includes(existing.status)) {
            throw createError(
                'This appointment cannot be cancelled.',
                409
            );
        }

        const updated = await tx.appointment.update({
            where: { id },
            data: {
                status: 'CANCELLED',
                cancelledAt: new Date(),
                cancelReason
            },
            include: appointmentInclude
        });

        await tx.appointmentStatusHistory.create({
            data: {
                appointmentId: id,
                fromStatus: existing.status,
                toStatus: 'CANCELLED',
                reason: cancelReason,
                changedById: userId
            }
        });

        return updated;
    });
}

async function rescheduleAppointment(id, data, userId) {
    const start = new Date(data.scheduledStart);
    const end = new Date(data.scheduledEnd);

    if (start <= new Date() || end <= start) {
        throw createError('Please provide a valid future appointment time.');
    }

    return mapSlotConflict(() => prisma.$transaction(async tx => {
        const ref = await tx.appointment.findUnique({
            where: { id },
            select: { doctorId: true }
        });

        if (!ref) {
            throw createError('Appointment not found.', 404);
        }

        await lockDoctor(tx, ref.doctorId);

        const existing = await tx.appointment.findUnique({
            where: { id }
        });

        if (existing.status !== 'SCHEDULED') {
            throw createError(
                'Only scheduled appointments can be rescheduled.',
                409
            );
        }

        await validatePatient(tx, existing.patientId);
        await validateDoctor(tx, existing.doctorId);

        await checkDoctorConflict(
            tx,
            existing.doctorId,
            start,
            end,
            id
        );

        const appointmentNumber = await generateAppointmentNumber(tx, start);

        // Release the old slot first so the new booking may reuse its start time.
        await tx.appointment.update({
            where: { id },
            data: { status: 'RESCHEDULED' }
        });

        const newAppointment = await tx.appointment.create({
            data: {
                appointmentNumber,
                patientId: existing.patientId,
                doctorId: existing.doctorId,
                originalDoctorId: existing.originalDoctorId,
                departmentId: existing.departmentId,
                type: existing.type,
                status: 'SCHEDULED',
                scheduledStart: start,
                scheduledEnd: end,
                reason: data.reason || existing.reason,
                notes: existing.notes,
                createdById: userId,
                rescheduledFromId: existing.id,
                statusHistory: {
                    create: {
                        fromStatus: null,
                        toStatus: 'SCHEDULED',
                        reason: 'Rescheduled appointment',
                        changedById: userId
                    }
                }
            },
            include: appointmentInclude
        });

        await tx.appointmentStatusHistory.create({
            data: {
                appointmentId: id,
                fromStatus: existing.status,
                toStatus: 'RESCHEDULED',
                reason: `Rescheduled to ${appointmentNumber}`,
                changedById: userId
            }
        });

        return newAppointment;
    }));
}

async function updateAppointmentStatus(id, status, reason, userId) {
    const allowedTransitions = {
        SCHEDULED: ['CHECKED_IN', 'NO_SHOW'],
        CHECKED_IN: ['IN_CONSULTATION', 'NO_SHOW'],
        IN_CONSULTATION: ['COMPLETED']
    };

    return prisma.$transaction(async tx => {
        const existing = await tx.appointment.findUnique({
            where: { id }
        });

        if (!existing) {
            throw createError('Appointment not found.', 404);
        }

        if (!allowedTransitions[existing.status]?.includes(status)) {
            throw createError(
                `Cannot change appointment from ${existing.status} to ${status}.`,
                409
            );
        }

        // A patient cannot be a no-show before the appointment has started.
        if (status === 'NO_SHOW' && existing.scheduledStart > new Date()) {
            throw createError(
                'An appointment cannot be marked no-show before its start time.',
                409
            );
        }

        const updated = await tx.appointment.update({
            where: { id },
            data: { status },
            include: appointmentInclude
        });

        await tx.appointmentStatusHistory.create({
            data: {
                appointmentId: id,
                fromStatus: existing.status,
                toStatus: status,
                reason: reason || null,
                changedById: userId
            }
        });

        return updated;
    });
}

async function getAvailableDoctors() {
    return prisma.doctorProfile.findMany({
        where: {
            acceptsAppointments: true,
            employee: {
                status: 'ACTIVE',
                archivedAt: null
            }
        },
        include: {
            employee: {
                select: {
                    id: true,
                    employeeCode: true,
                    firstName: true,
                    lastName: true,
                    departmentId: true,
                    department: true
                }
            },
            schedules: {
                where: { isActive: true }
            }
        },
        orderBy: {
            employee: {
                firstName: 'asc'
            }
        }
    });
}

module.exports = {
    getAppointmentRef,
    createAppointment,
    createAppointmentInTx,
    mapSlotConflict,
    getAppointments,
    getAppointmentById,
    patientMatchesFilter,
    getAppointmentPrescriptionSheet,
    getAppointmentPrescriptionSheet,
    updateAppointment,
    cancelAppointment,
    rescheduleAppointment,
    updateAppointmentStatus,
    getAvailableDoctors
};
