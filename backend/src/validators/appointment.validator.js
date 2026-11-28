const { z } = require('zod');

const appointmentTypes = [
    'CONSULTATION',
    'FOLLOW_UP',
    'PROCEDURE',
    'TELECONSULTATION'
];

const appointmentStatuses = [
    'SCHEDULED',
    'CHECKED_IN',
    'IN_CONSULTATION',
    'COMPLETED',
    'CANCELLED',
    'NO_SHOW',
    'RESCHEDULED'
];

const MIN_DURATION_MS = 5 * 60 * 1000;
const MAX_DURATION_MS = 12 * 60 * 60 * 1000;

function durationOk(start, end) {
    const length = new Date(end) - new Date(start);

    return length >= MIN_DURATION_MS && length <= MAX_DURATION_MS;
}

const endAfterStart = {
    check: data => new Date(data.scheduledEnd) > new Date(data.scheduledStart),
    options: {
        message: 'Appointment end time must be after start time.',
        path: ['scheduledEnd']
    }
};

const sensibleDuration = {
    check: data => durationOk(data.scheduledStart, data.scheduledEnd),
    options: {
        message: 'Appointment must last between 5 minutes and 12 hours.',
        path: ['scheduledEnd']
    }
};

const createAppointmentSchema = z.object({
    patientId: z.string().uuid(),
    doctorId: z.string().uuid(),
    departmentId: z.string().uuid().optional().nullable(),
    type: z.enum(appointmentTypes).default('CONSULTATION'),
    scheduledStart: z.string().datetime(),
    scheduledEnd: z.string().datetime(),
    reason: z.string().trim().max(500).optional().nullable(),
    notes: z.string().trim().max(2000).optional().nullable()
})
    .refine(endAfterStart.check, endAfterStart.options)
    .refine(sensibleDuration.check, sensibleDuration.options);

const updateAppointmentSchema = z.object({
    type: z.enum(appointmentTypes).optional(),
    scheduledStart: z.string().datetime().optional(),
    scheduledEnd: z.string().datetime().optional(),
    departmentId: z.string().uuid().optional().nullable(),
    reason: z.string().trim().max(500).optional().nullable(),
    notes: z.string().trim().max(2000).optional().nullable()
}).refine(
    data => {
        if (data.scheduledStart && data.scheduledEnd) {
            return new Date(data.scheduledEnd) > new Date(data.scheduledStart);
        }
        return true;
    },
    endAfterStart.options
).refine(
    data => {
        if (data.scheduledStart && data.scheduledEnd) {
            return durationOk(data.scheduledStart, data.scheduledEnd);
        }
        return true;
    },
    sensibleDuration.options
);

const cancelAppointmentSchema = z.object({
    cancelReason: z.string().trim().min(3).max(500)
});

const rescheduleAppointmentSchema = z.object({
    scheduledStart: z.string().datetime(),
    scheduledEnd: z.string().datetime(),
    reason: z.string().trim().max(500).optional().nullable()
})
    .refine(endAfterStart.check, endAfterStart.options)
    .refine(sensibleDuration.check, sensibleDuration.options);

const updateStatusSchema = z.object({
    status: z.enum([
        'CHECKED_IN',
        'IN_CONSULTATION',
        'COMPLETED',
        'NO_SHOW'
    ]),
    reason: z.string().trim().max(500).optional().nullable()
});

// Accepts a full ISO timestamp or a plain YYYY-MM-DD date.
const dateFilter = z.string()
    .trim()
    .refine(
        value => /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2}))?$/.test(value) &&
            !Number.isNaN(new Date(value).getTime()),
        'Enter a valid date'
    );

const listAppointmentsQuerySchema = z.object({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(10),
    search: z.string().trim().max(100).optional(),
    status: z.enum(appointmentStatuses).optional(),
    doctorId: z.string().uuid().optional(),
    patientId: z.string().uuid().optional(),
    from: dateFilter.optional(),
    to: dateFilter.optional()
}).refine(
    data => !data.from || !data.to || new Date(data.from) <= new Date(data.to),
    { message: '"from" must not be after "to".', path: ['to'] }
);

module.exports = {
    createAppointmentSchema,
    updateAppointmentSchema,
    cancelAppointmentSchema,
    rescheduleAppointmentSchema,
    updateStatusSchema,
    listAppointmentsQuerySchema
};
