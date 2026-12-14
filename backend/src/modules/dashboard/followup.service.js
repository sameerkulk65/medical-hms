const prisma = require('../../config/database');
const { getHospitalTimeZone, hospitalToday, dayRangeInTimeZone } = require('../../utils/time');
const followUpWindow = require('../appointments/followup-window');

const LOOKBACK_DAYS = 30;
const DAY_MS = 86400000;

function formatDateInZone(value, timeZone) {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(new Date(value));
}

function addDaysUtc(dateUtc, delta) {
    return new Date(dateUtc.getTime() + delta * DAY_MS);
}

function doctorDisplayName(employee) {
    if (!employee) return 'Unassigned Doctor';
    return `Dr. ${employee.firstName} ${employee.lastName}`;
}

function hasFollowUpPermission(user) {
    if (!user || !Array.isArray(user.permissions) || user.permissions.length === 0) return false;
    if (['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(user.role)) return true;

    return user.permissions.some(item =>
        ['patients:read', 'appointments:read', 'prescriptions:read', 'discharge:read'].includes(item.key)
    );
}

function resolveDoctorScopeFilter(user, requestedDoctorId) {
    const canSeeAllPatients = ['SUPER_ADMIN', 'HOSPITAL_ADMIN'].includes(user.role) ||
        user.permissions.some(item => item.key === 'patients:read' && item.scope === 'ALL');

    if (canSeeAllPatients) return requestedDoctorId || null;

    if (user.role === 'DOCTOR') {
        return user.employeeId || '00000000-0000-0000-0000-000000000000';
    }

    return '00000000-0000-0000-0000-000000000000';
}

const BUCKET_ORDER = { OVERDUE: 0, TODAY: 1, UPCOMING: 2, COMPLETED: 3 };

async function getPatientFollowUps(user, { days = 14, doctorId = null } = {}) {
    const timeZone = getHospitalTimeZone();
    const todayUtc = hospitalToday(new Date(), timeZone);
    const todayStr = todayUtc.toISOString().slice(0, 10);

    const lookbackStartUtc = addDaysUtc(todayUtc, -LOOKBACK_DAYS);
    const windowEndUtc = addDaysUtc(todayUtc, days + 1);
    const { start: localStart } = dayRangeInTimeZone(lookbackStartUtc, timeZone);
    const { end: localEnd } = dayRangeInTimeZone(addDaysUtc(todayUtc, days), timeZone);

    const scopedDoctorId = resolveDoctorScopeFilter(user, doctorId);

    const patientSelect = { id: true, uhid: true, firstName: true, lastName: true, phone: true };
    const doctorInclude = {
        employee: {
            select: {
                id: true,
                employeeCode: true,
                firstName: true,
                lastName: true,
                department: { select: { id: true, name: true } }
            }
        }
    };

    const [appointments, prescriptions, discharges, activeDoctors] = await Promise.all([
        typeof prisma.appointment?.findMany === 'function'
            ? prisma.appointment.findMany({
                where: {
                    type: 'FOLLOW_UP',
                    status: { notIn: ['CANCELLED', 'NO_SHOW', 'RESCHEDULED'] },
                    scheduledStart: { gte: localStart, lt: localEnd },
                    patient: { archivedAt: null },
                    ...(scopedDoctorId ? { doctorId: scopedDoctorId } : {})
                },
                include: {
                    patient: { select: patientSelect },
                    doctor: { include: doctorInclude }
                },
                orderBy: { scheduledStart: 'asc' },
                take: 300
            }).catch(() => [])
            : Promise.resolve([]),

        typeof prisma.prescription?.findMany === 'function'
            ? prisma.prescription.findMany({
                where: {
                    followUpDate: { not: null, gte: lookbackStartUtc, lt: windowEndUtc },
                    status: { not: 'CANCELLED' },
                    patient: { archivedAt: null },
                    ...(scopedDoctorId ? { doctorId: scopedDoctorId } : {})
                },
                include: {
                    patient: { select: patientSelect },
                    doctor: { include: doctorInclude }
                },
                orderBy: { followUpDate: 'asc' },
                take: 300
            }).catch(() => [])
            : Promise.resolve([]),

        typeof prisma.dischargeSummary?.findMany === 'function'
            ? prisma.dischargeSummary.findMany({
                where: {
                    followUpDate: { not: null, gte: lookbackStartUtc, lt: windowEndUtc },
                    admission: { patient: { archivedAt: null } },
                    ...(scopedDoctorId ? { dischargingDoctorId: scopedDoctorId } : {})
                },
                include: {
                    admission: { select: { admissionNumber: true, patient: { select: patientSelect } } },
                    dischargingDoctor: { include: doctorInclude }
                },
                orderBy: { followUpDate: 'asc' },
                take: 300
            }).catch(() => [])
            : Promise.resolve([]),

        typeof prisma.employee?.findMany === 'function'
            ? prisma.employee.findMany({
                where: {
                    type: 'DOCTOR',
                    status: 'ACTIVE',
                    archivedAt: null,
                    ...(scopedDoctorId ? { id: scopedDoctorId } : {})
                },
                select: {
                    id: true,
                    employeeCode: true,
                    firstName: true,
                    lastName: true,
                    department: { select: { id: true, name: true } },
                    doctor: { select: { specialization: true, opdRoom: true } }
                },
                orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
            }).catch(() => [])
            : Promise.resolve([])
    ]);

    const items = [];

    for (const appt of appointments) {
        if (!appt.patient) continue;
        const dateStr = formatDateInZone(appt.scheduledStart, timeZone);
        const bucket = appt.status === 'COMPLETED'
            ? 'COMPLETED'
            : dateStr < todayStr
                ? 'OVERDUE'
                : dateStr === todayStr
                    ? 'TODAY'
                    : 'UPCOMING';

        items.push({
            id: `appt-${appt.id}`,
            recordId: appt.id,
            source: 'APPOINTMENT',
            sourceLabel: 'Follow-Up Appointment',
            reference: appt.appointmentNumber,
            followUpDate: dateStr,
            scheduledAt: appt.scheduledStart,
            appointmentStatus: appt.status,
            bucket,
            patient: appt.patient,
            doctorId: appt.doctorId,
            doctorName: doctorDisplayName(appt.doctor?.employee),
            department: appt.doctor?.employee?.department?.name || null,
            specialization: appt.doctor?.specialization || null,
            note: appt.reason || appt.notes || null
        });
    }

    for (const rx of prescriptions) {
        if (!rx.patient || !rx.followUpDate) continue;
        const dateStr = new Date(rx.followUpDate).toISOString().slice(0, 10);
        const bucket = dateStr < todayStr ? 'OVERDUE' : dateStr === todayStr ? 'TODAY' : 'UPCOMING';

        items.push({
            id: `rx-${rx.id}`,
            recordId: rx.id,
            source: 'PRESCRIPTION',
            sourceLabel: 'Prescription',
            reference: rx.prescriptionNumber,
            followUpDate: dateStr,
            scheduledAt: null,
            appointmentStatus: null,
            bucket,
            patient: rx.patient,
            doctorId: rx.doctorId,
            doctorName: doctorDisplayName(rx.doctor?.employee),
            department: rx.doctor?.employee?.department?.name || null,
            specialization: rx.doctor?.specialization || null,
            note: rx.diagnosis || rx.notes || null
        });
    }

    for (const ds of discharges) {
        const patient = ds.admission?.patient;
        if (!patient || !ds.followUpDate) continue;
        const dateStr = new Date(ds.followUpDate).toISOString().slice(0, 10);
        const bucket = dateStr < todayStr ? 'OVERDUE' : dateStr === todayStr ? 'TODAY' : 'UPCOMING';

        items.push({
            id: `ds-${ds.id}`,
            recordId: ds.id,
            source: 'DISCHARGE',
            sourceLabel: 'Post-Discharge Review',
            reference: ds.admission.admissionNumber,
            followUpDate: dateStr,
            scheduledAt: null,
            appointmentStatus: null,
            bucket,
            patient,
            doctorId: ds.dischargingDoctorId,
            doctorName: doctorDisplayName(ds.dischargingDoctor?.employee),
            department: ds.dischargingDoctor?.employee?.department?.name || null,
            specialization: ds.dischargingDoctor?.specialization || null,
            note: ds.followUpInstructions || ds.finalDiagnosis || null
        });
    }

    // Free follow-up period: how many free days the patient has left with this doctor, and whether the
    // follow-up date still falls inside it. After the period ends, the next visit is charged again.
    const windows = await followUpWindow.windowsForPairs(items.map(item => ({ patientId: item.patient?.id, doctorId: item.doctorId })), todayStr).catch(() => new Map());

    for (const item of items) {
        const window = windows.get(`${item.patient?.id}|${item.doctorId}`);

        item.freeWindow = window
            ? { ...window, freeOnDueDate: window.status !== 'NONE' && item.followUpDate <= window.endsOn }
            : null;
    }

    items.sort((a, b) => {
        const orderDiff = BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket];
        if (orderDiff !== 0) return orderDiff;
        if (a.bucket === 'COMPLETED') return b.followUpDate.localeCompare(a.followUpDate);
        return a.followUpDate.localeCompare(b.followUpDate);
    });

    const summary = {
        total: items.length,
        overdue: items.filter(item => item.bucket === 'OVERDUE').length,
        today: items.filter(item => item.bucket === 'TODAY').length,
        upcoming: items.filter(item => item.bucket === 'UPCOMING').length,
        completed: items.filter(item => item.bucket === 'COMPLETED').length
    };

    // Build doctor-divided groups starting with active doctors so all doctors appear cleanly.
    const doctorMap = new Map();

    for (const doc of activeDoctors) {
        doctorMap.set(doc.id, {
            doctorId: doc.id,
            employeeCode: doc.employeeCode,
            doctorName: doctorDisplayName(doc),
            department: doc.department?.name || null,
            specialization: doc.doctor?.specialization || null,
            opdRoom: doc.doctor?.opdRoom || null,
            overdue: 0,
            today: 0,
            upcoming: 0,
            completed: 0,
            total: 0,
            items: []
        });
    }

    for (const item of items) {
        if (!doctorMap.has(item.doctorId)) {
            doctorMap.set(item.doctorId, {
                doctorId: item.doctorId,
                employeeCode: null,
                doctorName: item.doctorName,
                department: item.department,
                specialization: item.specialization,
                opdRoom: null,
                overdue: 0,
                today: 0,
                upcoming: 0,
                completed: 0,
                total: 0,
                items: []
            });
        }

        const group = doctorMap.get(item.doctorId);
        group.total += 1;
        if (item.bucket === 'OVERDUE') group.overdue += 1;
        else if (item.bucket === 'TODAY') group.today += 1;
        else if (item.bucket === 'UPCOMING') group.upcoming += 1;
        else if (item.bucket === 'COMPLETED') group.completed += 1;
        group.items.push(item);
    }

    const byDoctor = [...doctorMap.values()].sort((a, b) => {
        const activeA = a.overdue + a.today + a.upcoming;
        const activeB = b.overdue + b.today + b.upcoming;
        if (activeB !== activeA) return activeB - activeA;
        if (b.total !== a.total) return b.total - a.total;
        return a.doctorName.localeCompare(b.doctorName);
    });

    // 7-day rolling timeline + Overdue bar for the Dashboard Follow-Up Chart
    const byDay = [];
    const overdueItems = items.filter(item => item.bucket === 'OVERDUE');
    byDay.push({
        key: 'OVERDUE',
        label: 'Overdue',
        date: null,
        appointment: overdueItems.filter(i => i.source === 'APPOINTMENT').length,
        prescription: overdueItems.filter(i => i.source === 'PRESCRIPTION').length,
        discharge: overdueItems.filter(i => i.source === 'DISCHARGE').length,
        total: overdueItems.length
    });

    for (let offset = 0; offset < 7; offset += 1) {
        const dt = addDaysUtc(todayUtc, offset);
        const dateKey = dt.toISOString().slice(0, 10);
        const dayItems = items.filter(item => item.followUpDate === dateKey && item.bucket !== 'COMPLETED');
        const label = offset === 0
            ? 'Today'
            : offset === 1
                ? 'Tomorrow'
                : new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(dt);

        byDay.push({
            key: dateKey,
            label,
            date: dateKey,
            appointment: dayItems.filter(i => i.source === 'APPOINTMENT').length,
            prescription: dayItems.filter(i => i.source === 'PRESCRIPTION').length,
            discharge: dayItems.filter(i => i.source === 'DISCHARGE').length,
            total: dayItems.length
        });
    }

    return {
        todayDate: todayStr,
        daysWindow: days,
        summary,
        byDay,
        byDoctor,
        items
    };
}

module.exports = {
    hasFollowUpPermission,
    getPatientFollowUps
};
