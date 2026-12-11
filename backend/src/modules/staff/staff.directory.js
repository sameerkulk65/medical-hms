const prisma = require('../../config/database');
const { z } = require('zod');
const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { parse } = require('../../utils/parse');
const {
    NAME_PATTERN,
    PHONE_10_PATTERN,
    GMAIL_PATTERN,
    NAME_MESSAGE,
    PHONE_10_MESSAGE,
    GMAIL_MESSAGE
} = require('../../utils/validation-rules');

// Read-only doctor and nurse directory for roles that hold doctors:read or
// nurses:read (clinical staff, reception) but not staff:read. Contact details
// are included only for callers who also hold staff:read.

const READ_KEY = { DOCTOR: 'doctors:read', NURSE: 'nurses:read' };

function has(user, key) {
    return user.permissions.some(item => item.key === key);
}

function present(employee, includeContact) {
    const doctor = employee.doctorProfile;
    const nurse = employee.nurseProfile;

    return {
        id: employee.id,
        employeeCode: employee.employeeCode,
        type: employee.type,
        firstName: employee.firstName,
        lastName: employee.lastName,
        status: employee.status,
        qualification: employee.qualification,
        department: employee.department
            ? { id: employee.department.id, name: employee.department.name }
            : null,
        joiningDate: employee.joiningDate,
        ...(includeContact ? { email: employee.email, phone: employee.phone } : {}),
        doctor: doctor
            ? {
                specialization: doctor.specialization,
                experienceYears: doctor.experienceYears,
                consultationFee: doctor.consultationFee,
                opdRoom: doctor.opdRoom,
                bio: doctor.bio,
                acceptsAppointments: doctor.acceptsAppointments,
                schedules: (doctor.schedules || []).map(item => ({
                    dayOfWeek: item.dayOfWeek,
                    startTime: item.startTime,
                    endTime: item.endTime,
                    slotMinutes: item.slotMinutes
                }))
            }
            : null,
        nurse: nurse
            ? {
                nursingQualification: nurse.nursingQualification,
                experienceYears: nurse.experienceYears,
                availableShifts: Array.isArray(nurse.availableShifts)
                    ? nurse.availableShifts
                    : []
            }
            : null
    };
}

const include = {
    department: true,
    doctorProfile: {
        include: {
            schedules: {
                where: { isActive: true }
            }
        }
    },
    nurseProfile: true
};

async function list(req, res) {
    const type = String(req.query.type || '').toUpperCase();

    if (!READ_KEY[type]) {
        throw new HttpError(400, 'type must be DOCTOR or NURSE.');
    }

    if (!has(req.user, READ_KEY[type])) {
        throw new HttpError(403, 'You do not have permission to perform this action.');
    }

    const search = String(req.query.search || '').trim().slice(0, 100);

    const where = {
        type,
        archivedAt: null,
        ...(search
            ? {
                OR: [
                    { firstName: { contains: search } },
                    { lastName: { contains: search } },
                    { employeeCode: { contains: search } },
                    ...(type === 'DOCTOR'
                        ? [{ doctorProfile: { specialization: { contains: search } } }]
                        : [])
                ]
            }
            : {})
    };

    const rows = await prisma.employee.findMany({
        where,
        include,
        orderBy: [
            { firstName: 'asc' },
            { lastName: 'asc' }
        ],
        take: 500
    });

    res.json({
        success: true,
        data: rows.map(row => present(row, has(req.user, 'staff:read')))
    });
}

async function profile(req, res) {
    const employee = await prisma.employee.findFirst({
        where: {
            id: req.params.id,
            archivedAt: null,
            type: { in: ['DOCTOR', 'NURSE'] }
        },
        include
    });

    if (!employee || !has(req.user, READ_KEY[employee.type])) {
        throw new HttpError(404, 'Staff member not found.');
    }

    res.json({
        success: true,
        data: present(employee, has(req.user, 'staff:read'))
    });
}

// -----------------------------------------------------------------------------
// Doctor / Nurse employment status
// Employment status is separate from login account activation.
// -----------------------------------------------------------------------------

const employmentStatusSchema = z.object({
    status: z.enum(['ACTIVE', 'ON_LEAVE'])
}).strict();

