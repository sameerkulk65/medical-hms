const prisma = require('../../config/database');
const { z } = require('zod');
const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { parse } = require('../../utils/parse');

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
        department: employee.department ? { id: employee.department.id, name: employee.department.name } : null,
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
                availableShifts: nurse.availableShifts
            }
            : null
    };
}

const include = {
    department: true,
    doctorProfile: { include: { schedules: { where: { isActive: true } } } },
    nurseProfile: true
};

async function list(req, res) {
    const type = String(req.query.type || '').toUpperCase();

    if (!READ_KEY[type]) throw new HttpError(400, 'type must be DOCTOR or NURSE.');
    if (!has(req.user, READ_KEY[type])) throw new HttpError(403, 'You do not have permission to perform this action.');

    const search = String(req.query.search || '').trim().slice(0, 100);
    const where = {
        type,
        archivedAt: null,
        ...(search
            ? {
                OR: [
                    { firstName: { contains: search, mode: 'insensitive' } },
                    { lastName: { contains: search, mode: 'insensitive' } },
                    { employeeCode: { contains: search, mode: 'insensitive' } },
                    ...(type === 'DOCTOR' ? [{ doctorProfile: { specialization: { contains: search, mode: 'insensitive' } } }] : [])
                ]
            }
            : {})
    };

    const rows = await prisma.employee.findMany({
        where,
        include,
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
        take: 500
    });

    res.json({ success: true, data: rows.map(row => present(row, has(req.user, 'staff:read'))) });
}

async function profile(req, res) {
    const employee = await prisma.employee.findFirst({
        where: { id: req.params.id, archivedAt: null, type: { in: ['DOCTOR', 'NURSE'] } },
        include
    });

    if (!employee || !has(req.user, READ_KEY[employee.type])) {
        throw new HttpError(404, 'Staff member not found.');
    }

    res.json({ success: true, data: present(employee, has(req.user, 'staff:read')) });
}

const time = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use HH:MM (24-hour)');

const scheduleSchema = z.object({
    schedules: z.array(z.object({
        dayOfWeek: z.coerce.number().int().min(0).max(6),
        startTime: time,
        endTime: time,
        slotMinutes: z.coerce.number().int().min(5).max(120).default(15)
    }).refine(item => item.endTime > item.startTime, { message: 'End time must be after start time', path: ['endTime'] })).max(50)
});

async function setSchedule(req, res) {
    const { schedules } = parse(scheduleSchema, req.body);
    const doctor = await prisma.doctorProfile.findUnique({ where: { employeeId: req.params.id }, select: { employeeId: true } });

    if (!doctor) throw new HttpError(404, 'Doctor not found.');

    const keys = new Set(schedules.map(item => item.dayOfWeek + '|' + item.startTime));

    if (keys.size !== schedules.length) throw new HttpError(400, 'Two availability slots start at the same time on the same day.');

    await prisma.$transaction(async tx => {
        await tx.doctorSchedule.updateMany({ where: { doctorId: doctor.employeeId }, data: { isActive: false } });

        for (const item of schedules) {
            await tx.doctorSchedule.upsert({
                where: { doctorId_dayOfWeek_startTime: { doctorId: doctor.employeeId, dayOfWeek: item.dayOfWeek, startTime: item.startTime } },
                create: { doctorId: doctor.employeeId, ...item, isActive: true },
                update: { endTime: item.endTime, slotMinutes: item.slotMinutes, isActive: true }
            });
        }
    }, { timeout: 20000, maxWait: 10000 });

    recordAudit({ req, action: 'DOCTOR_SCHEDULE_UPDATE', entityType: 'DoctorProfile', entityId: doctor.employeeId, summary: schedules.length + ' availability slot(s) set' });
    res.json({ success: true, message: 'Availability updated.' });
}

module.exports = { list, profile, setSchedule };
