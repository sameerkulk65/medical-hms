const crypto = require('crypto');
const prisma = require('../../config/database');

// Generate a unique employee code
async function generateEmployeeCode(tx) {
    for (let attempt = 0; attempt < 5; attempt++) {
        const code = `EMP-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

        const existing = await tx.employee.findUnique({
            where: { employeeCode: code },
            select: { id: true }
        });

        if (!existing) return code;
    }

    throw new Error('Unable to generate employee ID. Please try again.');
}

// Register a doctor or nurse
async function createStaff(data, userId) {
    return prisma.$transaction(
        async (tx) => {
            const employeeCode = await generateEmployeeCode(tx);

            if (data.departmentId) {
                const department = await tx.department.findFirst({
                    where: {
                        id: data.departmentId,
                        isActive: true
                    }
                });

                if (!department) {
                    const error = new Error('Selected department is unavailable.');
                    error.status = 400;
                    throw error;
                }
            }

            const existingEmail = await tx.employee.findUnique({
                where: { email: data.email }
            });

            if (existingEmail) {
                const error = new Error('An employee with this email already exists.');
                error.status = 409;
                throw error;
            }

            if (data.employeeType === 'DOCTOR') {
                const existingRegistration = await tx.doctorProfile.findUnique({
                    where: {
                        medicalRegistrationNumber: data.medicalRegistrationNumber
                    },
                    select: { employeeId: true }
                });

                if (existingRegistration) {
                    const error = new Error(
                        'A doctor with this medical registration number already exists.'
                    );
                    error.status = 409;
                    throw error;
                }
            } else if (data.nursingRegistrationNumber) {
                const existingRegistration = await tx.nurseProfile.findUnique({
                    where: {
                        nursingRegistrationNumber: data.nursingRegistrationNumber
                    },
                    select: { employeeId: true }
                });

                if (existingRegistration) {
                    const error = new Error(
                        'A nurse with this registration number already exists.'
                    );
                    error.status = 409;
                    throw error;
                }
            }

            const joiningDate = new Date(
                `${data.joiningDate}T00:00:00.000Z`
            );

            const employee = await tx.employee.create({
                data: {
                    employeeCode,
                    type: data.employeeType,
                    firstName: data.firstName,
                    lastName: data.lastName,
                    email: data.email,
                    phone: data.phone,
                    gender: data.gender || 'UNDISCLOSED',
                    dateOfBirth: data.dateOfBirth
                        ? new Date(`${data.dateOfBirth}T00:00:00.000Z`)
                        : null,
                    address: data.address || null,
                    qualification: data.qualification || null,
                    departmentId: data.departmentId || null,
                    joiningDate,
                    status: data.status || 'ACTIVE'
                }
            });

            if (data.employeeType === 'DOCTOR') {
                await tx.doctorProfile.create({
                    data: {
                        employeeId: employee.id,
                        specialization: data.specialization,
                        medicalRegistrationNumber: data.medicalRegistrationNumber,
                        registrationCouncil: data.registrationCouncil || null,
                        opdRoom: data.opdRoom || null,
                        consultationFee: data.consultationFee,
                        experienceYears: data.experienceYears,
                        bio: data.bio || null
                    }
                });
            } else {
                await tx.nurseProfile.create({
                    data: {
                        employeeId: employee.id,
                        nursingQualification: data.nursingQualification || null,
                        nursingRegistrationNumber: data.nursingRegistrationNumber || null,
                        experienceYears: data.experienceYears,
                        availableShifts: data.availableShifts
                    }
                });
            }

            await tx.employmentHistory.create({
                data: {
                    employeeId: employee.id,
                    event: 'JOINED',
                    toStatus: employee.status,
                    toDepartmentId: employee.departmentId,
                    effectiveDate: joiningDate,
                    reason: 'Initial staff registration',
                    changedById: userId
                }
            });

            return tx.employee.findUnique({
                where: { id: employee.id },
                include: {
                    department: true,
                    doctorProfile: true,
                    nurseProfile: true
                }
            });
        },
        {
            maxWait: 10000,
            timeout: 20000
        }
    );
}

// Get doctors and nurses
async function getStaff() {
    return prisma.employee.findMany({
        where: {
            type: { in: ['DOCTOR', 'NURSE'] },
            archivedAt: null
        },
        include: {
            department: true,
            doctorProfile: true,
            nurseProfile: true
        },
        orderBy: {
            createdAt: 'desc'
        }
    });
}

// Get active departments
async function getDepartments() {
    return prisma.department.findMany({
        where: {
            isActive: true
        },
        select: {
            id: true,
            code: true,
            name: true
        },
        orderBy: {
            name: 'asc'
        }
    });
}

// Create or reactivate a hospital department
async function createDepartment(name) {
    const trimmed = String(name || '').trim();

    if (trimmed.length < 2) {
        const error = new Error('Department name must be at least 2 characters.');
        error.status = 400;
        throw error;
    }

    const existing = await prisma.department.findFirst({
        where: { name: trimmed }
    });

    if (existing) {
        if (!existing.isActive) {
            return prisma.department.update({
                where: { id: existing.id },
                data: { isActive: true },
                select: { id: true, code: true, name: true }
            });
        }

        return { id: existing.id, code: existing.code, name: existing.name };
    }

    const prefix = trimmed.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 5) || 'DEPT';

    for (let attempt = 0; attempt < 5; attempt++) {
        const code = attempt === 0 ? prefix : `${prefix}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const clash = await prisma.department.findUnique({ where: { code }, select: { id: true } });

        if (!clash) {
            return prisma.department.create({
                data: { code, name: trimmed, isActive: true },
                select: { id: true, code: true, name: true }
            });
        }
    }

    return prisma.department.create({
        data: { code: `DEPT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, name: trimmed, isActive: true },
        select: { id: true, code: true, name: true }
    });
}

module.exports = {
    createStaff,
    getStaff,
    getDepartments,
    createDepartment
};