async function updateEmploymentStatus(req, res) {
    const { status } = parse(employmentStatusSchema, req.body);

    const result = await prisma.$transaction(async tx => {
        const employee = await tx.employee.findFirst({
            where: {
                id: req.params.id,
                type: { in: ['DOCTOR', 'NURSE'] },
                archivedAt: null
            },
            select: {
                id: true,
                firstName: true,
                lastName: true,
                status: true
            }
        });

        if (!employee) {
            throw new HttpError(404, 'Doctor or nurse not found.');
        }

        // Avoid creating duplicate history records when the status is unchanged.
        if (employee.status === status) {
            return {
                id: employee.id,
                status: employee.status,
                name: `${employee.firstName} ${employee.lastName}`,
                changed: false
            };
        }

        const updated = await tx.employee.update({
            where: { id: employee.id },
            data: { status },
            select: {
                id: true,
                status: true
            }
        });

        // Preserve the employment history of every status change.
        await tx.employmentHistory.create({
            data: {
                employeeId: employee.id,
                event: 'STATUS_CHANGE',
                fromStatus: employee.status,
                toStatus: status,
                effectiveDate: new Date(),
                reason: 'Employment status updated by administrator',
                changedById: req.user.id
            }
        });

        return {
            ...updated,
            name: `${employee.firstName} ${employee.lastName}`,
            changed: true
        };
    }, {
        maxWait: 10000,
        timeout: 20000
    });

    if (result.changed) {
        recordAudit({
            req,
            action: 'STAFF_STATUS_UPDATE',
            entityType: 'Employee',
            entityId: result.id,
            summary: `${result.name}: employment status changed to ${result.status}`
        });
    }

    res.json({
        success: true,
        message: result.changed
            ? 'Employment status updated.'
            : 'Employment status is unchanged.',
        data: {
            id: result.id,
            status: result.status
        }
    });
}

// -----------------------------------------------------------------------------
// Doctor availability schedule
// -----------------------------------------------------------------------------

const time = z.string().regex(
    /^([01][0-9]|2[0-3]):[0-5][0-9]$/,
    'Use HH:MM (24-hour)'
);

const scheduleSchema = z.object({
    schedules: z.array(
        z.object({
            dayOfWeek: z.coerce.number().int().min(0).max(6),
            startTime: time,
            endTime: time,
            slotMinutes: z.coerce.number().int().min(5).max(120).default(15)
        }).refine(
            item => item.endTime > item.startTime,
            {
                message: 'End time must be after start time',
                path: ['endTime']
            }
        )
    ).max(50)
});

async function setSchedule(req, res) {
    const { schedules } = parse(scheduleSchema, req.body);

    const doctor = await prisma.doctorProfile.findUnique({
        where: { employeeId: req.params.id },
        select: { employeeId: true }
    });

    if (!doctor) {
        throw new HttpError(404, 'Doctor not found.');
    }

    const keys = new Set(
        schedules.map(item => item.dayOfWeek + '|' + item.startTime)
    );

    if (keys.size !== schedules.length) {
        throw new HttpError(
            400,
            'Two availability slots start at the same time on the same day.'
        );
    }

    await prisma.$transaction(async tx => {
        await tx.doctorSchedule.updateMany({
            where: { doctorId: doctor.employeeId },
            data: { isActive: false }
        });

        for (const item of schedules) {
            await tx.doctorSchedule.upsert({
                where: {
                    doctorId_dayOfWeek_startTime: {
                        doctorId: doctor.employeeId,
                        dayOfWeek: item.dayOfWeek,
                        startTime: item.startTime
                    }
                },
                create: {
                    doctorId: doctor.employeeId,
                    ...item,
                    isActive: true
                },
                update: {
                    endTime: item.endTime,
                    slotMinutes: item.slotMinutes,
                    isActive: true
                }
            });
        }
    }, {
        timeout: 20000,
        maxWait: 10000
    });

    recordAudit({
        req,
        action: 'DOCTOR_SCHEDULE_UPDATE',
        entityType: 'DoctorProfile',
        entityId: doctor.employeeId,
        summary: schedules.length + ' availability slot(s) set'
    });

    res.json({
        success: true,
        message: 'Availability updated.'
    });
}

