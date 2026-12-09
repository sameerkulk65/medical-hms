const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { installFakePrisma, freshRequire, startApp } = require('./helpers');

const UUID = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

const MY_DOCTOR = UUID(2);
const OTHER_DOCTOR = UUID(3);
const PATIENT = UUID(4);
const APPT = UUID(5);

function token(userId) {
    return jwt.sign({ tokenVersion: 0 }, process.env.JWT_ACCESS_SECRET, {
        subject: userId, expiresIn: '5m',
        issuer: 'medicare-hms-v2', audience: 'medicare-hms-client'
    });
}

function user({ id, role, employeeId, permissions }) {
    return {
        id, email: `${role}@example.com`, displayName: role, isActive: true,
        tokenVersion: 0, mustChangePassword: false, employeeId,
        employee: employeeId ? { status: 'ACTIVE' } : null,
        role: {
            key: role,
            permissions: Object.entries(permissions).map(([key, scope]) => ({ scope, permission: { key } }))
        }
    };
}

const doctorPerms = {
    'appointments:read': 'ASSIGNED', 'appointments:change': 'ASSIGNED',
    'appointments:update_status': 'ASSIGNED'
};

const doctor = user({ id: UUID(6), role: 'DOCTOR', employeeId: MY_DOCTOR, permissions: doctorPerms });
const unlinkedDoctor = user({ id: UUID(7), role: 'DOCTOR', employeeId: null, permissions: doctorPerms });
const receptionist = user({
    id: UUID(8), role: 'RECEPTIONIST', employeeId: null,
    permissions: {
        'appointments:read': 'ALL', 'appointments:book': 'ALL',
        'appointments:change': 'ALL', 'appointments:update_status': 'ALL'
    }
});

function futureSlot(hours = 24) {
    const start = new Date(Date.now() + hours * 3600 * 1000);
    return {
        scheduledStart: start.toISOString(),
        scheduledEnd: new Date(start.getTime() + 30 * 60 * 1000).toISOString()
    };
}

async function setup({ appointment, conflict = null, createError = null } = {}) {
    const state = { locks: 0, findManyWhere: null, updates: [], created: 0, audits: [] };
    const users = [doctor, unlinkedDoctor, receptionist];

    const tx = {
        // the per-doctor write lock (utils/locks.js) is a no-op UPDATE
        $executeRawUnsafe: async () => { state.locks++; return 0; },
        patient: { findFirst: async () => ({ id: PATIENT }) },
        doctorProfile: {
            findUnique: async () => ({
                acceptsAppointments: true,
                employee: { status: 'ACTIVE', archivedAt: null }
            })
        },
        department: { findFirst: async () => ({ id: 'd' }) },
        appointment: {
            findFirst: async () => conflict,
            findUnique: async () => appointment || null,
            create: async ({ data }) => {
                if (createError) throw createError;
                state.created++;
                return { id: UUID(9), ...data };
            },
            update: async args => { state.updates.push(args); return { id: APPT, appointmentNumber: 'APT-1', ...args.data }; }
        },
        appointmentStatusHistory: { create: async () => ({}) },
        numberSequence: { upsert: async () => ({ lastValue: 1 }) }
    };

    const prisma = {
        userAccount: { findUnique: async ({ where }) => users.find(u => u.id === where.id) || null },
        appointment: {
            findMany: async ({ where }) => { state.findManyWhere = where; return []; },
            count: async () => 0,
            findUnique: async args => (args.select ? appointment || null : appointment || null)
        },
        auditLog: { create: async ({ data }) => { state.audits.push(data); } },
        $transaction: async fn => fn(tx)
    };

    installFakePrisma(prisma);
    const server = await startApp(freshRequire('../src/app'));
    return { state, server };
}

