const prisma = require('../../config/database');
const { dayRangeInTimeZone, getHospitalTimeZone } = require('../../utils/time');
const { patientScopeFilter } = require('../../utils/scope');
const followups = require('./followup.service');

const ADMIN_ROLES = ['SUPER_ADMIN', 'HOSPITAL_ADMIN'];
const LAB_LOOKBACK_MS = 48 * 60 * 60 * 1000;

function scopeOf(user, key) {
    if (ADMIN_ROLES.includes(user.role)) return 'ALL';
    return user.permissions.find(item => item.key === key)?.scope || null;
}

const fullName = person => (person ? `${person.firstName} ${person.lastName}`.trim() : 'Patient');
const doctorName = emp => (emp ? `Dr. ${emp.firstName} ${emp.lastName}`.trim() : null);

function isAbnormalLabFlag(flag) {
    return Boolean(flag && !['NORMAL', 'NONE'].includes(String(flag).toUpperCase()));
}

async function fetchCriticalAlerts(user) {
    if (typeof prisma.patientCriticalFlag?.findMany !== 'function') return [];

    const scope = scopeOf(user, 'critical:read');
    if (!scope) return [];

    const where = { resolvedAt: null };
    if (scope === 'ASSIGNED') {
        if (user.role === 'DOCTOR' && user.employeeId) {
            where.OR = [
                { assignedDoctorId: user.employeeId },
                { patient: patientScopeFilter(user, 'ASSIGNED') }
            ];
        } else {
            where.patient = patientScopeFilter(user, 'ASSIGNED');
        }
    } else if (scope !== 'ALL') {
        return [];
    }

    const rows = await prisma.patientCriticalFlag.findMany({
        where,
        include: {
            patient: { select: { id: true, uhid: true, firstName: true, lastName: true } },
            admission: {
                select: {
                    bedAllocations: {
                        where: { toAt: null },
                        take: 1,
                        select: { bed: { select: { bedNumber: true, ward: { select: { name: true } } } } }
                    }
                }
            },
            assignedDoctor: { select: { employee: { select: { id: true, firstName: true, lastName: true } } } },
            whatsappDeliveries: { orderBy: { createdAt: 'desc' }, take: 1 }
        },
        orderBy: [{ severity: 'desc' }, { markedAt: 'desc' }],
        take: 12
    }).catch(() => []);

    return rows.map(row => {
        const alloc = row.admission?.bedAllocations?.[0];
        const place = alloc ? `${alloc.bed.ward.name} · Bed ${alloc.bed.bedNumber}` : 'Admitted';
        const isCritical = row.severity === 'CRITICAL';
        const waStatus = row.whatsappDeliveries?.[0]?.status;
        const waNote = waStatus === 'DELIVERED'
            ? 'WhatsApp delivered'
            : waStatus === 'SENT'
                ? 'WhatsApp sent'
                : null;

        return {
            id: `critical:${row.id}`,
            category: 'CRITICAL',
            severity: isCritical ? 'CRITICAL' : 'WARNING',
            priority: isCritical ? 0 : 2,
            forYou: Boolean(user.employeeId && row.assignedDoctorId === user.employeeId),
            title: `${isCritical ? 'Critical alert' : 'Watch alert'} · ${fullName(row.patient)}`,
            subtitle: [row.condition, place, doctorName(row.assignedDoctor?.employee), waNote].filter(Boolean).join(' · '),
            timestamp: row.markedAt ? new Date(row.markedAt).toISOString() : new Date().toISOString(),
            patientId: row.patient?.id || null,
            patientName: fullName(row.patient),
            uhid: row.patient?.uhid || null,
            route: row.patient?.id ? `patients/${row.patient.id}` : 'admissions',
            actionLabel: 'Open patient'
        };
    });
}

