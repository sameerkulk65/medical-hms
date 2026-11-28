const { z } = require('zod');

const optionalText = (maxLength) =>
    z.string()
        .trim()
        .max(maxLength)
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

    dateOfBirth: z.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
        .optional()
        .or(z.literal('')),

    gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'])
        .optional(),

    bloodGroup: z.enum([
        'A_POS', 'A_NEG',
        'B_POS', 'B_NEG',
        'AB_POS', 'AB_NEG',
        'O_POS', 'O_NEG',
        'UNKNOWN'
    ]).optional(),

    phone: optionalText(20),

    email: z.union([
        z.string().trim().email().max(254),
        z.literal('')
    ]).optional(),

    address: optionalText(500),
    emergencyContactName: optionalText(120),
    emergencyContactPhone: optionalText(20),
    allergies: optionalText(2000)
});

const patientUpdateSchema = patientCreateSchema
    .partial()
    .refine(
        data => Object.keys(data).length > 0,
        'Provide at least one field to update'
    );

module.exports = {
    patientCreateSchema,
    patientUpdateSchema
};