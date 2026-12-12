const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { getHospitalTimeZone, hospitalToday } = require('../../utils/time');

const SHIFT_TIMES = {
    MORNING: { start: '06:00', end: '14:00', label: 'Morning', hours: '06:00 – 14:00' },
    EVENING: { start: '14:00', end: '22:00', label: 'Evening', hours: '14:00 – 22:00' },
    NIGHT: { start: '22:00', end: '06:00', nextDay: true, label: 'Night', hours: '22:00 – 06:00' }
};

function currentShiftInHospital(now = new Date()) {
    const hour = Number(
        new Intl.DateTimeFormat('en-US', {
            timeZone: getHospitalTimeZone(),
            hourCycle: 'h23',
            hour: '2-digit'
        }).format(now)
    );

    if (hour >= 6 && hour < 14) return 'MORNING';
    if (hour >= 14 && hour < 22) return 'EVENING';
    return 'NIGHT';
}

function dateAt(date, time, nextDay = false) {
    const result = new Date(`${date}T${time}:00.000Z`);
    if (nextDay) result.setUTCDate(result.getUTCDate() + 1);
    return result;
}

function shiftWindow(date, type) {
    const shift = SHIFT_TIMES[type];

    return {
        start: dateAt(date, shift.start),
        end: dateAt(date, shift.end, Boolean(shift.nextDay))
    };
}

function overlaps(a, b) {
    return a.start < b.end && b.start < a.end;
}

// LeaveRecord dates are stored at UTC midnight representing inclusive calendar days.
function leaveOverlapsWindow(leave, window) {
    const leaveStart = new Date(leave.startDate);
    const leaveEndExclusive = new Date(new Date(leave.endDate).getTime() + 86400000);
    return leaveStart < window.end && window.start < leaveEndExclusive;
}

function addDays(dateText, days) {
    const dt = new Date(`${dateText}T00:00:00.000Z`);
    dt.setUTCDate(dt.getUTCDate() + days);
    return dt.toISOString().slice(0, 10);
}

function eachDate(from, to) {
    const dates = [];
    const current = new Date(`${from}T00:00:00.000Z`);
    const last = new Date(`${to}T00:00:00.000Z`);

    while (current <= last) {
        dates.push(current.toISOString().slice(0, 10));
        current.setUTCDate(current.getUTCDate() + 1);
    }

    return dates;
}

