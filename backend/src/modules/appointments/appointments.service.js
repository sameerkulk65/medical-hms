const prisma = require('../../config/database');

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

async function createAppointment(data, userId) {
    const start = new Date(data.scheduledStart);
    const end = new Date(data.scheduledEnd);

    if (start <= new Date()) {
        throw createError('Appointment must be scheduled in the future.');
    }

    return prisma.$transaction(async tx => {
        await validatePatient(tx, data.patientId);
        await validateDoctor(tx, data.doctorId);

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

        const appointment = await tx.appointment.create({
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

        return appointment;
    });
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
                        contains: search,
                        mode: 'insensitive'
                    }
                },
                {
                    patient: {
                        OR: [
                            {
                                firstName: {
                                    contains: search,
                                    mode: 'insensitive'
                                }
                            },
                            {
                                lastName: {
                                    contains: search,
                                    mode: 'insensitive'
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

async function updateAppointment(id, data, userId) {
    return prisma.$transaction(async tx => {
        const existing = await tx.appointment.findUnique({
            where: { id }
        });

        if (!existing) {
            throw createError('Appointment not found.', 404);
        }

        if (!['SCHEDULED'].includes(existing.status)) {
            throw createError(
                'Only scheduled appointments can be edited.',
                409
            );
        }

        const start = data.scheduledStart
            ? new Date(data.scheduledStart)
            : existing.scheduledStart;

        const end = data.scheduledEnd
            ? new Date(data.scheduledEnd)
            : existing.scheduledEnd;

        if (end <= start) {
            throw createError('Appointment end time must be after start time.');
        }

        if (start <= new Date()) {
            throw createError('Appointment must be scheduled in the future.');
        }

        await validateDoctor(tx, existing.doctorId);

        await checkDoctorConflict(
            tx,
            existing.doctorId,
            start,
            end,
            id
        );

        return tx.appointment.update({
            where: { id },
            data: {
                ...data,
                scheduledStart: start,
                scheduledEnd: end,
                updatedAt: new Date()
            },
            include: appointmentInclude
        });
    });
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

    return prisma.$transaction(async tx => {
        const existing = await tx.appointment.findUnique({
            where: { id }
        });

        if (!existing) {
            throw createError('Appointment not found.', 404);
        }

        if (existing.status !== 'SCHEDULED') {
            throw createError(
                'Only scheduled appointments can be rescheduled.',
                409
            );
        }

        await validateDoctor(tx, existing.doctorId);

        await checkDoctorConflict(
            tx,
            existing.doctorId,
            start,
            end,
            id
        );

        const appointmentNumber = await generateAppointmentNumber(tx, start);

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

        await tx.appointment.update({
            where: { id },
            data: { status: 'RESCHEDULED' }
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
    });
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
    createAppointment,
    getAppointments,
    getAppointmentById,
    updateAppointment,
    cancelAppointment,
    rescheduleAppointment,
    updateAppointmentStatus,
    getAvailableDoctors
};
