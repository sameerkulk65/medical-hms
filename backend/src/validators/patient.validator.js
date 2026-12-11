const { z } = require('zod');
const {
    NAME_PATTERN,
    PHONE_10_PATTERN,
    GMAIL_PATTERN,
    NAME_MESSAGE,
    PHONE_10_MESSAGE,
    GMAIL_MESSAGE
} = require('../utils/validation-rules');

const optionalText = (maxLength) =>
    z.string()
        .trim()
        .max(maxLength)
        .optional()
        .or(z.literal(''));

const optionalName = (maxLength) =>
    z.union([
        z.string()
            .trim()
            .min(1)
            .max(maxLength)
            .regex(NAME_PATTERN, NAME_MESSAGE),
        z.literal('')
    ]).optional();

const optionalPhone = z.string()
    .trim()
    .regex(PHONE_10_PATTERN, PHONE_10_MESSAGE)
    .optional()
    .or(z.literal(''));

// YYYY-MM-DD, a real calendar date, not in the future, not before 1900
const dateOfBirthSchema = z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
    .refine(value => {
        const date = new Date(`${value}T00:00:00.000Z`);

        return !Number.isNaN(date.getTime()) &&
            date.toISOString().slice(0, 10) === value;
    }, 'Please enter a valid date of birth')
    .refine(value => value >= '1900-01-01', 'Date of birth is too early')
    .refine(
        value => value <= new Date().toISOString().slice(0, 10),
        'Date of birth cannot be in the future'
    )
    .optional()
    .or(z.literal(''));

const patientCreateSchema = z.object({
    firstName: z.string()
        .trim()
        .min(1, 'First name is required')
        .max(80)
        .regex(NAME_PATTERN, NAME_MESSAGE),

    lastName: z.string()
        .trim()
        .min(1, 'Last name is required')
        .max(80)
        .regex(NAME_PATTERN, NAME_MESSAGE),

    dateOfBirth: dateOfBirthSchema,

    gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'])
        .optional(),

    bloodGroup: z.enum([
        'A_POS', 'A_NEG',
        'B_POS', 'B_NEG',
        'AB_POS', 'AB_NEG',
        'O_POS', 'O_NEG',
        'UNKNOWN'
    ]).optional(),

    phone: optionalPhone,

    email: z.union([
        z.string()
            .trim()
            .email()
            .max(254)
            .regex(GMAIL_PATTERN, GMAIL_MESSAGE)
            .transform(value => value.toLowerCase()),
        z.literal('')
    ]).optional(),

    address: optionalText(500),
    emergencyContactName: optionalName(120),
    emergencyContactPhone: optionalPhone,
    allergies: optionalText(2000),
    appointment: z.object({
        doctorId: z.string().uuid(),
        departmentId: z.string().uuid().optional(),
        type: z.enum(['CONSULTATION', 'FOLLOW_UP', 'PROCEDURE', 'TELECONSULTATION']).default('CONSULTATION'),
        scheduledStart: z.string().datetime(),
        scheduledEnd: z.string().datetime(),
        reason: z.string().trim().max(500).optional()
    }).refine(
        item => new Date(item.scheduledEnd) > new Date(item.scheduledStart),
        { message: 'Appointment end time must be after start time', path: ['scheduledEnd'] }
    ).optional()
});

const patientUpdateSchema = patientCreateSchema
    .omit({ appointment: true })
    .partial()
    .refine(
        data => Object.keys(data).length > 0,
        'Provide at least one field to update'
    );

const patientListQuerySchema = z.object({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(10),
    search: z.string().trim().max(100).default(''),
    filter: z.enum(['ALL', 'RETURNING', 'ADMITTED', 'OUTPATIENT']).default('ALL')
});

module.exports = {
    patientCreateSchema,
    patientUpdateSchema,
    patientListQuerySchema
};
