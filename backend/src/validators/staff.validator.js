const { z } = require('zod');

const commonStaffFields = {
    firstName: z.string().trim().min(2).max(80),
    lastName: z.string().trim().min(1).max(80),
    email: z.string().trim().email().max(150),
    phone: z.string().trim().min(10).max(20),
    gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED'])
        .optional(),
    dateOfBirth: z.string().date().optional(),
    address: z.string().trim().max(500).optional(),
    qualification: z.string().trim().max(200).optional(),
    departmentId: z.string().uuid().optional(),
    joiningDate: z.string().date(),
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