const { z } = require('zod');

const optionalText = (maxLength) =>
    z.string()
        .trim()
        .max(maxLength)
        .optional()
        .or(z.literal(''));

const PHONE_PATTERN = /^\+?[0-9][0-9\s\-()]{5,19}$/;

const optionalPhone = z.string()
    .trim()
    .regex(PHONE_PATTERN, 'Enter a valid phone number')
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
        .max(80),

    lastName: z.string()
        .trim()
        .min(1, 'Last name is required')
        .max(80),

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
            .transform(value => value.toLowerCase()),
        z.literal('')
    ]).optional(),

    address: optionalText(500),
    emergencyContactName: optionalText(120),
    emergencyContactPhone: optionalPhone,
    allergies: optionalText(2000)
});

const patientUpdateSchema = patientCreateSchema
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