const updateStaffSchema = z.object({
    firstName: z.string().trim().min(2).max(80).regex(NAME_PATTERN, NAME_MESSAGE).optional(),
    lastName: z.string().trim().min(1).max(80).regex(NAME_PATTERN, NAME_MESSAGE).optional(),
    email: z.string().trim().email().max(150).regex(GMAIL_PATTERN, GMAIL_MESSAGE).transform(v => v.toLowerCase()).optional(),
    phone: z.string().trim().regex(PHONE_10_PATTERN, PHONE_10_MESSAGE).optional(),
    departmentId: z.string().uuid().nullable().optional(),
    qualification: z.string().trim().max(200).nullable().optional(),
    experienceYears: z.coerce.number().int().min(0).max(70).optional(),
    specialization: z.string().trim().min(2).max(150).optional(),
    opdRoom: z.string().trim().max(50).nullable().optional(),
    consultationFee: z.coerce.number().min(0).max(1000000).optional(),
    acceptsAppointments: z.boolean().optional(),
    bio: z.string().trim().max(2000).nullable().optional(),
    nursingQualification: z.string().trim().max(200).nullable().optional(),
    availableShifts: z.array(z.enum(['MORNING', 'EVENING', 'NIGHT'])).optional()
}).strict();

async function updateProfile(req, res) {
    const data = parse(updateStaffSchema, req.body);

    if (Object.keys(data).length === 0) {
        throw new HttpError(400, 'Nothing to update.');
    }

    const employee = await prisma.employee.findFirst({
        where: { id: req.params.id, type: { in: ['DOCTOR', 'NURSE'] }, archivedAt: null },
        include: { doctorProfile: true, nurseProfile: true }
    });

    if (!employee) {
        throw new HttpError(404, 'Doctor or nurse not found.');
    }

    if (data.departmentId) {
        const dept = await prisma.department.findFirst({
            where: { id: data.departmentId, isActive: true },
            select: { id: true }
        });

        if (!dept) throw new HttpError(404, 'Selected department was not found.');
    }

    const empData = {};

    if (data.firstName !== undefined) empData.firstName = data.firstName;
    if (data.lastName !== undefined) empData.lastName = data.lastName;
    if (data.email !== undefined) empData.email = data.email;
    if (data.phone !== undefined) empData.phone = data.phone;
    if (data.departmentId !== undefined) empData.departmentId = data.departmentId;
    if (data.qualification !== undefined) empData.qualification = data.qualification || null;

    let updated;

    try {
        updated = await prisma.$transaction(async tx => {
            if (Object.keys(empData).length > 0) {
                await tx.employee.update({ where: { id: employee.id }, data: empData });
            }

            if (employee.type === 'DOCTOR' && employee.doctorProfile) {
                const docData = {};

                if (data.experienceYears !== undefined) docData.experienceYears = data.experienceYears;
                if (data.specialization !== undefined) docData.specialization = data.specialization;
                if (data.opdRoom !== undefined) docData.opdRoom = data.opdRoom || null;
                if (data.consultationFee !== undefined) docData.consultationFee = data.consultationFee;
                if (data.acceptsAppointments !== undefined) docData.acceptsAppointments = data.acceptsAppointments;
                if (data.bio !== undefined) docData.bio = data.bio || null;

                if (Object.keys(docData).length > 0) {
                    await tx.doctorProfile.update({ where: { employeeId: employee.id }, data: docData });
                }
            } else if (employee.type === 'NURSE' && employee.nurseProfile) {
                const nurseData = {};

                if (data.experienceYears !== undefined) nurseData.experienceYears = data.experienceYears;
                if (data.nursingQualification !== undefined || data.qualification !== undefined) {
                    const q = data.nursingQualification !== undefined ? data.nursingQualification : data.qualification;

                    nurseData.nursingQualification = q || null;
                }
                if (data.availableShifts !== undefined) nurseData.availableShifts = data.availableShifts;

                if (Object.keys(nurseData).length > 0) {
                    await tx.nurseProfile.update({ where: { employeeId: employee.id }, data: nurseData });
                }
            }

            return tx.employee.findUnique({ where: { id: employee.id }, include });
        });
    } catch (error) {
        if (error && error.code === 'P2002') {
            throw new HttpError(409, 'Another staff member already uses this email address.');
        }

        throw error;
    }

    recordAudit({
        req,
        action: 'STAFF_PROFILE_UPDATE',
        entityType: 'Employee',
        entityId: updated.id,
        summary: `${updated.firstName} ${updated.lastName}: profile updated (${Object.keys(data).join(', ')})`
    });

    res.json({
        success: true,
        message: 'Staff profile updated.',
        data: present(updated, true)
    });
}

module.exports = {
    list,
    profile,
    updateProfile,
    setSchedule,
    updateEmploymentStatus
};
