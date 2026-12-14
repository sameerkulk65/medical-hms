// Free follow-up period. A paid consultation with a doctor starts a window (30 days by default, set by the head).
// Visits to the same doctor inside the window are free follow-ups. The first visit after the window ends is
// charged again and starts a new window. Visits that did not happen (cancelled, no-show, still scheduled)
// never start a window.
const prisma = require('../../config/database');
const { getHospitalTimeZone } = require('../../utils/time');

const DEFAULT_FREE_DAYS = 30;
const MIN_FREE_DAYS = 1;
const MAX_FREE_DAYS = 365;
const ATTENDED = ['CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED'];
const DAY_MS = 86400000;

function dayOf(value, timeZone = getHospitalTimeZone()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
}

function addDays(day, delta) {
    return new Date(Date.parse(`${day}T00:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

function daysBetween(fromDay, toDay) {
    return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / DAY_MS);
}

async function getFreeDays() {
    try {
        if (typeof prisma.hospitalSettings?.findUnique !== 'function') return DEFAULT_FREE_DAYS;

        const row = await prisma.hospitalSettings.findUnique({ where: { id: 'singleton' }, select: { followUpFreeDays: true } });
        const days = Number(row?.followUpFreeDays);

        return Number.isInteger(days) && days >= MIN_FREE_DAYS ? days : DEFAULT_FREE_DAYS;
    } catch {
        return DEFAULT_FREE_DAYS;
    }
}

// visits: [{ id, day }] for ONE patient and ONE doctor, in any order. Returns Map(id -> { free, startedOn, endsOn }).
function classifyVisits(visits, freeDays) {
    const sorted = [...visits].sort((a, b) => a.day.localeCompare(b.day) || String(a.id).localeCompare(String(b.id)));
    const result = new Map();
    let start = null;

    for (const visit of sorted) {
        const free = start !== null && visit.day <= addDays(start, freeDays);

        if (!free) start = visit.day;

        result.set(visit.id, { free, startedOn: start, endsOn: addDays(start, freeDays) });
    }

    return result;
}

// Where the patient stands today with one doctor. status: NONE (no earlier visit), ACTIVE, EXPIRED.
function windowStatus(visits, today, freeDays) {
    if (visits.length === 0) return { status: 'NONE', freeDays, lastChargedOn: null, endsOn: null, daysLeft: 0 };

    const classified = classifyVisits(visits, freeDays);
    let lastChargedOn = null;

    for (const entry of classified.values()) lastChargedOn = entry.startedOn > (lastChargedOn || '') ? entry.startedOn : lastChargedOn;

    const endsOn = addDays(lastChargedOn, freeDays);
    const daysLeft = Math.max(0, daysBetween(today, endsOn));

    return { status: today <= endsOn ? 'ACTIVE' : 'EXPIRED', freeDays, lastChargedOn, endsOn, daysLeft };
}

function toVisit(row, timeZone) {
    return { id: row.id, day: dayOf(row.scheduledStart, timeZone), doctorId: row.doctorId, patientId: row.patientId };
}

// Visits that really happened, for these patients (all doctors).
async function attendedVisits(patientIds) {
    if (!patientIds.length || typeof prisma.appointment?.findMany !== 'function') return [];

    const timeZone = getHospitalTimeZone();
    const rows = await prisma.appointment.findMany({
        where: { patientId: { in: patientIds }, status: { in: ATTENDED }, type: { not: 'PROCEDURE' } },
        select: { id: true, patientId: true, doctorId: true, scheduledStart: true }
    });

    return rows.map(row => toVisit(row, timeZone));
}

function groupBy(visits, keyOf) {
    const groups = new Map();

    for (const visit of visits) {
        const key = keyOf(visit);

        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(visit);
    }

    return groups;
}

// For billing: for each given appointment id, is it a free follow-up? Returns Map(id -> { free, startedOn, endsOn, freeDays }).
async function classifyAppointments(patientId, appointmentIds) {
    const [freeDays, visits] = await Promise.all([getFreeDays(), attendedVisits([patientId])]);
    const answer = new Map();

    for (const group of groupBy(visits, visit => visit.doctorId).values()) {
        for (const [id, info] of classifyVisits(group, freeDays)) {
            if (appointmentIds.includes(id)) answer.set(id, { ...info, freeDays });
        }
    }

    return answer;
}

// For the follow-up lists: the window for each patient/doctor pair, as of today.
async function windowsForPairs(pairs, today) {
    const unique = [...new Map(pairs.filter(pair => pair.patientId && pair.doctorId).map(pair => [`${pair.patientId}|${pair.doctorId}`, pair])).values()];
    const [freeDays, visits] = await Promise.all([getFreeDays(), attendedVisits([...new Set(unique.map(pair => pair.patientId))])]);
    const byPair = groupBy(visits, visit => `${visit.patientId}|${visit.doctorId}`);
    const result = new Map();

    for (const pair of unique) {
        const key = `${pair.patientId}|${pair.doctorId}`;

        result.set(key, windowStatus(byPair.get(key) || [], today, freeDays));
    }

    return result;
}

module.exports = {
    DEFAULT_FREE_DAYS, MIN_FREE_DAYS, MAX_FREE_DAYS, dayOf, addDays, daysBetween,
    getFreeDays, classifyVisits, windowStatus, classifyAppointments, windowsForPairs
};