function call(server, who) {
    return (path, options = {}) => fetch(`${server.base}${path}`, {
        ...options,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token(who.id)}` }
    });
}

const myAppointment = { id: APPT, doctorId: MY_DOCTOR, patientId: PATIENT, status: 'SCHEDULED', scheduledStart: new Date(Date.now() + 3600000), scheduledEnd: new Date(Date.now() + 7200000) };
const othersAppointment = { ...myAppointment, doctorId: OTHER_DOCTOR };

test('doctor list is forced to their own calendar even if another doctorId is requested', async () => {
    const { state, server } = await setup();
    try {
        const response = await call(server, doctor)(`/api/appointments?doctorId=${OTHER_DOCTOR}`);
        assert.equal(response.status, 200);
        assert.equal(state.findManyWhere.doctorId, MY_DOCTOR);
    } finally { await server.close(); }
});

test('ASSIGNED scope without a linked employee fails closed', async () => {
    const { server } = await setup();
    try {
        const response = await call(server, unlinkedDoctor)('/api/appointments');
        assert.equal(response.status, 403);
    } finally { await server.close(); }
});

test('doctor cannot cancel another doctor\'s appointment', async () => {
    const { state, server } = await setup({ appointment: othersAppointment });
    try {
        const response = await call(server, doctor)(`/api/appointments/${APPT}/cancel`, {
            method: 'PATCH', body: JSON.stringify({ cancelReason: 'testing' })
        });
        assert.equal(response.status, 403);
        assert.equal(state.updates.length, 0);
    } finally { await server.close(); }
});

test('doctor can cancel their own appointment and it is audited', async () => {
    const { state, server } = await setup({ appointment: myAppointment });
    try {
        const response = await call(server, doctor)(`/api/appointments/${APPT}/cancel`, {
            method: 'PATCH', body: JSON.stringify({ cancelReason: 'patient request' })
        });
        assert.equal(response.status, 200);
        assert.ok(state.audits.some(a => a.action === 'APPOINTMENT_CANCEL'));
    } finally { await server.close(); }
});

test('bad date filters and ids are rejected with 400', async () => {
    const { server } = await setup();
    try {
        const c = call(server, receptionist);
        assert.equal((await c('/api/appointments?from=banana')).status, 400);
        assert.equal((await c('/api/appointments?status=NOPE')).status, 400);
        assert.equal((await c('/api/appointments?from=2026-02-01&to=2026-01-01')).status, 400);
        assert.equal((await c('/api/appointments/not-a-uuid')).status, 400);
        assert.equal((await c('/api/appointments?from=2026-01-01&to=2026-02-01')).status, 200);
    } finally { await server.close(); }
});

test('booking takes the doctor lock and rejects overlaps with 409', async () => {
    const { state, server } = await setup({ conflict: { id: 'existing' } });
    try {
        const response = await call(server, receptionist)('/api/appointments', {
            method: 'POST',
            body: JSON.stringify({ patientId: PATIENT, doctorId: MY_DOCTOR, ...futureSlot() })
        });
        assert.equal(response.status, 409);
        assert.equal(state.locks, 1);
        assert.equal(state.created, 0);
    } finally { await server.close(); }
});

test('database slot-uniqueness violation is reported as a 409 conflict, not a 500', async () => {
    const error = Object.assign(new Error('unique'), {
        name: 'PrismaClientKnownRequestError', code: 'P2002',
        meta: { target: ['doctorId', 'scheduledStart'] }
    });
    const { server } = await setup({ createError: error });
    try {
        const response = await call(server, receptionist)('/api/appointments', {
            method: 'POST',
            body: JSON.stringify({ patientId: PATIENT, doctorId: MY_DOCTOR, ...futureSlot() })
        });
        assert.equal(response.status, 409);
        assert.match((await response.json()).message, /already has an appointment/);
    } finally { await server.close(); }
});

test('successful booking is audited', async () => {
    const { state, server } = await setup();
    try {
        const response = await call(server, receptionist)('/api/appointments', {
            method: 'POST',
            body: JSON.stringify({ patientId: PATIENT, doctorId: MY_DOCTOR, ...futureSlot() })
        });
        assert.equal(response.status, 201);
        assert.ok(state.audits.some(a => a.action === 'APPOINTMENT_CREATE'));
    } finally { await server.close(); }
});

test('duration limits are enforced', async () => {
    const { server } = await setup();
    try {
        const start = new Date(Date.now() + 86400000);
        const tooShort = await call(server, receptionist)('/api/appointments', {
            method: 'POST',
            body: JSON.stringify({
                patientId: PATIENT, doctorId: MY_DOCTOR,
                scheduledStart: start.toISOString(),
                scheduledEnd: new Date(start.getTime() + 60 * 1000).toISOString()
            })
        });
        assert.equal(tooShort.status, 400);

        const tooLong = await call(server, receptionist)('/api/appointments', {
            method: 'POST',
            body: JSON.stringify({
                patientId: PATIENT, doctorId: MY_DOCTOR,
                scheduledStart: start.toISOString(),
                scheduledEnd: new Date(start.getTime() + 13 * 3600 * 1000).toISOString()
            })
        });
        assert.equal(tooLong.status, 400);
    } finally { await server.close(); }
});

test('cannot mark no-show before the appointment starts', async () => {
    const { server } = await setup({ appointment: { ...myAppointment, scheduledStart: new Date(Date.now() + 3600000) } });
    try {
        const response = await call(server, receptionist)(`/api/appointments/${APPT}/status`, {
            method: 'PATCH', body: JSON.stringify({ status: 'NO_SHOW' })
        });
        assert.equal(response.status, 409);
    } finally { await server.close(); }
});