async function getSchedule(from, to, wardId) {
    const start = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${to}T00:00:00.000Z`);
    end.setUTCDate(end.getUTCDate() + 1);

    const rows = await prisma.shiftAssignment.findMany({
        where: {
            date: { gte: start, lt: end },
            employee: { type: 'NURSE' },
            ...(wardId ? { wardId } : {})
        },
        include: {
            employee: {
                select: {
                    id: true,
                    employeeCode: true,
                    firstName: true,
                    lastName: true,
                    status: true
                }
            },
            ward: {
                select: { id: true, name: true }
            }
        },
        orderBy: [
            { date: 'asc' },
            { shiftType: 'asc' }
        ]
    });

    return rows;
}

async function generateSchedule({
    from,
    to,
    nursesPerShift,
    wardId,
    createdById
}) {
    const dates = eachDate(from, to);
    const shifts = Object.keys(SHIFT_TIMES);

    const nurses = await prisma.employee.findMany({
    where: {
        type: 'NURSE',
        status: 'ACTIVE',
        archivedAt: null
    },
    include: {
        nurseProfile: true
    }
});


    if (!nurses.length) {
        return { created: 0, message: 'No active nurses available.' };
    }

    const profiles = await prisma.nurseWardAssignment.findMany({
        where: {
            fromDate: { lt: new Date(`${to}T23:59:59.999Z`) },
            OR: [
                { toDate: null },
                { toDate: { gte: new Date(`${from}T00:00:00.000Z`) } }
            ]
        }
    });

    const leaves = await prisma.leaveRecord.findMany({
        where: {
            status: 'APPROVED',
            startDate: { lte: new Date(`${to}T23:59:59.999Z`) },
            endDate: { gte: new Date(`${from}T00:00:00.000Z`) }
        }
    });

    const prevDate = addDays(from, -1);
    const existing = await prisma.shiftAssignment.findMany({
        where: {
            status: { not: 'CANCELLED' },
            date: {
                gte: new Date(`${prevDate}T00:00:00.000Z`),
                lte: new Date(`${to}T23:59:59.999Z`)
            },
            employee: { type: 'NURSE' }
        }
    });

    const activeWards = await prisma.ward.findMany({
        where: { isActive: true, ...(wardId ? { id: wardId } : {}) },
        select: { id: true, name: true },
        orderBy: { name: 'asc' }
    });

    const targetWards = activeWards.length ? activeWards : [{ id: null, name: 'General' }];
    const assignments = [...existing];
    const workload = new Map(nurses.map(n => [n.id, existing.filter(s => s.employeeId === n.id).length]));
    const created = [];

    for (const date of dates) {
        for (const shiftType of shifts) {
            const window = shiftWindow(date, shiftType);

            for (const targetWard of targetWards) {
                const alreadyInSlot = assignments.filter(a =>
                    a.status !== 'CANCELLED' &&
                    a.date.toISOString().slice(0, 10) === date &&
                    a.shiftType === shiftType &&
                    (targetWard.id ? a.wardId === targetWard.id : !a.wardId)
                ).length;

                const needed = Math.max(0, nursesPerShift - alreadyInSlot);
                if (needed === 0) continue;

                const isAvailable = (nurse, requirePreference) => {
                    const available = nurse.nurseProfile?.availableShifts;
                    if (Array.isArray(available) && available.length > 0) {
                        if (!available.includes(shiftType)) return false;
                    } else if (requirePreference) {
                        return false;
                    }

                    const onLeave = leaves.some(leave =>
                        leave.employeeId === nurse.id &&
                        leaveOverlapsWindow(leave, window)
                    );
                    if (onLeave) return false;

                    const conflict = assignments.some(assignment => {
                        if (assignment.employeeId !== nurse.id || assignment.status === 'CANCELLED') {
                            return false;
                        }
                        const otherDate = assignment.date.toISOString().slice(0, 10);
                        const otherWindow = shiftWindow(otherDate, assignment.shiftType);
                        return overlaps(window, otherWindow);
                    });

                    return !conflict;
                };

                const assignedWardOf = nurseId => profiles.find(a =>
                    a.nurseId === nurseId &&
                    a.fromDate <= window.start &&
                    (!a.toDate || a.toDate >= window.start)
                );

                // Priority 1: nurses explicitly assigned to this ward matching shift preference
                // Priority 2: nurses with no ward assignment matching shift preference
                // Priority 3: nurses with no shift preference set (newly registered), matching ward or unassigned
                const scoreCandidate = nurse => {
                    const wardAlloc = assignedWardOf(nurse.id);
                    if (targetWard.id && wardAlloc && wardAlloc.wardId !== targetWard.id) return null;

                    const hasPref = Array.isArray(nurse.nurseProfile?.availableShifts) && nurse.nurseProfile.availableShifts.length > 0;
                    const prefOk = isAvailable(nurse, true);
                    const fallbackOk = !hasPref && isAvailable(nurse, false);

                    if (!prefOk && !fallbackOk) return null;

                    const tier = (wardAlloc?.wardId === targetWard.id ? 0 : 2) + (prefOk ? 0 : 1);
                    return { nurse, tier };
                };

                const candidates = nurses
                    .map(scoreCandidate)
                    .filter(Boolean)
                    .sort((a, b) =>
                        a.tier - b.tier ||
                        (workload.get(a.nurse.id) || 0) - (workload.get(b.nurse.id) || 0)
                    )
                    .map(item => item.nurse);

                const selected = candidates.slice(0, needed);

                if (selected.length > 0) {
                    const dayDate = new Date(`${date}T00:00:00.000Z`);
                    const saved = await prisma.$transaction(
                        selected.map(nurse => prisma.shiftAssignment.upsert({
                            where: {
                                employeeId_date_shiftType: {
                                    employeeId: nurse.id,
                                    date: dayDate,
                                    shiftType
                                }
                            },
                            create: {
                                employeeId: nurse.id,
                                date: dayDate,
                                shiftType,
                                wardId: targetWard.id,
                                status: 'SCHEDULED',
                                createdById
                            },
                            update: {
                                wardId: targetWard.id,
                                status: 'SCHEDULED',
                                createdById
                            }
                        }))
                    );

                    for (const assignment of saved) {
                        assignments.push(assignment);
                        created.push(assignment);
                        workload.set(assignment.employeeId, (workload.get(assignment.employeeId) || 0) + 1);
                    }
                }
            }
        }
    }
const diagnostics = {
    activeNurses: nurses.length,
    nursesWithProfile: nurses.filter(n => n.nurseProfile).length,
    nursesWithShiftPreferences: nurses.filter(n =>
        Array.isArray(n.nurseProfile?.availableShifts) &&
        n.nurseProfile.availableShifts.length > 0
    ).length,
    nursesWithWardAssignments: nurses.filter(n =>
        profiles.some(a => a.nurseId === n.id)
    ).length,
    approvedLeaves: leaves.length,
    existingAssignments: existing.length
};

return {
    created: created.length,
    assignments: created,
    diagnostics
};
}

async function getDashboardDutyChart({ dateText, wardId } = {}) {
    const today = hospitalToday().toISOString().slice(0, 10);
    const date = dateText || today;
    const dayStart = new Date(`${date}T00:00:00.000Z`);
    const dayEnd = new Date(`${date}T23:59:59.999Z`);

    const [wards, assignments, wardAssignments, nurses] = await Promise.all([
        prisma.ward.findMany({
            where: { isActive: true, ...(wardId ? { id: wardId } : {}) },
            select: { id: true, code: true, name: true, type: true, floor: true },
            orderBy: { name: 'asc' }
        }),
        prisma.shiftAssignment.findMany({
            where: {
                date: { gte: dayStart, lte: dayEnd },
                status: { not: 'CANCELLED' },
                employee: { type: 'NURSE', archivedAt: null },
                ...(wardId ? { wardId } : {})
            },
            include: {
                employee: {
                    select: {
                        id: true,
                        employeeCode: true,
                        firstName: true,
                        lastName: true,
                        status: true
                    }
                },
                ward: {
                    select: { id: true, code: true, name: true, type: true }
                }
            },
            orderBy: [
                { shiftType: 'asc' },
                { employee: { firstName: 'asc' } },
                { employee: { lastName: 'asc' } }
            ]
        }),
        prisma.nurseWardAssignment.findMany({
            where: {
                fromDate: { lte: dayStart },
                OR: [{ toDate: null }, { toDate: { gt: dayStart } }],
                nurse: { employee: { type: 'NURSE', archivedAt: null } },
                ...(wardId ? { wardId } : {})
            },
            include: {
                nurse: {
                    select: {
                        availableShifts: true,
                        employee: {
                            select: {
                                id: true,
                                employeeCode: true,
                                firstName: true,
                                lastName: true,
                                status: true
                            }
                        }
                    }
                }
            },
            orderBy: [
                { nurse: { employee: { firstName: 'asc' } } },
                { nurse: { employee: { lastName: 'asc' } } }
            ]
        }),
        prisma.employee.findMany({
            where: { type: 'NURSE', status: 'ACTIVE', archivedAt: null },
            select: {
                id: true,
                employeeCode: true,
                firstName: true,
                lastName: true,
                status: true,
                nurseProfile: { select: { availableShifts: true } }
            },
            orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
        })
    ]);

    return {
        date,
        today,
        isToday: date === today,
        currentShift: currentShiftInHospital(),
        shifts: Object.entries(SHIFT_TIMES).map(([key, info]) => ({
            key,
            label: info.label,
            hours: info.hours
        })),
        wards,
        assignments: assignments.map(row => ({
            id: row.id,
            date: row.date.toISOString().slice(0, 10),
            shiftType: row.shiftType,
            status: row.status,
            note: row.note,
            ward: row.ward,
            employee: row.employee
        })),
        wardAssignments: wardAssignments.map(row => ({
            id: row.id,
            wardId: row.wardId,
            nurse: {
                id: row.nurse.employee.id,
                employeeCode: row.nurse.employee.employeeCode,
                firstName: row.nurse.employee.firstName,
                lastName: row.nurse.employee.lastName,
                status: row.nurse.employee.status,
                availableShifts: Array.isArray(row.nurse.availableShifts) ? row.nurse.availableShifts : []
            }
        })),
        nurses: nurses.map(n => ({
            id: n.id,
            employeeCode: n.employeeCode,
            firstName: n.firstName,
            lastName: n.lastName,
            status: n.status,
            availableShifts: Array.isArray(n.nurseProfile?.availableShifts) ? n.nurseProfile.availableShifts : []
        }))
    };
}

async function assignShift({ employeeId, date, shiftType, wardId, note, createdById }) {
    const nurse = await prisma.employee.findUnique({
        where: { id: employeeId },
        select: { id: true, type: true, status: true, archivedAt: true }
    });

    if (!nurse || nurse.archivedAt || nurse.type !== 'NURSE') {
        throw new HttpError(404, 'Nurse not found.');
    }

    if (nurse.status !== 'ACTIVE') {
        throw new HttpError(409, 'Only an active nurse can be scheduled for duty.');
    }

    if (wardId) {
        const ward = await prisma.ward.findUnique({ where: { id: wardId }, select: { id: true, isActive: true } });

        if (!ward || !ward.isActive) {
            throw new HttpError(404, 'Ward not found or not in use.');
        }
    }

    const dayDate = new Date(`${date}T00:00:00.000Z`);
    const targetWindow = shiftWindow(date, shiftType);

    if (typeof prisma.leaveRecord?.findMany === 'function') {
        const leaves = await prisma.leaveRecord.findMany({
            where: {
                employeeId,
                status: 'APPROVED',
                startDate: { lte: targetWindow.end },
                endDate: { gte: dayDate }
            }
        });

        if (leaves.some(leave => leaveOverlapsWindow(leave, targetWindow))) {
            throw new HttpError(409, 'This nurse has approved leave during that shift.');
        }
    }

    const nearby = await prisma.shiftAssignment.findMany({
        where: {
            employeeId,
            status: { not: 'CANCELLED' },
            date: {
                gte: new Date(`${addDays(date, -1)}T00:00:00.000Z`),
                lte: new Date(`${addDays(date, 1)}T23:59:59.999Z`)
            }
        }
    });

    if (nearby.some(item => item.date.toISOString().slice(0, 10) === date && item.shiftType === shiftType)) {
        throw new HttpError(409, 'This nurse is already scheduled for that shift on this date.');
    }

    if (nearby.some(item => overlaps(targetWindow, shiftWindow(item.date.toISOString().slice(0, 10), item.shiftType)))) {
        throw new HttpError(409, 'This shift overlaps with another shift already assigned to this nurse.');
    }

    const existing = await prisma.shiftAssignment.findUnique({
        where: { employeeId_date_shiftType: { employeeId, date: dayDate, shiftType } }
    });

    const data = {
        wardId: wardId || null,
        status: 'SCHEDULED',
        note: note || null,
        createdById
    };

    const row = existing
        ? await prisma.shiftAssignment.update({
            where: { id: existing.id },
            data,
            include: {
                employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, status: true } },
                ward: { select: { id: true, code: true, name: true, type: true } }
            }
        })
        : await prisma.shiftAssignment.create({
            data: { employeeId, date: dayDate, shiftType, ...data },
            include: {
                employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, status: true } },
                ward: { select: { id: true, code: true, name: true, type: true } }
            }
        });

    return row;
}

async function updateShift(id, { status, wardId, note }) {
    const existing = await prisma.shiftAssignment.findUnique({
        where: { id },
        include: { employee: { select: { type: true } } }
    });

    if (!existing || existing.employee?.type !== 'NURSE') {
        throw new HttpError(404, 'Nurse duty shift not found.');
    }

    if (wardId) {
        const ward = await prisma.ward.findUnique({ where: { id: wardId }, select: { id: true, isActive: true } });

        if (!ward || !ward.isActive) {
            throw new HttpError(404, 'Ward not found or not in use.');
        }
    }

    const data = {};

    if (status !== undefined) data.status = status;
    if (wardId !== undefined) data.wardId = wardId;
    if (note !== undefined) data.note = note || null;

    if (!Object.keys(data).length) {
        throw new HttpError(400, 'Nothing to update.');
    }

    return prisma.shiftAssignment.update({
        where: { id },
        data,
        include: {
            employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, status: true } },
            ward: { select: { id: true, code: true, name: true, type: true } }
        }
    });
}

module.exports = {
    getSchedule,
    generateSchedule,
    getDashboardDutyChart,
    assignShift,
    updateShift
};