const { z } = require('zod');

const appointmentTypes = [
    'CONSULTATION',
    'FOLLOW_UP',
    'PROCEDURE',
    'TELECONSULTATION'
];

const createAppointmentSchema = z.object({
    patientId: z.string().uuid(),
    doctorId: z.string().uuid(),
    departmentId: z.string().uuid().optional().nullable(),
    type: z.enum(appointmentTypes).default('CONSULTATION'),
    scheduledStart: z.string().datetime(),
    scheduledEnd: z.string().datetime(),
    reason: z.string().trim().max(500).optional().nullable(),
    notes: z.string().trim().max(2000).optional().nullable()
}).refine(
    data => new Date(data.scheduledEnd) > new Date(data.scheduledStart),
    {
        message: 'Appointment end time must be after start time.',
        path: ['scheduledEnd']
    }
);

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
    {
        message: 'Appointment end time must be after start time.',
        path: ['scheduledEnd']
    }
);

const cancelAppointmentSchema = z.object({
    cancelReason: z.string().trim().min(3).max(500)
});

const rescheduleAppointmentSchema = z.object({
    scheduledStart: z.string().datetime(),
    scheduledEnd: z.string().datetime(),
    reason: z.string().trim().max(500).optional().nullable()
}).refine(
    data => new Date(data.scheduledEnd) > new Date(data.scheduledStart),
    {
        message: 'Appointment end time must be after start time.',
        path: ['scheduledEnd']
    }
);

const updateStatusSchema = z.object({
    status: z.enum([
        'CHECKED_IN',
        'IN_CONSULTATION',
        'COMPLETED',
        'NO_SHOW'
    ]),
    reason: z.string().trim().max(500).optional().nullable()
});

module.exports = {
    createAppointmentSchema,
    updateAppointmentSchema,
    cancelAppointmentSchema,
    rescheduleAppointmentSchema,
    updateStatusSchema
};