async function fetchTodayAppointments(user, dayStart, dayEnd) {
    if (typeof prisma.appointment?.findMany !== 'function') return [];

    const scope = scopeOf(user, 'appointments:read');
    if (!scope) return [];

    const where = {
        scheduledStart: { gte: dayStart, lt: dayEnd },
        status: { in: ['CHECKED_IN', 'IN_CONSULTATION', 'SCHEDULED'] }
    };

    if (user.role === 'DOCTOR' || scope === 'ASSIGNED') {
        if (!user.employeeId) return [];
        where.doctorId = user.employeeId;
    } else if (scope !== 'ALL') {
        return [];
    }

    const rows = await prisma.appointment.findMany({
        where,
        include: {
            patient: { select: { id: true, uhid: true, firstName: true, lastName: true } },
            doctor: { select: { employee: { select: { id: true, firstName: true, lastName: true } } } }
        },
        orderBy: [{ scheduledStart: 'asc' }],
        take: 15
    }).catch(() => []);

    return rows.map(row => {
        const waiting = row.status === 'CHECKED_IN';
        const inConsult = row.status === 'IN_CONSULTATION';
        const statusText = waiting
            ? 'Waiting in OPD'
            : inConsult
                ? 'In consultation'
                : 'Scheduled today';

        const titlePrefix = waiting
            ? 'OPD waiting'
            : inConsult
                ? 'In consultation'
                : 'Today\'s OPD';

        return {
            id: `appt:${row.id}:${row.status}`,
            category: 'APPOINTMENT',
            severity: waiting ? 'WARNING' : 'INFO',
            priority: waiting ? 1 : 7,
            forYou: Boolean(user.employeeId && row.doctorId === user.employeeId),
            title: `${titlePrefix} · ${fullName(row.patient)}`,
            subtitle: [statusText, doctorName(row.doctor?.employee), row.reason].filter(Boolean).join(' · '),
            timestamp: row.scheduledStart ? new Date(row.scheduledStart).toISOString() : new Date().toISOString(),
            patientId: row.patient?.id || null,
            patientName: fullName(row.patient),
            uhid: row.patient?.uhid || null,
            route: row.patient?.id ? `patients/${row.patient.id}` : 'patients/appointments',
            actionLabel: 'Open patient'
        };
    });
}

async function fetchDueFollowUps(user) {
    if (!followups.hasFollowUpPermission(user) || typeof followups.getPatientFollowUps !== 'function') {
        return [];
    }

    const data = await followups.getPatientFollowUps(user, { days: 1 }).catch(() => null);
    if (!data || !Array.isArray(data.items)) return [];

    return data.items
        .filter(item => item.bucket === 'OVERDUE' || item.bucket === 'TODAY')
        .slice(0, 10)
        .map(item => {
            const overdue = item.bucket === 'OVERDUE';

            return {
                id: `followup:${item.id}`,
                category: 'FOLLOWUP',
                severity: overdue ? 'WARNING' : 'INFO',
                priority: overdue ? 3 : 5,
                forYou: Boolean(user.employeeId && item.doctorId === user.employeeId),
                title: `${overdue ? 'Overdue follow-up' : 'Follow-up today'} · ${fullName(item.patient)}`,
                subtitle: [item.sourceLabel, item.doctorName].filter(Boolean).join(' · '),
                timestamp: item.followUpDate ? new Date(item.followUpDate).toISOString() : new Date().toISOString(),
                patientId: item.patient?.id || null,
                patientName: fullName(item.patient),
                uhid: item.patient?.uhid || null,
                route: item.patient?.id ? `patients/${item.patient.id}` : 'doctors/followups',
                actionLabel: 'Open patient'
            };
        });
}

