const prisma = require('../../config/database');
const { HttpError } = require('../../utils/http-error');
const { recordAudit } = require('../../utils/audit');
const { hospitalToday } = require('../../utils/time');

// Which wards a nurse is assigned to. A nurse's patient access follows these
// rows (see utils/scope.js), so changing one changes what that nurse can see.
//
// Assignments are history: ending one sets its end date, it is never deleted.
// toDate is the first day the nurse is no longer assigned, so ending today takes
// effect today.

const DAY_MS = 24 * 3600 * 1000;
const MAX_BACKDATE_DAYS = 30;
const MAX_FUTURE_DAYS = 90;

const wardSelect = { id: true, code: true, name: true, type: true, floor: true };

function parseDay(text) {
    return new Date(`${text}T00:00:00.000Z`);
}

function dayText(date) {
    return date ? date.toISOString().slice(0, 10) : null;
}

// current: in force today. scheduled: starts later. ended: finished (history).
function statusOf(row, today) {
    // Finished, or cancelled before it started (an end date on or before its start never covers a day).
    if (row.toDate && (row.toDate <= today || row.toDate <= row.fromDate)) return 'ended';
    if (row.fromDate > today) return 'scheduled';

    return 'current';
}

function present(row, today) {
    return {
        id: row.id,
        ward: row.ward,
        fromDate: dayText(row.fromDate),
        toDate: dayText(row.toDate),
        reason: row.reason,
        status: statusOf(row, today)
    };
}

async function loadNurse(nurseId) {
    const nurse = await prisma.employee.findUnique({
        where: { id: nurseId },
        select: { id: true, type: true, status: true, archivedAt: true, employeeCode: true, firstName: true, lastName: true }
    });

    if (!nurse || nurse.archivedAt || nurse.type !== 'NURSE') throw new HttpError(404, 'Nurse not found.');

    return nurse;
}

async function listWards() {
    return prisma.ward.findMany({ where: { isActive: true }, select: wardSelect, orderBy: { name: 'asc' } });
}

async function listForNurse(nurseId) {
    await loadNurse(nurseId);

    const today = hospitalToday();
    const rows = await prisma.nurseWardAssignment.findMany({
        where: { nurseId },
        include: { ward: { select: wardSelect } },
        orderBy: [{ fromDate: 'desc' }, { id: 'desc' }]
    });

    return rows.map(row => present(row, today));
}

async function assign(req, nurseId, { wardId, fromDate, reason }) {
    const nurse = await loadNurse(nurseId);

    if (nurse.status !== 'ACTIVE') throw new HttpError(409, 'Only an active nurse can be assigned to a ward.');

    const today = hospitalToday();
    const from = fromDate ? parseDay(fromDate) : today;

    if (Number.isNaN(from.getTime())) throw new HttpError(400, 'Invalid start date.');
    if (from < new Date(today.getTime() - MAX_BACKDATE_DAYS * DAY_MS)) throw new HttpError(400, `The start date cannot be more than ${MAX_BACKDATE_DAYS} days in the past.`);
    if (from > new Date(today.getTime() + MAX_FUTURE_DAYS * DAY_MS)) throw new HttpError(400, `The start date cannot be more than ${MAX_FUTURE_DAYS} days ahead.`);

    const ward = await prisma.ward.findUnique({ where: { id: wardId }, select: { ...wardSelect, isActive: true } });

    if (!ward || !ward.isActive) throw new HttpError(404, 'Ward not found or not in use.');

    const alreadyOpen = name => new HttpError(409, `This nurse is already assigned to ${name}. A nurse can be assigned to one ward at a time: end that assignment first.`);

    let created;

    try {
        created = await prisma.$transaction(async tx => {
            // The database allows ONE open assignment (no end date) per nurse, in any ward (uq_nurse_one_open_ward).
            // Check it here to give a clear answer; the index remains the last line of defence.
            const open = await tx.nurseWardAssignment.findFirst({
                where: { nurseId, toDate: null },
                include: { ward: { select: { name: true } } }
            });

            if (open) throw alreadyOpen(open.ward ? open.ward.name : 'a ward');

            // An assignment with an end date that has not passed also counts for the same ward.
            const overlapping = await tx.nurseWardAssignment.findFirst({
                where: { nurseId, wardId, toDate: { gt: from } },
                select: { id: true }
            });

            if (overlapping) throw new HttpError(409, 'This nurse is already assigned to that ward for those dates. End the current assignment first.');

            return tx.nurseWardAssignment.create({
                data: { nurseId, wardId, fromDate: from, reason: reason || null },
                include: { ward: { select: wardSelect } }
            });
        });
    } catch (error) {
        // Another request got in first and the unique index refused the second assignment.
        if (error && error.code === 'P2002') throw alreadyOpen('a ward');

        throw error;
    }

    await recordAudit({
        req,
        action: 'WARD_ASSIGNMENT_CREATE',
        entityType: 'NurseWardAssignment',
        entityId: created.id,
        summary: `Nurse ${nurse.employeeCode} assigned to ward ${ward.name} from ${dayText(from)}`,
        after: { nurseId, wardId, fromDate: dayText(from) }
    });

    return present(created, today);
}

async function end(req, nurseId, assignmentId) {
    const nurse = await loadNurse(nurseId);
    const today = hospitalToday();

    const row = await prisma.nurseWardAssignment.findFirst({
        where: { id: assignmentId, nurseId },
        include: { ward: { select: wardSelect } }
    });

    if (!row) throw new HttpError(404, 'Ward assignment not found.');
    if (statusOf(row, today) === 'ended') throw new HttpError(409, 'This assignment has already ended.');

    // Ends today (so access stops today). An assignment that has not started yet ends on its own start date.
    const endDate = row.fromDate > today ? row.fromDate : today;

    // Guarded update: only an assignment that is still running can be ended. Nothing is deleted.
    const result = await prisma.nurseWardAssignment.updateMany({
        where: { id: row.id, nurseId, OR: [{ toDate: null }, { toDate: { gt: today } }] },
        data: { toDate: endDate }
    });

    if (result.count !== 1) throw new HttpError(409, 'This assignment has already ended.');

    await recordAudit({
        req,
        action: 'WARD_ASSIGNMENT_END',
        entityType: 'NurseWardAssignment',
        entityId: row.id,
        summary: `Nurse ${nurse.employeeCode} no longer assigned to ward ${row.ward.name} (from ${dayText(endDate)})`,
        before: { fromDate: dayText(row.fromDate), toDate: dayText(row.toDate) },
        after: { toDate: dayText(endDate) }
    });

    return present({ ...row, toDate: endDate }, today);
}

module.exports = { listWards, listForNurse, assign, end };
