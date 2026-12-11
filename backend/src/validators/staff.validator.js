const { z } = require('zod');
const {
    NAME_PATTERN,
    PHONE_10_PATTERN,
    GMAIL_PATTERN,
    NAME_MESSAGE,
    PHONE_10_MESSAGE,
    GMAIL_MESSAGE
} = require('../utils/validation-rules');

const today = () => new Date().toISOString().slice(0, 10);

const commonStaffFields = {
    firstName: z.string().trim().min(2).max(80).regex(NAME_PATTERN, NAME_MESSAGE),
    lastName: z.string().trim().min(1).max(80).regex(NAME_PATTERN, NAME_MESSAGE),
    email: z.string()
        .trim()
        .email()
        .max(150)
        .regex(GMAIL_PATTERN, GMAIL_MESSAGE)
        .transform(value => value.toLowerCase()),
    phone: z.string()
        .trim()
        .regex(PHONE_10_PATTERN, PHONE_10_MESSAGE),
    gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'])
        .optional(),
    dateOfBirth: z.string()
        .date()
        .refine(value => value >= '1900-01-01', 'Date of birth is too early')
        .refine(value => value <= today(), 'Date of birth cannot be in the future')
        .optional(),
    address: z.string().trim().max(500).optional(),
    qualification: z.string().trim().max(200).optional(),
    departmentId: z.string().uuid().optional(),
    joiningDate: z.string()
        .date()
        .refine(value => value >= '1950-01-01', 'Joining date is too early'),
    status: z.enum([
        'ACTIVE',
        'ON_LEAVE',
        'INACTIVE',
        'RESIGNED',
        'SUSPENDED'
    ]).default('ACTIVE')
};

const doctorSchema = z.object({
    ...commonStaffFields,
    employeeType: z.literal('DOCTOR'),
    specialization: z.string().trim().min(2).max(150),
    medicalRegistrationNumber: z.string().trim().min(2).max(100),
    registrationCouncil: z.string().trim().max(150).optional(),
    opdRoom: z.string().trim().max(50).optional(),
    consultationFee: z.number().min(0).default(0),
    experienceYears: z.number().int().min(0).max(70).default(0),
    bio: z.string().trim().max(2000).optional()
});

const nurseSchema = z.object({
    ...commonStaffFields,
    employeeType: z.literal('NURSE'),
    nursingQualification: z.string().trim().max(200).optional(),
    nursingRegistrationNumber: z.string().trim().max(100).optional(),
    experienceYears: z.number().int().min(0).max(70).default(0),
    availableShifts: z.array(
        z.enum(['MORNING', 'EVENING', 'NIGHT'])
    ).default([])
});

const createStaffSchema = z.discriminatedUnion('employeeType', [
    doctorSchema,
    nurseSchema
]);

module.exports = {
    createStaffSchema
};