async function fetchCompletedLabAlerts(user) {
    if (typeof prisma.labOrder?.findMany !== 'function') return [];

    const scope = scopeOf(user, 'lab:read');
    if (scope !== 'ALL' && scope !== 'ASSIGNED') return [];

    try {
        const labService = require('../lab/lab.service');
        if (typeof labService.syncElapsedLabStatuses === 'function') {
            await labService.syncElapsedLabStatuses().catch(() => {});
        }
    } catch {
        // Ignore if lab service is unavailable in minimal test setups.
    }

    const since = new Date(Date.now() - LAB_LOOKBACK_MS);
    const where = {
        status: 'COMPLETED',
        orderedAt: { gte: since }
    };

    if (scope === 'ASSIGNED') {
        const filters = [{ patient: patientScopeFilter(user, 'ASSIGNED') }];
        if (user.employeeId) filters.unshift({ orderedById: user.employeeId });
        where.OR = filters;
    }

    const rows = await prisma.labOrder.findMany({
        where,
        select: {
            id: true,
            orderNumber: true,
            priority: true,
            orderedAt: true,
            completedAt: true,
            orderedById: true,
            patient: { select: { id: true, uhid: true, firstName: true, lastName: true } },
            items: {
                where: { status: { not: 'CANCELLED' } },
                select: {
                    test: { select: { name: true } },
                    result: { select: { flag: true, verifiedAt: true } }
                },
                take: 4
            }
        },
        orderBy: [{ completedAt: 'desc' }, { orderedAt: 'desc' }],
        take: 10
    }).catch(() => []);

    return rows.map(row => {
        const testNames = (row.items || []).map(item => item.test?.name).filter(Boolean);
        const testsText = testNames.length > 2
            ? `${testNames.slice(0, 2).join(', ')} +${testNames.length - 2}`
            : testNames.join(', ');
        const abnormal = (row.items || []).some(item => isAbnormalLabFlag(item.result?.flag));
        const verified = (row.items || []).some(item => Boolean(item.result?.verifiedAt));

        return {
            id: `lab:${row.id}`,
            category: 'LAB',
            severity: abnormal ? 'WARNING' : 'INFO',
            priority: abnormal ? 4 : 6,
            forYou: Boolean(user.employeeId && row.orderedById === user.employeeId),
            title: `${abnormal ? 'Abnormal lab report' : verified ? 'Verified lab report' : 'Lab report ready'} · ${fullName(row.patient)}`,
            subtitle: [testsText || row.orderNumber, verified ? 'Verified' : 'Completed'].filter(Boolean).join(' · '),
            timestamp: new Date(row.completedAt || row.orderedAt || Date.now()).toISOString(),
            patientId: row.patient?.id || null,
            patientName: fullName(row.patient),
            uhid: row.patient?.uhid || null,
            route: row.patient?.id ? `patients/${row.patient.id}` : 'laboratory',
            actionLabel: 'View report'
        };
    });
}

/**
 * Returns prioritized live clinical notifications tailored to the signed-in user's role and scope.
 */
async function getUserNotifications(user) {
    if (!user || !Array.isArray(user.permissions) || user.permissions.length === 0) {
        return {
            restricted: true,
            items: [],
            counts: { total: 0, critical: 0, appointments: 0, followups: 0, lab: 0 },
            generatedAt: new Date().toISOString()
        };
    }

    const timeZone = getHospitalTimeZone();
    const { start: dayStart, end: dayEnd } = dayRangeInTimeZone(new Date(), timeZone);

    const [critical, appointments, dueFollowups, labAlerts] = await Promise.all([
        fetchCriticalAlerts(user),
        fetchTodayAppointments(user, dayStart, dayEnd),
        fetchDueFollowUps(user),
        fetchCompletedLabAlerts(user)
    ]);

    const items = [...critical, ...appointments, ...dueFollowups, ...labAlerts]
        .sort((a, b) => {
            if (a.priority !== b.priority) return a.priority - b.priority;
            if (a.forYou !== b.forYou) return a.forYou ? -1 : 1;
            return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
        })
        .slice(0, 25);

    return {
        restricted: false,
        items,
        counts: {
            total: items.length,
            critical: items.filter(item => item.category === 'CRITICAL').length,
            appointments: items.filter(item => item.category === 'APPOINTMENT').length,
            followups: items.filter(item => item.category === 'FOLLOWUP').length,
            lab: items.filter(item => item.category === 'LAB').length
        },
        generatedAt: new Date().toISOString()
    };
}

module.exports = { getUserNotifications };
